//! Mutual challenge-response so only a teacher holding the classroom key can
//! drive students (which can run commands), and only real students join.

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub(crate) fn unhex(s: &str) -> Option<Vec<u8>> {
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

const SCRYPT_PREFIX: &str = "scrypt1$";

/// Password hash for local admin/account passwords (salted per install):
/// `scrypt1$<hex>` = scrypt(log_n 14, r 8, p 1, 32 bytes) of `pw` with `salt`.
pub fn hash_password(salt: &str, pw: &str) -> String {
    let params = scrypt::Params::new(14, 8, 1, 32).expect("valid scrypt params");
    let mut out = [0u8; 32];
    scrypt::scrypt(pw.as_bytes(), salt.as_bytes(), &params, &mut out).expect("32-byte output is valid");
    format!("{SCRYPT_PREFIX}{}", hex(&out))
}

/// Single SHA-256 hash of releases before stage 5; only verified, never written.
fn legacy_hash(salt: &str, pw: &str) -> String {
    hex(&Sha256::new().chain_update(salt).chain_update(b"|").chain_update(pw).finalize())
}

/// Check `pw` against a stored hash in either format.
pub fn verify_password(salt: &str, pw: &str, stored: &str) -> bool {
    let h = if stored.starts_with(SCRYPT_PREFIX) { hash_password(salt, pw) } else { legacy_hash(salt, pw) };
    !stored.is_empty() && h.len() == stored.len() && h.bytes().zip(stored.bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0
}

/// False for an old-format hash that should be replaced by `hash_password` after a successful check.
pub fn hash_is_current(stored: &str) -> bool {
    stored.starts_with(SCRYPT_PREFIX)
}

pub fn random_key(len: usize) -> String {
    const A: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    (0..len).map(|_| A[rand::random::<usize>() % A.len()] as char).collect()
}

/// Classroom key shared by the teacher and its paired students: 32 random bytes as hex.
pub fn new_classroom_key() -> String {
    hex(&rand::random::<[u8; 32]>())
}

/// Public id of a classroom key (sent in beacons so students find their teacher).
pub fn key_id(key: &str) -> String {
    hex(&Sha256::new().chain_update(b"lanlab-kid|").chain_update(key).finalize())[..16].to_string()
}

/// 6-digit pairing PIN.
pub fn new_pin() -> String {
    format!("{:06}", rand::Rng::gen_range(&mut rand::rngs::OsRng, 0..1_000_000u32))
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
        let k = new_classroom_key();
        assert!(k.len() == 64 && k.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_eq!(key_id(&k).len(), 16);
        let h = hash_password("salt", "pw");
        assert!(hash_is_current(&h) && verify_password("salt", "pw", &h));
        assert!(!verify_password("salt", "px", &h) && !verify_password("salz", "pw", &h));
        let old = legacy_hash("salt", "pw");
        assert!(!hash_is_current(&old) && verify_password("salt", "pw", &old) && !verify_password("salt", "", &old));
        assert!(!verify_password("salt", "pw", ""));
        let p = new_pin();
        assert!(p.len() == 6 && p.bytes().all(|c| c.is_ascii_digit()));
    }
}
