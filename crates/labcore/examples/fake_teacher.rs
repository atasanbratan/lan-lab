//! Headless protocol check against a real LanLab Student:
//! beacon → handshake → commands → replies.
//! Usage: cargo run -p labcore --example fake_teacher -- <channel> <key>
use labcore::{auth, net, CONTROL_PORT};
use serde_json::json;
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use std::time::Duration;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut a = std::env::args().skip(1);
    let ch: u64 = a.next().unwrap_or("1".into()).parse()?;
    let key = a.next().unwrap_or_default();
    let stop = Arc::new(AtomicBool::new(false));
    net::spawn_beacon(Arc::new(Mutex::new(json!({"lanlab": 1, "ch": ch, "teacher": "Fake", "course": "Test", "port": CONTROL_PORT}))), stop);
    let l = tokio::net::TcpListener::bind(("0.0.0.0", CONTROL_PORT)).await?;
    println!("waiting for a student on channel {ch}...");
    let (s, peer) = tokio::time::timeout(Duration::from_secs(30), l.accept()).await??;
    let (mut r, mut w) = s.into_split();
    let hello = net::read_frame(&mut r).await?.msg;
    println!("hello from {peer}: host={} mid={}", hello["host"], hello["mid"]);
    let nt = auth::nonce();
    let ns = hello["nonce"].as_str().unwrap_or("");
    net::write_frame(&mut w, &json!({"t": "welcome", "proof": auth::proof(&key, "T", ns), "nonce": nt, "teacher": "Fake", "course": "Test", "http": 47813}), &[]).await?;
    let a = net::read_frame(&mut r).await?.msg;
    anyhow::ensure!(a["t"] == "auth" && auth::verify(&key, "S", &nt, a["proof"].as_str().unwrap_or("")), "student proof failed");
    println!("PASS handshake");

    for m in [json!({"t": "ping"}), json!({"t": "audio", "listen": [], "talk": []}), json!({"t": "channel", "ch": 0}), json!({"t": "thumbs", "ms": 500, "w": 320, "q": 40})] {
        net::write_frame(&mut w, &m, &[]).await?;
    }
    let (mut err, mut thumb) = (false, false);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !(err && thumb) && tokio::time::Instant::now() < deadline {
        let Ok(Ok(f)) = tokio::time::timeout(Duration::from_secs(3), net::read_frame(&mut r)).await else { break };
        match f.msg["t"].as_str() {
            Some("err") => {
                println!("PASS error reply: {} -> {}", f.msg["what"], f.msg["error"]);
                err = true;
            }
            Some("thumb") => {
                let jpeg = f.bin.starts_with(&[0xFF, 0xD8]);
                println!("{} thumbnail: {} bytes, jpeg={jpeg}", if jpeg { "PASS" } else { "FAIL" }, f.bin.len());
                thumb = jpeg;
            }
            other => println!("other: {other:?}"),
        }
    }
    net::write_frame(&mut w, &json!({"t": "thumbs", "ms": 0}), &[]).await.ok();
    anyhow::ensure!(err && thumb, "missing replies (err={err}, thumb={thumb})");
    println!("ALL PASS");
    Ok(())
}
