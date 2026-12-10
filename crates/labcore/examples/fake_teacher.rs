//! Headless protocol check against a real LanLab Student:
//! beacon v2 → (optional PIN pairing) → handshake → encrypted session → commands → replies.
//! Usage: cargo run -p labcore --example fake_teacher -- <channel> [key] [pin]
//! Without a key a fresh one is made; pair the student with the printed PIN first.
use labcore::secure::{Role, SessionKeys};
use labcore::{auth, net, pair, CONTROL_PORT, HTTP_PORT};
use serde_json::json;
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use std::time::Duration;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut a = std::env::args().skip(1);
    let ch: u8 = a.next().unwrap_or("1".into()).parse()?;
    let key = a.next().filter(|k| !k.is_empty()).unwrap_or_else(auth::new_classroom_key);
    let pin = a.next().unwrap_or_else(auth::new_pin);
    let beacon = net::Beacon {
        lanlab: 2,
        ch,
        room: "Fake room".into(),
        teacher: "Fake".into(),
        course: "Test".into(),
        port: CONTROL_PORT,
        http: HTTP_PORT,
        kid: auth::key_id(&key),
        pairing: true,
    };
    net::spawn_beacon(Arc::new(Mutex::new(serde_json::to_value(&beacon)?)), Arc::new(AtomicBool::new(false)));
    let l = tokio::net::TcpListener::bind(("0.0.0.0", CONTROL_PORT)).await?;
    println!("channel {ch}, kid {}, pairing PIN {pin}; waiting for a student...", beacon.kid);

    let (mut s, peer, hello) = loop {
        let (mut s, peer) = tokio::time::timeout(Duration::from_secs(120), l.accept()).await??;
        let hello = net::read_frame(&mut s).await?.msg;
        if hello["t"] != "pair_hello" {
            break (s, peer, hello);
        }
        let offer = pair::PairResult { key: key.clone(), room: beacon.room.clone(), teacher: beacon.teacher.clone() };
        match pair::pair_teacher(s, hello, &pin, &offer).await {
            Ok(info) => println!("PASS paired {peer}: {info}"),
            Err(e) => println!("FAIL pairing {peer}: {e}"),
        }
    };
    println!("hello from {peer}: host={} mid={}", hello["host"], hello["mid"]);
    let nt = auth::nonce();
    let ns = hello["nonce"].as_str().unwrap_or("");
    net::write_frame(&mut s, &json!({"t": "welcome", "proof": auth::proof(&key, "T", ns), "nonce": nt, "teacher": "Fake", "course": "Test", "http": HTTP_PORT}), &[]).await?;
    let a = net::read_frame(&mut s).await?.msg;
    anyhow::ensure!(a["t"] == "auth" && auth::verify(&key, "S", &nt, a["proof"].as_str().unwrap_or("")), "student proof failed");
    println!("PASS handshake");
    let (r, w) = s.into_split();
    let (mut r, mut w) = SessionKeys::derive(&key, ns, &nt, Role::Teacher).split(r, w);

    for m in [json!({"t": "ping"}), json!({"t": "audio", "listen": [], "talk": []}), json!({"t": "channel", "ch": 0}), json!({"t": "thumbs", "ms": 500, "w": 320, "q": 40})] {
        w.write_frame(&m, &[]).await?;
    }
    let (mut err, mut thumb) = (false, false);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !(err && thumb) && tokio::time::Instant::now() < deadline {
        let Ok(Ok(f)) = tokio::time::timeout(Duration::from_secs(3), r.read_frame()).await else { break };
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
    w.write_frame(&json!({"t": "thumbs", "ms": 0}), &[]).await.ok();
    anyhow::ensure!(err && thumb, "missing replies (err={err}, thumb={thumb})");
    println!("ALL PASS");
    Ok(())
}
