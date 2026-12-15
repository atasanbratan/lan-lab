//! Licensing: Ed25519-signed license files and installer signatures, the encrypted vendor key file,
//! and the pure entitlement rules (license / 30-day trial / clock rollback). See docs/specs/stage3.md §1, §2, §7.

use crate::auth::{hex, unhex};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use chrono::NaiveDate;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const TRIAL_DAYS: i64 = 30;
/// Student limit outside a valid license or trial.
pub const FREE_STUDENTS: u32 = 5;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct License {
    pub v: u8,
    pub id: String,
    pub customer: String,
    pub machine: String,
    pub students: u32,
    /// "YYYY-MM-DD", inclusive; None = never expires.
    pub expires: Option<String>,
    pub issued: String,
}

#[derive(Serialize, Deserialize)]
struct LicFile {
    license: License,
    sig: String,
}

// ---------- dates ----------

/// Strict "YYYY-MM-DD".
pub fn parse_date(s: &str) -> Option<NaiveDate> {
    let b = s.as_bytes();
    let shape = b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() });
    shape.then(|| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()).flatten()
}

/// Local date "YYYY-MM-DD".
pub fn today() -> String {
    chrono::Local::now().date_naive().format("%Y-%m-%d").to_string()
}

// ---------- machine code ----------

/// "XXXX-XXXX-XXXX-XXXX" uppercase hex.
pub fn is_machine_code(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 19 && b.iter().enumerate().all(|(i, c)| if i % 5 == 4 { *c == b'-' } else { c.is_ascii_digit() || (b'A'..=b'F').contains(c) })
}

pub fn machine_code() -> String {
    // shortcut: falls back to the hostname when the OS id is unreadable, so such machines can collide by name
    let id = os_machine_id().unwrap_or_else(crate::sys::hostname);
    let h = Sha256::digest(format!("lanlab-machine|{id}").as_bytes());
    let x = hex(&h[..8]).to_uppercase();
    format!("{}-{}-{}-{}", &x[0..4], &x[4..8], &x[8..12], &x[12..16])
}

#[cfg(windows)]
fn os_machine_id() -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6464KEY};
    let w = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (key, val) = (w(r"SOFTWARE\Microsoft\Cryptography"), w("MachineGuid"));
    let mut buf = [0u16; 128];
    let mut size = (buf.len() * 2) as u32;
    // SAFETY: valid NUL-terminated strings, buffer and size describe `buf`.
    let rc = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), val.as_ptr(), RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut size)
    };
    if rc != 0 {
        return None;
    }
    let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    let s = String::from_utf16_lossy(&buf[..n]).trim().to_string();
    (!s.is_empty()).then_some(s)
}

#[cfg(not(windows))]
fn os_machine_id() -> Option<String> {
    ["/etc/machine-id", "/var/lib/dbus/machine-id"]
        .iter()
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .find(|s| !s.is_empty())
}

// ---------- keys & signatures ----------

fn key32(h: &str, what: &str) -> Result<[u8; 32]> {
    unhex(h.trim()).and_then(|v| v.try_into().ok()).ok_or_else(|| anyhow!("bad {what} (expected 64 hex chars)"))
}

fn signing_key(secret_key_hex: &str) -> Result<SigningKey> {
    Ok(SigningKey::from_bytes(&key32(secret_key_hex, "secret key")?))
}

fn verifying_key(public_key_hex: &str) -> Result<VerifyingKey> {
    VerifyingKey::from_bytes(&key32(public_key_hex, "public key")?).map_err(|_| anyhow!("bad public key"))
}

fn sig_of(sig_hex: &str) -> Option<Signature> {
    let b: [u8; 64] = unhex(sig_hex.trim())?.try_into().ok()?;
    Some(Signature::from_bytes(&b))
}

/// (secret_key_hex, public_key_hex).
pub fn generate_keypair() -> (String, String) {
    let k = SigningKey::from_bytes(&rand::random::<[u8; 32]>());
    (hex(&k.to_bytes()), hex(k.verifying_key().as_bytes()))
}

pub fn public_key_of(secret_key_hex: &str) -> Result<String> {
    Ok(hex(signing_key(secret_key_hex)?.verifying_key().as_bytes()))
}

/// Compiled-in vendor public key (`keys/vendor.pub`); debug builds honour env `LANLAB_VENDOR_PUB` for tests.
pub fn vendor_public_key() -> &'static str {
    #[cfg(debug_assertions)]
    if let Ok(k) = std::env::var("LANLAB_VENDOR_PUB") {
        return Box::leak(k.trim().to_string().into_boxed_str());
    }
    include_str!("../../../keys/vendor.pub").trim()
}

fn check_license(lic: &License) -> Result<()> {
    ensure!(lic.v == 1, "unsupported license version {}", lic.v);
    ensure!(parse_date(&lic.issued).is_some(), "bad issued date");
    if let Some(e) = &lic.expires {
        ensure!(parse_date(e).is_some(), "bad expiry date");
    }
    Ok(())
}

/// `.lic` file text: `{"license":{...},"sig":"<hex>"}`, signature over `serde_json::to_string(lic)`.
pub fn sign_license(lic: &License, secret_key_hex: &str) -> Result<String> {
    check_license(lic)?;
    let sig = signing_key(secret_key_hex)?.sign(serde_json::to_string(lic)?.as_bytes());
    Ok(serde_json::to_string_pretty(&LicFile { license: lic.clone(), sig: hex(&sig.to_bytes()) })?)
}

pub fn verify_license(text: &str, public_key_hex: &str) -> Result<License> {
    let f: LicFile = serde_json::from_str(text.trim_start_matches('\u{feff}')).context("not a license file")?;
    let sig = sig_of(&f.sig).ok_or_else(|| anyhow!("bad signature"))?;
    verifying_key(public_key_hex)?
        .verify_strict(serde_json::to_string(&f.license)?.as_bytes(), &sig)
        .map_err(|_| anyhow!("license signature is not valid"))?;
    check_license(&f.license)?;
    Ok(f.license)
}

/// Signed message of a release file: SHA-256(bytes) || version (UTF-8), so a package can't be replayed
/// under another (higher) version number.
fn file_message(bytes: &[u8], version: &str) -> Vec<u8> {
    let mut m = Sha256::digest(bytes).to_vec();
    m.extend_from_slice(version.trim().as_bytes());
    m
}

/// Hex Ed25519 signature of SHA-256(bytes) || version.
pub fn sign_file(bytes: &[u8], version: &str, secret_key_hex: &str) -> Result<String> {
    Ok(hex(&signing_key(secret_key_hex)?.sign(&file_message(bytes, version)).to_bytes()))
}

pub fn verify_file(bytes: &[u8], version: &str, sig_hex: &str, public_key_hex: &str) -> bool {
    match (verifying_key(public_key_hex), sig_of(sig_hex)) {
        (Ok(k), Some(s)) => k.verify_strict(&file_message(bytes, version), &s).is_ok(),
        _ => false,
    }
}

// ---------- encrypted vendor key file ----------

#[derive(Serialize, Deserialize)]
struct KeyFile {
    v: u8,
    salt: String,
    nonce: String,
    ct: String,
}

fn kdf(passphrase: &str, salt: &[u8]) -> Result<ChaCha20Poly1305> {
    let params = scrypt::Params::new(15, 8, 1, 32).map_err(|e| anyhow!("{e}"))?;
    let mut k = [0u8; 32];
    scrypt::scrypt(passphrase.as_bytes(), salt, &params, &mut k).map_err(|e| anyhow!("{e}"))?;
    Ok(ChaCha20Poly1305::new(Key::from_slice(&k)))
}

/// vendor.key JSON text: scrypt(N=2^15, r=8, p=1) + ChaCha20-Poly1305 over the raw secret key.
pub fn encrypt_secret_key(secret_key_hex: &str, passphrase: &str) -> Result<String> {
    let sk = key32(secret_key_hex, "secret key")?;
    let (salt, nonce) = (rand::random::<[u8; 16]>(), rand::random::<[u8; 12]>());
    let ct = kdf(passphrase, &salt)?.encrypt(Nonce::from_slice(&nonce), &sk[..]).map_err(|_| anyhow!("encryption failed"))?;
    Ok(serde_json::to_string_pretty(&KeyFile { v: 1, salt: hex(&salt), nonce: hex(&nonce), ct: hex(&ct) })?)
}

pub fn decrypt_secret_key(text: &str, passphrase: &str) -> Result<String> {
    let f: KeyFile = serde_json::from_str(text.trim_start_matches('\u{feff}')).context("not a vendor key file")?;
    ensure!(f.v == 1, "unsupported key file version {}", f.v);
    let (salt, nonce, ct) = match (unhex(&f.salt), unhex(&f.nonce), unhex(&f.ct)) {
        (Some(s), Some(n), Some(c)) if n.len() == 12 => (s, n, c),
        _ => bail!("corrupt vendor key file"),
    };
    let sk = kdf(passphrase, &salt)?.decrypt(Nonce::from_slice(&nonce), &ct[..]).map_err(|_| anyhow!("wrong passphrase"))?;
    ensure!(sk.len() == 32, "corrupt vendor key file");
    Ok(hex(&sk))
}

// ---------- entitlement ----------

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialState {
    pub first_run: String,
    pub last_seen: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Mode {
    Licensed,
    Trial,
    TrialEnded,
    Expired,
    WrongMachine,
    ClockRollback,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entitlement {
    pub mode: Mode,
    pub max_students: u32,
    pub days_left: Option<i64>,
    pub customer: Option<String>,
}

/// `lic` must already be signature-checked. Dates are "YYYY-MM-DD"; unparseable ones fail closed.
pub fn entitlement(lic: Option<&License>, machine: &str, today: &str, trial: &TrialState) -> Entitlement {
    let customer = lic.map(|l| l.customer.clone());
    let e = |mode, max_students, days_left| Entitlement { mode, max_students, days_left, customer: customer.clone() };
    let Some(now) = parse_date(today) else { return e(Mode::TrialEnded, FREE_STUDENTS, None) };
    if parse_date(&trial.last_seen).is_some_and(|seen| (seen - now).num_days() > 1) {
        return e(Mode::ClockRollback, FREE_STUDENTS, None);
    }
    match lic {
        Some(l) if !l.machine.eq_ignore_ascii_case(machine) => e(Mode::WrongMachine, FREE_STUDENTS, None),
        Some(l) => match l.expires.as_deref().map(parse_date) {
            None => e(Mode::Licensed, l.students, None),
            Some(Some(exp)) if now <= exp => e(Mode::Licensed, l.students, Some((exp - now).num_days())),
            Some(_) => e(Mode::Expired, FREE_STUDENTS, None),
        },
        None => match parse_date(&trial.first_run).map(|f| (now - f).num_days()) {
            Some(d) if d < TRIAL_DAYS => e(Mode::Trial, u32::MAX, Some(TRIAL_DAYS - d)),
            _ => e(Mode::TrialEnded, FREE_STUDENTS, None),
        },
    }
}

/// Hex HMAC-SHA256 the teacher stores beside the trial state, bound to this machine.
pub fn trial_mac(trial: &TrialState, machine: &str) -> String {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(b"lanlab-trial-v1").expect("hmac accepts any key");
    m.update(format!("{machine}|{}|{}", trial.first_run, trial.last_seen).as_bytes());
    hex(&m.finalize().into_bytes())
}

#[cfg(test)]
mod selfcheck {
    use super::*;

    #[test]
    fn roundtrip() {
        let (sk, pk) = generate_keypair();
        assert_eq!(public_key_of(&sk).unwrap(), pk);
        let lic = License { v: 1, id: "x".into(), customer: "c".into(), machine: machine_code(), students: 30, expires: None, issued: "2026-01-02".into() };
        let txt = sign_license(&lic, &sk).unwrap();
        assert_eq!(verify_license(&txt, &pk).unwrap(), lic);
        assert!(verify_license(&txt.replace("30", "31"), &pk).is_err());
        let s = sign_file(b"abc", "1.2.0", &sk).unwrap();
        assert!(verify_file(b"abc", "1.2.0", &s, &pk) && !verify_file(b"abd", "1.2.0", &s, &pk));
        assert!(!verify_file(b"abc", "9.2.0", &s, &pk), "signature replayed under another version");
        assert!(is_machine_code(&machine_code()));
        assert!(parse_date("2026-1-02").is_none() && parse_date("2026-02-30").is_none());
        let t = TrialState { first_run: "2026-01-01".into(), last_seen: "2026-01-03".into() };
        assert_eq!(entitlement(None, "m", "2026-01-30", &t).mode, Mode::Trial);
        assert_eq!(entitlement(None, "m", "2026-01-31", &t).mode, Mode::TrialEnded);
        assert_eq!(entitlement(None, "m", "2026-01-02", &t).mode, Mode::Trial);
        assert_eq!(entitlement(None, "m", "2026-01-01", &t).mode, Mode::ClockRollback);
    }
}
