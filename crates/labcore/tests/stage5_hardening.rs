//! Stage 5 hardening (stage1.md §1.1, §2.2, §5; stage3.md §1/§4): MediaKey packet tags, scrypt password
//! hashes with legacy SHA-256 compatibility, atomic config writes / damaged-config quarantine, and
//! version-bound update signatures.

use labcore::auth::{hash_is_current, hash_password, hex, verify_password};
use labcore::license::{generate_keypair, sign_file, verify_file};
use labcore::net::{MediaKey, MEDIA_TAG};
use labcore::sys::{load_json, write_atomic};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

// ---------------- MediaKey (§5) ----------------

fn video_pkt() -> Vec<u8> {
    let mut p = vec![b'L', b'V', 7, 2];
    p.extend(5u32.to_le_bytes());
    p.extend(0u16.to_le_bytes());
    p.extend(1u16.to_le_bytes());
    p.extend(b"jpeg-bytes");
    p
}

#[test]
fn media_key_round_trip_and_tag_is_spec_hmac() {
    let k = MediaKey::random();
    let body = video_pkt();
    let mut p = body.clone();
    assert!(k.seal(&mut p));
    assert_eq!(p.len(), body.len() + MEDIA_TAG);
    assert_eq!(MEDIA_TAG, 8);
    assert_eq!(k.open(&p), Some(&body[..]));

    // tag = first 8 bytes of HMAC-SHA256(key, bytes before the tag)
    use hmac::Mac;
    let raw: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&k.hex()[2 * i..2 * i + 2], 16).unwrap()).collect();
    let mut m = <hmac::Hmac<Sha256> as Mac>::new_from_slice(&raw).unwrap();
    m.update(&body);
    assert_eq!(&p[body.len()..], &m.finalize().into_bytes()[..8], "§5 tag is not HMAC-SHA256(key, body)[..8]");

    // clones share one key
    let c = k.clone();
    assert_eq!(c.open(&p), Some(&body[..]));
    assert_eq!(k.hex().len(), 64);
    assert!(k.hex().bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)), "hex must be lowercase");
}

#[test]
fn media_key_rejects_tampered_truncated_wrong_or_missing_key() {
    let k = MediaKey::random();
    let mut p = video_pkt();
    assert!(k.seal(&mut p));
    for i in 0..p.len() {
        for bit in [0x01, 0x80] {
            let mut bad = p.clone();
            bad[i] ^= bit;
            assert_eq!(k.open(&bad), None, "flipped bit {bit:#x} at byte {i} accepted");
        }
    }
    for n in 0..p.len() {
        assert_eq!(k.open(&p[..n]), None, "truncated to {n} bytes accepted");
    }
    let mut longer = p.clone();
    longer.push(0);
    assert_eq!(k.open(&longer), None, "extra trailing byte accepted");
    assert_eq!(MediaKey::random().open(&p), None, "wrong key accepted");
    let none = MediaKey::default();
    assert_eq!(none.open(&p), None, "no key must drop everything");
    let mut q = video_pkt();
    assert!(!none.seal(&mut q), "no key must not seal");
    assert_eq!(q, video_pkt(), "failed seal must leave the packet unchanged");
    assert_eq!(none.hex(), "");
}

#[test]
fn media_key_set_hex_validation() {
    let k = MediaKey::random();
    let good = k.hex();
    let s = MediaKey::default();
    for bad in [
        String::new(),
        "zz".into(),
        good[..63].to_string(),
        format!("{good}0"),
        format!("{}g", &good[..63]),
        format!(" {}", &good[..63]),
        "é".repeat(32),
        // a leading sign is not hex (u8::from_str_radix alone would accept "+b")
        format!("+{}", &good[..63]),
    ] {
        assert!(!s.set_hex(&bad), "accepted bad key {bad:?}");
        assert_eq!(s.hex(), "", "rejected key {bad:?} still changed the key");
    }
    assert!(s.set_hex(&good));
    assert_eq!(s.hex(), good);
    assert!(s.set_hex(&good.to_uppercase()), "64 hex chars (upper case) is still a valid key");
    assert_eq!(s.hex(), good, "hex() is lowercase");
    // a bad key later leaves the current key in place
    assert!(!s.set_hex("nope"));
    assert_eq!(s.hex(), good);
}

// ---------------- password hashes (§1.1) ----------------

fn legacy(salt: &str, pw: &str) -> String {
    hex(&Sha256::new().chain_update(salt).chain_update(b"|").chain_update(pw).finalize())
}

#[test]
fn hash_password_is_scrypt1_and_verifies() {
    let h = hash_password("salt123", "hunter2");
    let rest = h.strip_prefix("scrypt1$").unwrap_or_else(|| panic!("§1.1 hash must start with scrypt1$: {h}"));
    assert_eq!(rest.len(), 64);
    assert!(rest.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(h, hash_password("salt123", "hunter2"), "deterministic for the same salt");
    assert_ne!(h, hash_password("salt124", "hunter2"), "salt must matter");
    assert!(hash_is_current(&h));
    assert!(verify_password("salt123", "hunter2", &h));
    assert!(!verify_password("salt123", "hunter3", &h));
    assert!(!verify_password("salt123", "", &h));
    assert!(!verify_password("other", "hunter2", &h), "wrong salt");
    // empty password (studentd default) still works
    assert!(verify_password("s", "", &hash_password("s", "")));
}

#[test]
fn legacy_sha256_hash_still_verifies_but_is_not_current() {
    let old = legacy("salt123", "hunter2");
    assert_eq!(old.len(), 64);
    assert!(!hash_is_current(&old));
    assert!(verify_password("salt123", "hunter2", &old), "old bare SHA-256 hash must still verify");
    assert!(!verify_password("salt123", "wrong", &old));
    assert!(!verify_password("salt123", "hunter2", &old.to_uppercase()), "case-mangled stored hash");
    assert!(!verify_password("salt123", "hunter2", ""), "empty stored hash never matches");
    assert!(!verify_password("salt123", "hunter2", "scrypt1$"), "prefix alone never matches");
    assert!(!hash_is_current(""));
}

// ---------------- write_atomic / load_json (§2.2) ----------------

fn tmpdir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("lanlab-s5-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

#[test]
fn write_atomic_then_load_json_round_trips_without_tmp_leftover() {
    let d = tmpdir("rt");
    let p = d.join("cfg.json");
    let v = serde_json::json!({"key": "abc", "n": 3, "list": [1, 2]});
    write_atomic(&p, &serde_json::to_vec(&v).unwrap()).unwrap();
    assert_eq!(load_json::<serde_json::Value>(&p), Some(v.clone()));
    // overwrite an existing file
    let v2 = serde_json::json!({"key": "def"});
    write_atomic(&p, &serde_json::to_vec(&v2).unwrap()).unwrap();
    assert_eq!(load_json::<serde_json::Value>(&p), Some(v2));
    assert_eq!(names(&d), vec!["cfg.json".to_string()], "leftover temp file after write_atomic");
    assert_eq!(load_json::<serde_json::Value>(&d.join("missing.json")), None);
    assert_eq!(names(&d), vec!["cfg.json".to_string()], "missing file must not create anything");
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn damaged_config_is_moved_to_bad_file_and_load_returns_none() {
    let d = tmpdir("bad");
    let p = d.join("studentd.json");
    let junk = b"{\"key\": \"abc\", trunc\xff";
    std::fs::write(&p, junk).unwrap();
    assert_eq!(load_json::<serde_json::Value>(&p), None);
    assert!(!p.exists(), "damaged config must be moved away so defaults never overwrite it silently");
    let bad: Vec<String> = names(&d).into_iter().filter(|n| n.starts_with("studentd.json.bad-")).collect();
    assert_eq!(bad.len(), 1, "expected one studentd.json.bad-<secs>: {:?}", names(&d));
    let secs = &bad[0]["studentd.json.bad-".len()..];
    assert!(!secs.is_empty() && secs.bytes().all(|b| b.is_ascii_digit()), "suffix must be unix seconds: {}", bad[0]);
    assert_eq!(std::fs::read(d.join(&bad[0])).unwrap(), junk, "original bytes must be preserved");

    // valid JSON of the wrong shape is also "does not parse" for the typed config
    #[derive(serde::Deserialize, Debug)]
    #[allow(dead_code)]
    struct Cfg {
        key: String,
    }
    let q = d.join("teacher.json");
    std::fs::write(&q, b"[1,2,3]").unwrap();
    assert!(load_json::<Cfg>(&q).is_none());
    assert!(names(&d).iter().any(|n| n.starts_with("teacher.json.bad-")), "{:?}", names(&d));
    let _ = std::fs::remove_dir_all(&d);
}

// ---------------- version-bound update signatures (stage3 §1/§4) ----------------

#[test]
fn file_signature_is_bound_to_version() {
    let (sk, pk) = generate_keypair();
    let data = b"MZ installer bytes".repeat(1000);
    let sig = sign_file(&data, "1.2.3", &sk).unwrap();
    assert!(verify_file(&data, "1.2.3", &sig, &pk), "round trip");
    for other in ["1.2.4", "1.2.30", "1.2.", "99.0.0", "", "1.2.3.0", "v1.2.3"] {
        assert!(!verify_file(&data, other, &sig, &pk), "signature for 1.2.3 accepted as version {other:?}");
    }
    // the version is not just appended text: moving bytes between file and version must not verify
    let sig2 = sign_file(b"ab", "1", &sk).unwrap();
    assert!(!verify_file(b"a", "b1", &sig2, &pk));
    assert!(!verify_file(b"ab1", "", &sig2, &pk));
}
