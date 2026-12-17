//! Spec §1.1 / §5.3: classroom key, key id and PIN (`labcore::auth`).

use labcore::auth::{key_id, new_classroom_key, new_pin};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

fn is_lower_hex(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[test]
fn classroom_key_is_64_lowercase_hex_and_random() {
    let keys: Vec<String> = (0..50).map(|_| new_classroom_key()).collect();
    for k in &keys {
        assert_eq!(k.len(), 64, "{k}");
        assert!(is_lower_hex(k), "{k}");
    }
    assert_eq!(keys.iter().collect::<HashSet<_>>().len(), keys.len(), "repeated classroom key");
}

#[test]
fn key_id_matches_spec_formula() {
    for key in [new_classroom_key(), new_classroom_key(), "0".repeat(64), String::new(), "legacy-short".into()] {
        let digest = Sha256::digest(format!("lanlab-kid|{key}").as_bytes());
        let expected: String = digest.iter().map(|b| format!("{b:02x}")).collect::<String>()[..16].to_string();
        let id = key_id(&key);
        assert_eq!(id, expected, "key_id({key:?})");
        assert_eq!(id.len(), 16);
        assert!(is_lower_hex(&id));
    }
}

#[test]
fn key_id_is_deterministic_and_distinguishes_keys() {
    let (a, b) = (new_classroom_key(), new_classroom_key());
    assert_eq!(key_id(&a), key_id(&a.clone()));
    assert_ne!(key_id(&a), key_id(&b));
    let ids: HashSet<String> = (0..200).map(|_| key_id(&new_classroom_key())).collect();
    assert_eq!(ids.len(), 200);
}

#[test]
fn pin_is_six_digits_uniformish_with_leading_zeros() {
    let pins: Vec<String> = (0..3000).map(|_| new_pin()).collect();
    let mut per_pos = vec![HashSet::new(); 6];
    for p in &pins {
        assert_eq!(p.len(), 6, "{p:?}");
        assert!(p.bytes().all(|b| b.is_ascii_digit()), "{p:?}");
        for (i, c) in p.chars().enumerate() {
            per_pos[i].insert(c);
        }
    }
    // with 3000 uniform draws every digit appears in every position (miss chance ~1e-136)
    for (i, set) in per_pos.iter().enumerate() {
        assert_eq!(set.len(), 10, "position {i} only took {set:?}");
    }
    let leading_zero = pins.iter().filter(|p| p.starts_with('0')).count();
    assert!(leading_zero >= 150, "only {leading_zero}/3000 PINs start with 0 (expected ~300)");
    assert!(pins.iter().collect::<HashSet<_>>().len() > 2900, "too many repeated PINs");
}

#[test]
fn existing_auth_api_still_works() {
    let key = new_classroom_key();
    let n = labcore::auth::nonce();
    let p = labcore::auth::proof(&key, "T", &n);
    assert!(labcore::auth::verify(&key, "T", &n, &p));
    assert!(!labcore::auth::verify(&key, "S", &n, &p));
    assert!(!labcore::auth::verify(&new_classroom_key(), "T", &n, &p));
}
