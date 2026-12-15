# Stage 3 spec — licensing, license generator, signed updates, releases

## 1. Vendor key and signatures — `labcore::license`
Ed25519 (`ed25519-dalek` 2). The vendor **public** key is compiled in from `keys/vendor.pub` (64 hex chars, committed).
The private key never enters the repo.

```rust
pub fn machine_code() -> String;   // "XXXX-XXXX-XXXX-XXXX" uppercase hex from SHA-256("lanlab-machine|" + OS id)
                                   // OS id: Windows HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid, Linux /etc/machine-id
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct License { pub v: u8, pub id: String, pub customer: String, pub machine: String,
                     pub students: u32, pub expires: Option<String> /* "YYYY-MM-DD", inclusive */, pub issued: String }
pub fn sign_license(lic: &License, secret_key_hex: &str) -> anyhow::Result<String>; // .lic file text
pub fn verify_license(text: &str, public_key_hex: &str) -> anyhow::Result<License>; // Err on bad sig / malformed
// hex Ed25519 sig of SHA-256(bytes) || version (UTF-8, trimmed) — binds the package to its version (no relabelling)
pub fn sign_file(bytes: &[u8], version: &str, secret_key_hex: &str) -> anyhow::Result<String>;
pub fn verify_file(bytes: &[u8], version: &str, sig_hex: &str, public_key_hex: &str) -> bool;
pub fn vendor_public_key() -> &'static str;                                          // from keys/vendor.pub
```
`.lic` text = JSON `{"license":{...},"sig":"<hex over the canonical JSON of license>"}`; canonical = serde_json with the
struct's field order.

## 2. Entitlement — `labcore::license::Entitlement`
```rust
pub struct TrialState { pub first_run: String, pub last_seen: String }   // "YYYY-MM-DD"
pub enum Mode { Licensed, Trial, TrialEnded, Expired, WrongMachine, ClockRollback }
pub struct Entitlement { pub mode: Mode, pub max_students: u32, pub days_left: Option<i64>, pub customer: Option<String> }
pub fn entitlement(lic: Option<&License>, machine: &str, today: &str, trial: &TrialState) -> Entitlement;
```
Rules: valid license for this machine, not expired → Licensed, max = students. License expired (today > expires) →
Expired, max 5. License for another machine → WrongMachine, max 5. No license: today − first_run < 30 days → Trial,
unlimited (u32::MAX), days_left; otherwise TrialEnded, max 5. If today < last_seen − 1 day → ClockRollback, max 5
(regardless of license). Teacher persists `last_seen = max(last_seen, today)` and an HMAC over the trial state.

Teacher enforcement: when connected (authenticated) students would exceed `max_students`, the newest is refused with
`{"t":"err","what":"license","error":"student limit reached"}` and the teacher shows a banner. License screen
(About → License): mode, customer, limit, expiry, machine code (copy button), "Load license file…".

## 3. License generator (vendor only) — crate `crates/licensegen`, Tauri app "LanLab License Manager"
* First run: **Create vendor key** (passphrase twice) → writes `vendor.key` (secret key encrypted: scrypt N=2^15 +
  ChaCha20-Poly1305, JSON `{v,salt,nonce,ct}`) and shows the public key hex to put into `keys/vendor.pub`; or **Open key**.
* Form: customer, machine code (validated format), students, expiry (date or "never"), notes → **Create license** → save
  `.lic`. Issued list (date, id, customer, machine, students, expiry, notes) stored in `licenses.json` next to the key,
  searchable, CSV export, "Re-issue" (prefills form, e.g. for a machine change).
* Not bundled into any customer installer; built only by `release.yml` as a separate artifact (or locally).

## 4. Signed student updates over LAN
* Release CI signs every installer: `<file>.sig` = `sign_file` hex with the release version (the tag without `v`, the
  same string as `latest.json`'s `version`): `sign_release --version <x.y.z> <file>...`, using secret
  `LANLAB_VENDOR_KEY` (hex secret key).
* Teacher: Settings → Updates: "Check now" fetches `update_url` (default
  `https://github.com/atasanbratan/lanlab-releases/releases/latest/download/latest.json`) =
  `{"version","notes","files":{"teacher-windows","teacher-linux","student-windows","student-linux"}}` (URLs; each has
  a `.sig` alongside). Shows "Update available" for the teacher (opens the download page). "Download student updates"
  saves student installers + sigs into `Documents/LanLab/Updates`. Quiet check at startup when online.
* "Update students" (Tools): for each online student whose `ver` < package version, teacher shares the matching OS
  package and sends `{"t":"update","version","url","sig","name"}`. `lanlab-studentd` downloads from the teacher's HTTP
  server, checks `verify_file(bytes, version, sig)` against the compiled-in vendor key and that version > own (one
  update at a time per service), then installs silently
  (Windows: run the NSIS installer with `/S` detached, it restarts the service; Linux: `apt-get install -y ./file.deb`
  or `dpkg -i`), replying `{"t":"update_r","ok",error?}`. A bad signature is refused and reported.

## 5. Releases
`release.yml` on `v*` tags: builds, signs (`.sig`), generates `latest.json`, publishes to this repo's release and to
`atasanbratan/lanlab-releases` (secret `RELEASES_TOKEN`). A repository ruleset restricts creating `v*` tags to admins.

## 6. Tests (by test-only agents)
Round-trip sign/verify, tampered license/file rejected, wrong key rejected, entitlement table for every rule and
boundary (day 29/30, expiry day inclusive, rollback by 1 vs 2 days), machine_code format/stability, encrypted vendor key
file round-trip + wrong passphrase, e2e: studentd refuses an update with a bad signature and accepts a good one
(with a dummy installer command overridable by env `LANLAB_UPDATE_DRYRUN=1`, which only verifies and reports).

## 7. Additions (exact names for tests)
```rust
// labcore::license
pub fn generate_keypair() -> (String, String);                       // (secret_key_hex, public_key_hex), 64 hex each
pub fn public_key_of(secret_key_hex: &str) -> anyhow::Result<String>;
pub fn encrypt_secret_key(secret_key_hex: &str, passphrase: &str) -> anyhow::Result<String>;  // vendor.key JSON text
pub fn decrypt_secret_key(text: &str, passphrase: &str) -> anyhow::Result<String>;          // Err on wrong passphrase
pub fn trial_mac(trial: &TrialState, machine: &str) -> String;       // hex HMAC the teacher stores beside the trial state
```
* `vendor_public_key()` returns env `LANLAB_VENDOR_PUB` **only in debug builds** (`cfg(debug_assertions)`), so tests can
  sign with their own key; release builds always use `keys/vendor.pub`.
* `keys/vendor.pub` in the repo starts as a **development key**; the vendor replaces it with the public key from the
  License Manager before the first release (documented in `RELEASING.md`). The development secret key is not committed.
* Teacher commands: `license_get` → `{mode, maxStudents, daysLeft, customer, expires, machine}`; `license_load {path}`.
* Studentd with env `LANLAB_UPDATE_DRYRUN=1`: verifies and replies `update_r {ok:true, dryRun:true}` without installing.
