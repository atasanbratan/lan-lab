//! Create an encrypted vendor key file and print its public key (put that into keys/vendor.pub).
//! Usage: cargo run -p labcore --example vendor_keygen -- <out/vendor.key> <passphrase>
//! Never put the key file inside the repository.

fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let [out, pass] = &a[..] else { anyhow::bail!("usage: vendor_keygen <out/vendor.key> <passphrase>") };
    anyhow::ensure!(!std::path::Path::new(out).exists(), "{out} already exists");
    let (sk, pk) = labcore::license::generate_keypair();
    let text = labcore::license::encrypt_secret_key(&sk, pass)?;
    anyhow::ensure!(labcore::license::decrypt_secret_key(&text, pass)? == sk, "key file round-trip failed");
    std::fs::write(out, text)?;
    println!("{pk}");
    Ok(())
}
