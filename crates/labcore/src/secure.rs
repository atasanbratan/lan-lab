//! Encrypted control channel used after the `hello`/`welcome`/`auth` handshake.
//!
//! Wire: `u32 BE ciphertext_len | ciphertext`, where the ciphertext is
//! ChaCha20-Poly1305 over a plain [`crate::net`] frame, with nonce = per-direction
//! frame counter (u64 LE) followed by 4 zero bytes. A replayed, reordered or
//! tampered frame fails to decrypt.

use crate::net::{self, Frame};
use anyhow::{anyhow, ensure, Result};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use serde_json::Value;
use sha2::Sha256;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// Largest ciphertext accepted: a maximal plain frame plus the Poly1305 tag.
pub const MAX_CIPHERTEXT: usize = 8 + net::MAX_JSON + net::MAX_BIN + 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Teacher,
    Student,
}

pub struct SessionKeys {
    send: [u8; 32],
    recv: [u8; 32],
}

impl SessionKeys {
    /// HKDF-SHA256(salt = nonce_s + nonce_t, ikm = classroom key string bytes).
    pub fn derive(classroom_key: &str, nonce_s: &str, nonce_t: &str, role: Role) -> SessionKeys {
        let hk = Hkdf::<Sha256>::new(Some(format!("{nonce_s}{nonce_t}").as_bytes()), classroom_key.as_bytes());
        let key = |info: &[u8]| {
            let mut k = [0u8; 32];
            hk.expand(info, &mut k).expect("32 bytes is a valid HKDF-SHA256 length");
            k
        };
        let (t2s, s2t) = (key(b"lanlab/2 t->s"), key(b"lanlab/2 s->t"));
        match role {
            Role::Teacher => SessionKeys { send: t2s, recv: s2t },
            Role::Student => SessionKeys { send: s2t, recv: t2s },
        }
    }

    pub fn split<R, W>(self, r: R, w: W) -> (SecureReader<R>, SecureWriter<W>) {
        let c = |k: &[u8; 32]| ChaCha20Poly1305::new(Key::from_slice(k));
        (SecureReader { r, cipher: c(&self.recv), ctr: 0 }, SecureWriter { w, cipher: c(&self.send), ctr: 0 })
    }
}

fn nonce(ctr: u64) -> Nonce {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(&ctr.to_le_bytes());
    *Nonce::from_slice(&n)
}

pub struct SecureReader<R> {
    r: R,
    cipher: ChaCha20Poly1305,
    ctr: u64,
}

pub struct SecureWriter<W> {
    w: W,
    cipher: ChaCha20Poly1305,
    ctr: u64,
}

impl<R: AsyncRead + Unpin> SecureReader<R> {
    /// Any error here means the stream is unusable: drop the connection.
    pub async fn read_frame(&mut self) -> Result<Frame> {
        let len = self.r.read_u32().await? as usize;
        ensure!(len <= MAX_CIPHERTEXT, "frame too large");
        // grows with the data actually received instead of trusting the length up front
        let mut ct = Vec::new();
        (&mut self.r).take(len as u64).read_to_end(&mut ct).await?;
        ensure!(ct.len() == len, "connection closed mid-frame");
        let plain = self.cipher.decrypt(&nonce(self.ctr), ct.as_slice()).map_err(|_| anyhow!("frame failed to decrypt"))?;
        self.ctr = self.ctr.checked_add(1).ok_or_else(|| anyhow!("nonce exhausted"))?;
        net::decode_frame(&plain)
    }
}

impl<W: AsyncWrite + Unpin> SecureWriter<W> {
    pub async fn write_frame(&mut self, msg: &Value, bin: &[u8]) -> Result<()> {
        let plain = net::encode_frame(msg, bin)?;
        let ct = self.cipher.encrypt(&nonce(self.ctr), plain.as_slice()).map_err(|_| anyhow!("encrypt failed"))?;
        self.ctr = self.ctr.checked_add(1).ok_or_else(|| anyhow!("nonce exhausted"))?;
        let mut buf = Vec::with_capacity(4 + ct.len());
        buf.extend((ct.len() as u32).to_be_bytes());
        buf.extend(ct);
        self.w.write_all(&buf).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn roundtrip_and_tamper() {
        let (t, s) = tokio::io::duplex(1 << 16);
        let (tr, tw) = tokio::io::split(t);
        let (sr, sw) = tokio::io::split(s);
        let (_, mut tw) = SessionKeys::derive("k", "ns", "nt", Role::Teacher).split(tr, tw);
        let (mut sr, _) = SessionKeys::derive("k", "ns", "nt", Role::Student).split(sr, sw);
        tw.write_frame(&json!({"t": "x"}), b"bin").await.unwrap();
        tw.write_frame(&json!({"t": "y"}), b"").await.unwrap();
        assert_eq!(sr.read_frame().await.unwrap().bin, b"bin");
        assert_eq!(sr.read_frame().await.unwrap().msg["t"], "y");

        // a wrong key cannot decrypt
        let (t, s) = tokio::io::duplex(1 << 16);
        let (_, mut tw) = SessionKeys::derive("k", "ns", "nt", Role::Teacher).split((), t);
        let (mut sr, _) = SessionKeys::derive("other", "ns", "nt", Role::Student).split(s, ());
        tw.write_frame(&json!({"t": "x"}), b"").await.unwrap();
        assert!(sr.read_frame().await.is_err());
    }
}
