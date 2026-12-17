//! Spec stage3 §1, §6, §7: vendor keys, license signing, file signatures, encrypted vendor key,
//! machine code and trial MAC (`labcore::license`).

use labcore::license::{
    decrypt_secret_key, encrypt_secret_key, generate_keypair, machine_code, public_key_of, sign_file, sign_license,
    trial_mac, vendor_public_key, verify_file, verify_license, License, TrialState,
};
use serde_json::Value;

fn is_hex(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn lic() -> License {
    License {
        v: 1,
        id: "L-0001".into(),
        customer: "Example School".into(),
        machine: "ABCD-1234-EF56-7890".into(),
        students: 25,
        expires: Some("2027-06-30".into()),
        issued: "2026-12-11".into(),
    }
}

/// Flip one character to a different one that is still valid hex and base64.
fn flip_char(s: &str, i: usize) -> String {
    let mut b = s.as_bytes().to_vec();
    b[i] = if b[i] == b'0' { b'1' } else { b'0' };
    String::from_utf8(b).unwrap()
}

/// Parse the .lic text, apply `f` to it, re-serialize.
fn edit_lic(text: &str, f: impl FnOnce(&mut Value)) -> String {
    let mut v: Value = serde_json::from_str(text).expect(".lic text must be JSON");
    f(&mut v);
    serde_json::to_string(&v).unwrap()
}

// ---------------- keys ----------------

#[test]
fn generate_keypair_gives_64_hex_and_matching_public_key() {
    let (sk, pk) = generate_keypair();
    assert_eq!(sk.len(), 64, "{sk}");
    assert_eq!(pk.len(), 64, "{pk}");
    assert!(is_hex(&sk) && is_hex(&pk));
    assert_eq!(public_key_of(&sk).unwrap(), pk, "public_key_of(secret) must equal generated public key");
    let (sk2, pk2) = generate_keypair();
    assert_ne!(sk, sk2, "keypairs must be random");
    assert_ne!(pk, pk2);
}

#[test]
fn public_key_of_rejects_bad_secret() {
    for bad in ["", "zz", &"0".repeat(63), &"g".repeat(64), &"0".repeat(66)] {
        assert!(public_key_of(bad).is_err(), "public_key_of({bad:?}) must be Err");
    }
}

#[test]
fn compiled_in_vendor_key_file_is_64_hex() {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../keys/vendor.pub");
    let text = std::fs::read_to_string(&p).expect("keys/vendor.pub must be committed (§1)");
    let k = text.trim();
    assert_eq!(k.len(), 64, "{k:?}");
    assert!(is_hex(k), "{k:?}");
}

#[test]
fn vendor_public_key_uses_env_in_debug_builds() {
    // §7: debug builds read LANLAB_VENDOR_PUB; this is the only test in this binary calling it
    let (_, pk) = generate_keypair();
    std::env::set_var("LANLAB_VENDOR_PUB", &pk);
    if cfg!(debug_assertions) {
        assert_eq!(vendor_public_key(), pk);
    } else {
        assert_ne!(vendor_public_key(), pk, "release builds must ignore LANLAB_VENDOR_PUB");
    }
}

// ---------------- licenses ----------------

#[test]
fn license_round_trip() {
    let (sk, pk) = generate_keypair();
    let l = lic();
    let text = sign_license(&l, &sk).unwrap();
    let v: Value = serde_json::from_str(&text).expect(".lic must be JSON");
    assert!(v["license"].is_object(), "§1 .lic = {{license, sig}}: {text}");
    let sig = v["sig"].as_str().expect("sig must be a string");
    assert_eq!(sig.len(), 128, "Ed25519 sig is 64 bytes hex: {sig}");
    assert!(is_hex(sig));
    assert_eq!(verify_license(&text, &pk).unwrap(), l);

    let never = License { expires: None, ..lic() };
    assert_eq!(verify_license(&sign_license(&never, &sk).unwrap(), &pk).unwrap(), never);
}

#[test]
fn tampered_license_fields_rejected() {
    let (sk, pk) = generate_keypair();
    let text = sign_license(&lic(), &sk).unwrap();
    let edits: Vec<(&str, Box<dyn Fn(&mut Value)>)> = vec![
        ("students", Box::new(|v| v["license"]["students"] = 1000.into())),
        ("expires later", Box::new(|v| v["license"]["expires"] = "2099-12-31".into())),
        ("expires null", Box::new(|v| v["license"]["expires"] = Value::Null)),
        ("machine", Box::new(|v| v["license"]["machine"] = "0000-0000-0000-0000".into())),
        ("customer", Box::new(|v| v["license"]["customer"] = "Someone Else".into())),
    ];
    for (what, f) in edits {
        let bad = edit_lic(&text, f);
        assert!(verify_license(&bad, &pk).is_err(), "tampered {what} accepted: {bad}");
    }
}

#[test]
fn tampered_signature_rejected() {
    let (sk, pk) = generate_keypair();
    let text = sign_license(&lic(), &sk).unwrap();
    for i in [0, 63, 127] {
        let bad = edit_lic(&text, |v| {
            let s = v["sig"].as_str().unwrap().to_string();
            v["sig"] = flip_char(&s, i).into();
        });
        assert!(verify_license(&bad, &pk).is_err(), "flipped sig char {i} accepted");
    }
    let bad = edit_lic(&text, |v| v["sig"] = "00".into());
    assert!(verify_license(&bad, &pk).is_err(), "short sig accepted");
}

#[test]
fn license_verified_with_other_key_rejected() {
    let (sk, _) = generate_keypair();
    let (_, other) = generate_keypair();
    let text = sign_license(&lic(), &sk).unwrap();
    assert!(verify_license(&text, &other).is_err());
    assert!(verify_license(&text, "not-a-key").is_err());
}

#[test]
fn malformed_license_text_rejected() {
    let (sk, pk) = generate_keypair();
    let good = sign_license(&lic(), &sk).unwrap();
    let no_sig = edit_lic(&good, |v| {
        v.as_object_mut().unwrap().remove("sig");
    });
    let no_lic = edit_lic(&good, |v| {
        v.as_object_mut().unwrap().remove("license");
    });
    let missing_field = edit_lic(&good, |v| {
        v["license"].as_object_mut().unwrap().remove("students");
    });
    for bad in ["", "not json", "{}", "[]", "null", r#"{"license":{},"sig":""}"#, &good[..good.len() / 2], &no_sig, &no_lic, &missing_field] {
        assert!(verify_license(bad, &pk).is_err(), "malformed .lic accepted: {bad:?}");
    }
}

// ---------------- file signatures ----------------

#[test]
fn file_signature_round_trip_and_rejections() {
    let (sk, pk) = generate_keypair();
    let (_, other) = generate_keypair();
    let data: Vec<u8> = (0..100_000u32).map(|i| (i * 7 % 251) as u8).collect();
    let sig = sign_file(&data, "1.0.0", &sk).unwrap();
    assert_eq!(sig.len(), 128, "{sig}");
    assert!(is_hex(&sig));
    assert!(verify_file(&data, "1.0.0", &sig, &pk), "good signature rejected");

    for i in [0, data.len() / 2, data.len() - 1] {
        let mut bad = data.clone();
        bad[i] ^= 1;
        assert!(!verify_file(&bad, "1.0.0", &sig, &pk), "one flipped byte at {i} accepted");
    }
    assert!(!verify_file(&data[..data.len() - 1], "1.0.0", &sig, &pk), "truncated file accepted");
    assert!(!verify_file(&data, "1.0.0", &sig, &other), "wrong public key accepted");
    assert!(!verify_file(&data, "1.0.0", &flip_char(&sig, 10), &pk), "tampered sig accepted");
    for junk in ["", "zz", "00"] {
        assert!(!verify_file(&data, "1.0.0", junk, &pk), "junk sig {junk:?} accepted");
    }
    assert!(!verify_file(&data, "1.0.0", &sig, "not-a-key"));

    let empty = sign_file(b"", "1.0.0", &sk).unwrap();
    assert!(verify_file(b"", "1.0.0", &empty, &pk));
    assert!(sign_file(&data, "1.0.0", "bad-secret").is_err());
}

// ---------------- encrypted vendor key ----------------

#[test]
fn secret_key_encryption_round_trip() {
    let (sk, _) = generate_keypair();
    let text = encrypt_secret_key(&sk, "correct horse").unwrap();
    let v: Value = serde_json::from_str(&text).expect("§3 vendor.key is JSON");
    for k in ["v", "salt", "nonce", "ct"] {
        assert!(!v[k].is_null(), "vendor.key lacks {k}: {text}");
    }
    assert!(!text.contains(&sk), "secret key stored in clear");
    assert_eq!(decrypt_secret_key(&text, "correct horse").unwrap(), sk);
    let again = encrypt_secret_key(&sk, "correct horse").unwrap();
    assert_ne!(again, text, "salt/nonce must be random");
}

#[test]
fn secret_key_wrong_passphrase_and_tampering_rejected() {
    let (sk, _) = generate_keypair();
    let text = encrypt_secret_key(&sk, "correct horse").unwrap();
    assert!(decrypt_secret_key(&text, "wrong horse").is_err());
    assert!(decrypt_secret_key(&text, "").is_err());

    let v: Value = serde_json::from_str(&text).unwrap();
    let ct = v["ct"].as_str().expect("ct is a string").to_string();
    for i in [0, ct.len() / 2] {
        let mut t = v.clone();
        t["ct"] = flip_char(&ct, i).into();
        let bad = serde_json::to_string(&t).unwrap();
        assert!(decrypt_secret_key(&bad, "correct horse").is_err(), "tampered ct at {i} accepted");
    }
    for bad in ["", "{}", "not json"] {
        assert!(decrypt_secret_key(bad, "correct horse").is_err(), "{bad:?}");
    }
}

// ---------------- machine code / trial MAC ----------------

#[test]
fn machine_code_format_and_stable() {
    let m = machine_code();
    let parts: Vec<&str> = m.split('-').collect();
    assert_eq!(parts.len(), 4, "{m}");
    for p in parts {
        assert_eq!(p.len(), 4, "{m}");
        assert!(p.bytes().all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b)), "uppercase hex only: {m}");
    }
    for _ in 0..5 {
        assert_eq!(machine_code(), m, "machine_code must be stable");
    }
}

#[test]
fn trial_mac_deterministic_and_bound_to_every_field() {
    let t = |f: &str, l: &str| TrialState { first_run: f.into(), last_seen: l.into() };
    let base = trial_mac(&t("2026-01-01", "2026-02-01"), "ABCD-1234-EF56-7890");
    assert!(is_hex(&base), "{base}");
    assert_eq!(base, trial_mac(&t("2026-01-01", "2026-02-01"), "ABCD-1234-EF56-7890"));
    assert_ne!(base, trial_mac(&t("2026-01-02", "2026-02-01"), "ABCD-1234-EF56-7890"), "first_run not covered");
    assert_ne!(base, trial_mac(&t("2026-01-01", "2026-02-02"), "ABCD-1234-EF56-7890"), "last_seen not covered");
    assert_ne!(base, trial_mac(&t("2026-01-01", "2026-02-01"), "ABCD-1234-EF56-7891"), "machine not covered");
}
