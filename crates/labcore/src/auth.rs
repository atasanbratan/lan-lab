//! Mutual challenge-response so only a teacher holding the classroom key can
//! drive students (which can run commands), and only real students join.

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

pub fn nonce() -> String {
    hex(&rand::random::<[u8; 16]>())
}

fn mac(key: &str, role: &str, nonce: &str) -> Hmac<Sha256> {
    let mut m = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("hmac accepts any key");
    m.update(role.as_bytes());
    m.update(b":");
    m.update(nonce.as_bytes());
    m
}

/// `role` is "T" when the teacher proves itself, "S" for a student.
pub fn proof(key: &str, role: &str, nonce: &str) -> String {
    hex(&mac(key, role, nonce).finalize().into_bytes())
}

pub fn verify(key: &str, role: &str, nonce: &str, proof: &str) -> bool {
    unhex(proof).is_some_and(|p| mac(key, role, nonce).verify_slice(&p).is_ok())
}

/// Password hash for local admin/account passwords (salted per install).
pub fn hash_password(salt: &str, pw: &str) -> String {
    hex(&Sha256::new().chain_update(salt).chain_update(b"|").chain_update(pw).finalize())
}

pub fn random_key(len: usize) -> String {
    const A: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    (0..len).map(|_| A[rand::random::<usize>() % A.len()] as char).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip() {
        let n = nonce();
        let p = proof("k1", "T", &n);
        assert!(verify("k1", "T", &n, &p));
        assert!(!verify("k2", "T", &n, &p));
        assert!(!verify("k1", "S", &n, &p));
        assert!(!verify("k1", "T", &n, "zz"));
    }
}
