//! PIN pairing: a student with the teacher's 6-digit PIN receives the classroom key.
//! SPAKE2 means a wrong PIN learns nothing and can't be brute-forced offline.
//!
//! ```text
//! S → T  pair_hello {spake, info}
//! T → S  pair_offer {spake, box}     box = AEAD(k_pair, nonce 0, {"key","room","teacher"})
//! S → T  pair_done  {confirm}        confirm = HMAC-SHA256(k_confirm, "student-ok")
//! T → S  pair_result {ok, error?}
//! ```

use crate::auth::{hex, unhex};
use crate::net;
use anyhow::{anyhow, bail, ensure, Result};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use spake2::{Ed25519Group, Identity, Password, Spake2};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};

const ID_STUDENT: &[u8] = b"lanlab-student";
const ID_TEACHER: &[u8] = b"lanlab-teacher";
const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, PartialEq)]
pub struct PairResult {
    pub key: String,
    pub room: String,
    pub teacher: String,
}

struct Keys {
    pair: ChaCha20Poly1305,
    confirm: Hmac<Sha256>,
}

fn keys(secret: &[u8]) -> Keys {
    let hk = Hkdf::<Sha256>::new(None, secret);
    let key = |info: &[u8]| {
        let mut k = [0u8; 32];
        hk.expand(info, &mut k).expect("32 bytes is a valid HKDF-SHA256 length");
        k
    };
    let mut confirm = <Hmac<Sha256> as Mac>::new_from_slice(&key(b"lanlab/pair confirm")).expect("hmac accepts any key");
    confirm.update(b"student-ok");
    Keys { pair: ChaCha20Poly1305::new(Key::from_slice(&key(b"lanlab/pair box"))), confirm }
}

fn start(pin: &str, student: bool) -> (Spake2<Ed25519Group>, Vec<u8>) {
    let (pw, a, b) = (Password::new(pin.as_bytes()), Identity::new(ID_STUDENT), Identity::new(ID_TEACHER));
    if student {
        Spake2::<Ed25519Group>::start_a(&pw, &a, &b)
    } else {
        Spake2::<Ed25519Group>::start_b(&pw, &a, &b)
    }
}

fn hex_field(msg: &Value, field: &str) -> Result<Vec<u8>> {
    msg[field].as_str().and_then(unhex).ok_or_else(|| anyhow!("bad {field}"))
}

fn expect(msg: &Value, t: &str) -> Result<()> {
    if msg["t"] == "pair_result" && msg["ok"] != true {
        bail!("pairing refused: {}", msg["error"].as_str().unwrap_or("unknown error"));
    }
    ensure!(msg["t"] == t, "expected {t}, got {}", msg["t"]);
    Ok(())
}

/// Student side over an already-connected stream (plain frames). Errors on wrong PIN / timeout (15 s).
pub async fn pair_student<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S, pin: &str, info: Value) -> Result<PairResult> {
    let run = async {
        let (spake, msg_a) = start(pin, true);
        net::write_frame(&mut stream, &json!({"t": "pair_hello", "spake": hex(&msg_a), "info": info}), &[]).await?;
        let offer = net::read_frame(&mut stream).await?.msg;
        expect(&offer, "pair_offer")?;
        let secret = spake.finish(&hex_field(&offer, "spake")?).map_err(|e| anyhow!("pairing: {e:?}"))?;
        let k = keys(&secret);
        let plain = k
            .pair
            .decrypt(Nonce::from_slice(&[0; 12]), hex_field(&offer, "box")?.as_slice())
            .map_err(|_| anyhow!("wrong PIN"))?;
        let v: Value = serde_json::from_slice(&plain)?;
        let field = |f: &str| v[f].as_str().map(str::to_string).ok_or_else(|| anyhow!("pair box without {f}"));
        let res = PairResult { key: field("key")?, room: field("room")?, teacher: field("teacher")? };
        ensure!(!res.key.is_empty(), "pair box with empty key");
        let confirm = hex(&k.confirm.finalize().into_bytes());
        net::write_frame(&mut stream, &json!({"t": "pair_done", "confirm": confirm}), &[]).await?;
        let r = net::read_frame(&mut stream).await?.msg;
        expect(&r, "pair_result")?;
        Ok(res)
    };
    tokio::time::timeout(TIMEOUT, run).await.map_err(|_| anyhow!("pairing timed out"))?
}

/// Teacher side, called after reading the first frame `hello` (t == "pair_hello").
/// Returns Ok(info) when the student confirmed, Err on wrong PIN / protocol error.
pub async fn pair_teacher<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: S,
    hello: Value,
    pin: &str,
    offer: &PairResult,
) -> Result<Value> {
    let run = async {
        ensure!(hello["t"] == "pair_hello", "not a pair_hello");
        let (spake, msg_b) = start(pin, false);
        let secret = spake.finish(&hex_field(&hello, "spake")?).map_err(|e| anyhow!("pairing: {e:?}"))?;
        let k = keys(&secret);
        let body = serde_json::to_vec(&json!({"key": offer.key, "room": offer.room, "teacher": offer.teacher}))?;
        let sealed = k.pair.encrypt(Nonce::from_slice(&[0; 12]), body.as_slice()).map_err(|_| anyhow!("encrypt failed"))?;
        net::write_frame(&mut stream, &json!({"t": "pair_offer", "spake": hex(&msg_b), "box": hex(&sealed)}), &[]).await?;
        let done = net::read_frame(&mut stream).await?.msg;
        ensure!(done["t"] == "pair_done", "expected pair_done, got {}", done["t"]);
        // verify_slice compares in constant time
        if hex_field(&done, "confirm").ok().is_some_and(|c| k.confirm.verify_slice(&c).is_ok()) {
            net::write_frame(&mut stream, &json!({"t": "pair_result", "ok": true}), &[]).await?;
            Ok(hello["info"].clone())
        } else {
            net::write_frame(&mut stream, &json!({"t": "pair_result", "ok": false, "error": "wrong PIN"}), &[]).await.ok();
            bail!("wrong PIN")
        }
    };
    tokio::time::timeout(TIMEOUT, run).await.map_err(|_| anyhow!("pairing timed out"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pair(student_pin: &str) -> (Result<PairResult>, Result<Value>) {
        let (s, mut t) = tokio::io::duplex(1 << 16);
        let offer = PairResult { key: "k".repeat(64), room: "Lab 3".into(), teacher: "Ms. C".into() };
        let teacher = async {
            let hello = net::read_frame(&mut t).await?.msg;
            pair_teacher(t, hello, "123456", &offer).await
        };
        tokio::join!(pair_student(s, student_pin, json!({"host": "pc1"})), teacher)
    }

    #[tokio::test]
    async fn right_and_wrong_pin() {
        let (s, t) = pair("123456").await;
        assert_eq!(s.unwrap().room, "Lab 3");
        assert_eq!(t.unwrap()["host"], "pc1");
        let (s, t) = pair("123457").await;
        assert!(s.is_err() && t.is_err());
    }
}
