//! Release signing: `sign_release <file>...` writes `<file>.sig` (hex Ed25519 over SHA-256 of the file)
//! with the vendor secret key from env `LANLAB_VENDOR_KEY`. Used by .github/workflows/release.yml.
//! `sign_release --export-secret <vendor.key>` prints the secret key hex (passphrase read from stdin), for that secret.

use anyhow::{bail, Context, Result};
use labcore::license;

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [flag, path] = args.as_slice() {
        if flag == "--export-secret" {
            eprint!("Passphrase of {path}: ");
            let mut pass = String::new();
            std::io::stdin().read_line(&mut pass)?;
            let text = std::fs::read_to_string(path).with_context(|| format!("reading {path}"))?;
            println!("{}", license::decrypt_secret_key(&text, pass.trim_end_matches(['\r', '\n']))?);
            return Ok(());
        }
    }
    let key = std::env::var("LANLAB_VENDOR_KEY").context("set LANLAB_VENDOR_KEY to the vendor secret key (hex)")?;
    let key = key.trim();
    // students check against the compiled-in keys/vendor.pub: a different key would make every update fail
    let public = license::public_key_of(key)?;
    if !public.eq_ignore_ascii_case(license::vendor_public_key()) {
        bail!("LANLAB_VENDOR_KEY does not match keys/vendor.pub (its public key is {public})");
    }
    let files = args;
    if files.is_empty() {
        bail!("usage: sign_release <file>...");
    }
    for f in files {
        let sig = license::sign_file(&std::fs::read(&f).with_context(|| format!("reading {f}"))?, key)?;
        std::fs::write(format!("{f}.sig"), sig)?;
        println!("signed {f}");
    }
    Ok(())
}
