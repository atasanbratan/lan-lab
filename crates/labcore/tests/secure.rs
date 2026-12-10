//! Spec §1.2 / §5.1: encrypted control channel (`labcore::secure`).
//!
//! Negative tests craft wire bytes either by mutating SecureWriter output or with an
//! independent reference encoder built straight from the spec text (HKDF-SHA256 +
//! ChaCha20-Poly1305, nonce = u64 LE counter || 4 zero bytes).

use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use labcore::net::{self, Frame, MAX_BIN, MAX_JSON};
use labcore::secure::{Role, SessionKeys};
use serde_json::{json, Value};
use sha2::Sha256;
use std::time::Duration;
use tokio::io::{duplex, AsyncWriteExt};

const KEY: &str = "00112233445566778899aabbccddeeff0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const OTHER_KEY: &str = "ffeeddccbbaa99887766554433221100f0e1d2c3b4a5968778695a4b3c2d1e0f";
const NS: &str = "5f0c9a2e71d34b88"; // student nonce
const NT: &str = "c3a1047be2905d16"; // teacher nonce
const T2S: &str = "lanlab/2 t->s";
const S2T: &str = "lanlab/2 s->t";

fn teacher() -> SessionKeys {
    SessionKeys::derive(KEY, NS, NT, Role::Teacher)
}
fn student() -> SessionKeys {
    SessionKeys::derive(KEY, NS, NT, Role::Student)
}

/// Encrypt `frames` with `keys`' writer and return the raw wire bytes.
async fn seal(keys: SessionKeys, frames: &[(Value, Vec<u8>)]) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let (_r, mut w) = keys.split(tokio::io::empty(), &mut buf);
        for (m, b) in frames {
            w.write_frame(m, b).await.unwrap();
        }
    }
    buf
}

/// Read up to `n` frames from `wire` with `keys`' reader, stopping after the first error.
async fn open(keys: SessionKeys, wire: &[u8], n: usize) -> Vec<anyhow::Result<Frame>> {
    let (mut r, _w) = keys.split(wire, tokio::io::sink());
    let mut out = Vec::new();
    for _ in 0..n {
        let res = tokio::time::timeout(Duration::from_secs(5), r.read_frame())
            .await
            .expect("read_frame hung on finite input");
        let stop = res.is_err();
        out.push(res);
        if stop {
            break;
        }
    }
    out
}

/// Split wire bytes into records (`u32 BE len | ciphertext`).
fn records(wire: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < wire.len() {
        let len = u32::from_be_bytes(wire[i..i + 4].try_into().unwrap()) as usize;
        out.push(wire[i..i + 4 + len].to_vec());
        i += 4 + len;
    }
    assert_eq!(i, wire.len(), "wire bytes are not a sequence of u32 BE length-prefixed records");
    out
}

fn msg(i: usize) -> Value {
    json!({"t": "chat", "i": i, "text": format!("hello #{i} — привет")})
}

fn frame(i: usize) -> (Value, Vec<u8>) {
    (msg(i), vec![i as u8; i * 3])
}

async fn plain_bytes(m: &Value, bin: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    net::write_frame(&mut v, m, bin).await.unwrap();
    v
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

// ---------- reference implementation of the spec ----------

fn ref_key(ikm: &[u8], salt_ns: &str, salt_nt: &str, info: &str) -> [u8; 32] {
    let salt = format!("{salt_ns}{salt_nt}");
    let mut k = [0u8; 32];
    Hkdf::<Sha256>::new(Some(salt.as_bytes()), ikm).expand(info.as_bytes(), &mut k).unwrap();
    k
}

fn ref_nonce(counter: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(&counter.to_le_bytes());
    n
}

fn ref_seal(key: &[u8; 32], counter: u64, plaintext: &[u8]) -> Vec<u8> {
    let ct = ChaCha20Poly1305::new(Key::from_slice(key))
        .encrypt(Nonce::from_slice(&ref_nonce(counter)), plaintext)
        .unwrap();
    let mut rec = (ct.len() as u32).to_be_bytes().to_vec();
    rec.extend(ct);
    rec
}

fn ref_open(key: &[u8; 32], counter: u64, record: &[u8]) -> Option<Vec<u8>> {
    ChaCha20Poly1305::new(Key::from_slice(key))
        .decrypt(Nonce::from_slice(&ref_nonce(counter)), &record[4..])
        .ok()
}

/// "ikm = classroom key bytes" can be read as the 64 ASCII hex chars or the 32 decoded bytes.
/// Return whichever the implementation uses (asserting it uses one of them).
async fn spec_ikm() -> Vec<u8> {
    let wire = seal(teacher(), &[frame(1)]).await;
    let rec = &records(&wire)[0];
    let candidates = [KEY.as_bytes().to_vec(), unhex(KEY)];
    let hits: Vec<_> = candidates
        .into_iter()
        .filter(|ikm| ref_open(&ref_key(ikm, NS, NT, T2S), 0, rec).is_some())
        .collect();
    assert_eq!(
        hits.len(),
        1,
        "t->s record does not decrypt with HKDF-SHA256(salt=nonce_s+nonce_t, ikm=key, info \"{T2S}\"), counter 0"
    );
    hits.into_iter().next().unwrap()
}

// ---------- round trips ----------

#[tokio::test]
async fn round_trip_both_directions_json_and_binary() {
    let (t_out, s_in) = duplex(8 << 20); // teacher -> student
    let (s_out, t_in) = duplex(8 << 20); // student -> teacher
    let (mut tr, mut tw) = teacher().split(t_in, t_out);
    let (mut sr, mut sw) = student().split(s_in, s_out);

    let big: Vec<u8> = (0..1_000_000u32).map(|i| (i * 31 % 251) as u8).collect();
    let sent = vec![
        (json!({"t": "lock", "on": true}), Vec::new()),
        (json!({"t": "file", "name": "a.bin", "nested": {"x": [1, 2, 3]}}), big.clone()),
        (json!({"t": "chat", "text": "Ünïcödé ✓ 你好"}), vec![0u8]),
    ];

    for (m, b) in &sent {
        tw.write_frame(m, b).await.unwrap();
    }
    for (m, b) in &sent {
        let f = sr.read_frame().await.unwrap();
        assert_eq!(&f.msg, m);
        assert_eq!(&f.bin, b);
    }

    for (m, b) in sent.iter().rev() {
        sw.write_frame(m, b).await.unwrap();
    }
    for (m, b) in sent.iter().rev() {
        let f = tr.read_frame().await.unwrap();
        assert_eq!(&f.msg, m);
        assert_eq!(&f.bin, b);
    }
}

#[tokio::test]
async fn round_trip_with_real_handshake_nonces() {
    let key = "ab".repeat(32);
    let (ns, nt) = (labcore::auth::nonce(), labcore::auth::nonce());
    let (t_out, s_in) = duplex(1 << 16);
    let (s_out, t_in) = duplex(1 << 16);
    let (mut tr, mut tw) = SessionKeys::derive(&key, &ns, &nt, Role::Teacher).split(t_in, t_out);
    let (mut sr, mut sw) = SessionKeys::derive(&key, &ns, &nt, Role::Student).split(s_in, s_out);
    tw.write_frame(&json!({"t": "ping"}), b"x").await.unwrap();
    assert_eq!(sr.read_frame().await.unwrap().msg, json!({"t": "ping"}));
    sw.write_frame(&json!({"t": "pong"}), b"").await.unwrap();
    assert_eq!(tr.read_frame().await.unwrap().msg, json!({"t": "pong"}));
}

#[tokio::test]
async fn directions_have_independent_counters() {
    let (t_out, s_in) = duplex(1 << 20);
    let (s_out, t_in) = duplex(1 << 20);
    let (mut tr, mut tw) = teacher().split(t_in, t_out);
    let (mut sr, mut sw) = student().split(s_in, s_out);

    // Interleave unevenly: 3 t->s, 1 s->t, 2 t->s, 4 s->t.
    for i in 0..3 {
        tw.write_frame(&msg(i), &[]).await.unwrap();
    }
    sw.write_frame(&msg(100), &[]).await.unwrap();
    assert_eq!(tr.read_frame().await.unwrap().msg, msg(100));
    for i in 0..3 {
        assert_eq!(sr.read_frame().await.unwrap().msg, msg(i));
    }
    for i in 3..5 {
        tw.write_frame(&msg(i), &[]).await.unwrap();
    }
    for i in 101..105 {
        sw.write_frame(&msg(i), &[]).await.unwrap();
    }
    for i in 3..5 {
        assert_eq!(sr.read_frame().await.unwrap().msg, msg(i));
    }
    for i in 101..105 {
        assert_eq!(tr.read_frame().await.unwrap().msg, msg(i));
    }
}

#[tokio::test]
async fn wire_format_matches_spec() {
    let ikm = spec_ikm().await;
    let k_ts = ref_key(&ikm, NS, NT, T2S);
    let k_st = ref_key(&ikm, NS, NT, S2T);
    assert_ne!(k_ts, k_st);

    // teacher writes with t->s, counter 0,1,2..., plaintext = exact net::write_frame bytes
    let frames: Vec<_> = (0..4).map(frame).collect();
    let wire = seal(teacher(), &frames).await;
    let recs = records(&wire);
    assert_eq!(recs.len(), frames.len());
    for (i, ((m, b), rec)) in frames.iter().zip(&recs).enumerate() {
        let pt = ref_open(&k_ts, i as u64, rec).unwrap_or_else(|| panic!("t->s record {i} not sealed with counter {i}"));
        assert_eq!(pt, plain_bytes(m, b).await, "plaintext of record {i} is not the net::write_frame bytes");
        assert_eq!(rec.len(), 4 + pt.len() + 16);
    }

    // student writes with s->t, its own counter starts at 0
    let wire = seal(student(), &frames[..2]).await;
    for (i, rec) in records(&wire).iter().enumerate() {
        let pt = ref_open(&k_st, i as u64, rec).unwrap_or_else(|| panic!("s->t record {i} not sealed with counter {i}"));
        assert_eq!(pt, plain_bytes(&frames[i].0, &frames[i].1).await);
    }

    // and the readers accept reference-encoded records
    let mut wire = Vec::new();
    for i in 0..3u64 {
        wire.extend(ref_seal(&k_ts, i, &plain_bytes(&msg(i as usize), b"ref").await));
    }
    let got = open(student(), &wire, 3).await;
    for (i, f) in got.into_iter().enumerate() {
        let f = f.expect("student reader rejected a spec-conformant t->s record");
        assert_eq!(f.msg, msg(i));
        assert_eq!(f.bin, b"ref");
    }
    let wire = ref_seal(&k_st, 0, &plain_bytes(&msg(7), b"").await);
    assert!(open(teacher(), &wire, 1).await[0].is_ok(), "teacher reader rejected a spec-conformant s->t record");
}

// ---------- wrong keys ----------

#[tokio::test]
async fn reader_with_wrong_key_or_nonces_fails() {
    let wire = seal(teacher(), &[frame(1)]).await;
    assert!(open(student(), &wire, 1).await[0].is_ok(), "sanity: right keys must work");

    let wrong = [
        SessionKeys::derive(OTHER_KEY, NS, NT, Role::Student),
        SessionKeys::derive(KEY, NT, NS, Role::Student), // nonces swapped
        SessionKeys::derive(KEY, "0000000000000000", NT, Role::Student),
        SessionKeys::derive(KEY, NS, "0000000000000000", Role::Student),
    ];
    for (i, keys) in wrong.into_iter().enumerate() {
        assert!(open(keys, &wire, 1).await[0].is_err(), "wrong-key reader #{i} decrypted the frame");
    }
}

#[tokio::test]
async fn reader_of_same_role_cannot_read_own_direction() {
    // t->s and s->t keys differ: a teacher reader (s->t key) must not accept teacher output.
    let wire = seal(teacher(), &[frame(1)]).await;
    assert!(open(teacher(), &wire, 1).await[0].is_err());
    let wire = seal(student(), &[frame(1)]).await;
    assert!(open(student(), &wire, 1).await[0].is_err());
}

// ---------- tampering ----------

#[tokio::test]
async fn flipped_ciphertext_byte_fails() {
    let wire = seal(teacher(), &[frame(5)]).await;
    let n = wire.len();
    // first ciphertext byte, a middle byte, last byte (tag)
    for pos in [4, 4 + (n - 4) / 2, n - 1] {
        let mut bad = wire.clone();
        bad[pos] ^= 0x01;
        assert!(open(student(), &bad, 1).await[0].is_err(), "flip at byte {pos} not detected");
    }
}

#[tokio::test]
async fn tampered_second_frame_fails_after_good_first() {
    let wire = seal(teacher(), &[frame(1), frame(2)]).await;
    let mut bad = wire.clone();
    let last = bad.len() - 1;
    bad[last] ^= 0x80;
    let got = open(student(), &bad, 2).await;
    assert!(got[0].is_ok());
    assert!(got[1].is_err());
}

#[tokio::test]
async fn replayed_frame_fails() {
    let recs = records(&seal(teacher(), &[frame(1), frame(2)]).await);
    let wire = [recs[0].clone(), recs[0].clone()].concat();
    let got = open(student(), &wire, 2).await;
    assert!(got[0].is_ok());
    assert!(got[1].is_err(), "replayed frame accepted");
}

#[tokio::test]
async fn reordered_frames_fail() {
    let recs = records(&seal(teacher(), &[frame(1), frame(2), frame(3)]).await);
    let swapped = [recs[1].clone(), recs[0].clone()].concat();
    assert!(open(student(), &swapped, 1).await[0].is_err(), "frame #1 accepted as #0");

    let skipped = [recs[0].clone(), recs[2].clone()].concat();
    let got = open(student(), &skipped, 2).await;
    assert!(got[0].is_ok());
    assert!(got[1].is_err(), "frame #2 accepted as #1 (dropped frame not detected)");
}

#[tokio::test]
async fn truncated_record_fails() {
    let wire = seal(teacher(), &[frame(4)]).await;
    assert!(open(student(), &wire[..wire.len() - 3], 1).await[0].is_err());
    assert!(open(student(), &wire[..2], 1).await[0].is_err());
}

#[tokio::test]
async fn oversized_length_prefix_fails_without_reading_body() {
    let limit = 8 + MAX_JSON + MAX_BIN + 16;
    for len in [limit as u64 + 1, u32::MAX as u64] {
        let (mut w, r) = duplex(64);
        let (mut sr, _sw) = student().split(r, tokio::io::sink());
        w.write_all(&(len as u32).to_be_bytes()).await.unwrap();
        w.write_all(&[0u8; 16]).await.unwrap();
        // `w` stays open: an implementation that tries to read `len` bytes hangs here.
        let res = tokio::time::timeout(Duration::from_secs(3), sr.read_frame())
            .await
            .unwrap_or_else(|_| panic!("length {len} not rejected up front (reader waited for the body)"));
        assert!(res.is_err(), "length {len} accepted");
        drop(w);
    }
}

// ---------- decrypted payload validation ----------

#[tokio::test]
async fn decrypted_payload_must_be_valid_frame_with_string_t() {
    let ikm = spec_ikm().await;
    let k_ts = ref_key(&ikm, NS, NT, T2S);

    // sanity: a well-formed reference record is accepted, so rejections below are about content
    let ok = ref_seal(&k_ts, 0, &plain_bytes(&json!({"t": "x"}), b"").await);
    assert!(open(student(), &ok, 1).await[0].is_ok());

    let raw_frame = |json: &[u8], bin: &[u8]| {
        let mut v = (json.len() as u32).to_be_bytes().to_vec();
        v.extend((bin.len() as u32).to_be_bytes());
        v.extend(json);
        v.extend(bin);
        v
    };
    let mut short_header = raw_frame(br#"{"t":"x"}"#, b"");
    short_header[..4].copy_from_slice(&1000u32.to_be_bytes()); // claims more JSON than present

    let bad: Vec<(&str, Vec<u8>)> = vec![
        ("json array", raw_frame(b"[1,2,3]", b"")),
        ("json string", raw_frame(br#""t""#, b"")),
        ("object without t", raw_frame(br#"{"type":"x"}"#, b"")),
        ("t is a number", raw_frame(br#"{"t":5}"#, b"")),
        ("t is null", raw_frame(br#"{"t":null}"#, b"")),
        ("not json", raw_frame(b"\xff\xfenot json", b"bin")),
        ("empty json", raw_frame(b"", b"")),
        ("json_len past end", short_header),
        ("plaintext shorter than header", vec![0, 0, 0]),
    ];
    for (what, pt) in bad {
        let rec = ref_seal(&k_ts, 0, &pt);
        assert!(open(student(), &rec, 1).await[0].is_err(), "accepted decrypted payload: {what}");
    }
}
