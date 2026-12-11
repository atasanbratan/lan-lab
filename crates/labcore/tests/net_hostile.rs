//! Hostile-peer tests for `labcore::net` (security audit: hostile students on the LAN).
//! - `read_frame` must not trust the header's lengths before the bytes arrive.
//! - `listen_beacons` keeps at most `MAX_SEEN` distinct (ip, kid) entries.
//!
//! A counting global allocator records, per thread, the largest single allocation request, so a
//! regression back to `vec![0; claimed_len]` is caught even though it would still return `Err`.

use labcore::net::{self, Beacon, MAX_BIN, MAX_JSON};
use serde_json::json;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::net::UdpSocket;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

struct Tracking;

thread_local! {
    static LARGEST: Cell<usize> = const { Cell::new(0) };
}

fn note(size: usize) {
    // try_with: the thread-local may already be gone while a thread is shutting down
    let _ = LARGEST.try_with(|c| c.set(c.get().max(size)));
}

unsafe impl GlobalAlloc for Tracking {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        note(l.size());
        System.alloc(l)
    }
    unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
        note(l.size());
        System.alloc_zeroed(l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        note(new);
        System.realloc(p, l, new)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        System.dealloc(p, l)
    }
}

#[global_allocator]
static GLOBAL: Tracking = Tracking;

/// Largest allocation the current thread makes while running `f` on a current-thread runtime.
fn largest_alloc_during<T>(f: impl std::future::Future<Output = T>) -> (T, usize) {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    LARGEST.with(|c| c.set(0));
    let out = rt.block_on(f);
    (out, LARGEST.with(|c| c.get()))
}

const ALLOC_LIMIT: usize = 1 << 20;

fn header(jl: u32, bl: u32) -> Vec<u8> {
    let mut h = jl.to_be_bytes().to_vec();
    h.extend(bl.to_be_bytes());
    h
}

/// Header claiming `jl`/`bl`, then `body`, then EOF: `read_frame` must fail fast and small.
fn assert_short_frame_rejected(jl: u32, bl: u32, body: &[u8]) {
    let mut wire = header(jl, bl);
    wire.extend(body);
    let started = Instant::now();
    let (res, largest) = largest_alloc_during(async move {
        let (mut a, mut b) = tokio::io::duplex(1 << 16);
        a.write_all(&wire).await.unwrap();
        drop(a);
        tokio::time::timeout(Duration::from_secs(5), net::read_frame(&mut b)).await
    });
    let res = res.unwrap_or_else(|_| panic!("read_frame hung on a truncated frame (jl={jl}, bl={bl})"));
    assert!(res.is_err(), "truncated frame (jl={jl}, bl={bl}, {} body bytes) accepted", body.len());
    assert!(
        largest < ALLOC_LIMIT,
        "read_frame allocated {largest} bytes up front for a frame claiming jl={jl} bl={bl} with only {} bytes sent",
        body.len()
    );
    assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
}

#[test]
fn huge_json_claim_with_ten_bytes_is_rejected_without_allocating() {
    assert_short_frame_rejected(MAX_JSON as u32, MAX_BIN as u32, b"{\"t\":\"x\"}0");
    assert_short_frame_rejected(MAX_JSON as u32, 0, b"0123456789");
}

#[test]
fn huge_binary_claim_after_valid_json_is_rejected_without_allocating() {
    let j = br#"{"t":"x"}"#;
    let mut body = j.to_vec();
    body.extend(b"0123456789");
    assert_short_frame_rejected(j.len() as u32, MAX_BIN as u32, &body);
}

#[test]
fn header_over_limit_is_rejected_without_waiting_for_body() {
    for (jl, bl) in [(MAX_JSON as u32 + 1, 0), (2, MAX_BIN as u32 + 1), (u32::MAX, u32::MAX)] {
        let (res, largest) = largest_alloc_during(async move {
            let (mut a, mut b) = tokio::io::duplex(1 << 16);
            a.write_all(&header(jl, bl)).await.unwrap();
            // writer stays open: the error must come from the header alone
            let r = tokio::time::timeout(Duration::from_secs(5), net::read_frame(&mut b)).await;
            drop(a);
            r
        });
        let res = res.unwrap_or_else(|_| panic!("over-limit header (jl={jl}, bl={bl}) waited for a body"));
        assert!(res.is_err(), "over-limit header (jl={jl}, bl={bl}) accepted");
        assert!(largest < ALLOC_LIMIT, "allocated {largest} bytes for an over-limit header");
    }
}

#[test]
fn normal_frames_round_trip_back_to_back() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let big: Vec<u8> = (0..3_000_000u32).map(|i| (i * 7) as u8).collect();
        let long_text = "é".repeat(100_000);
        let frames = vec![
            (json!({"t": "a"}), vec![]),
            (json!({"t": "b", "n": 1}), b"bin".to_vec()),
            (json!({"t": "c", "text": long_text}), big.clone()),
            (json!({"t": "d"}), vec![0u8]),
        ];
        let (mut a, mut b) = tokio::io::duplex(1 << 16);
        let sent = frames.clone();
        let writer = tokio::spawn(async move {
            for (m, bin) in &sent {
                net::write_frame(&mut a, m, bin).await.unwrap();
            }
        });
        for (m, bin) in &frames {
            let f = net::read_frame(&mut b).await.expect("valid frame rejected");
            assert_eq!(&f.msg, m);
            assert!(&f.bin == bin, "binary part of {} changed ({} vs {} bytes)", m["t"], f.bin.len(), bin.len());
        }
        writer.await.unwrap();
        // clean EOF after the last frame is an error (no frame), not a hang
        assert!(net::read_frame(&mut b).await.is_err());
    });
}

#[test]
fn decode_frame_matches_read_frame_limits() {
    assert!(net::decode_frame(&header(MAX_JSON as u32 + 1, 0)).is_err());
    let mut w = header(2, 10);
    w.extend(b"{}");
    assert!(net::decode_frame(&w).is_err(), "short binary part accepted");
    let ok = net::encode_frame(&json!({"t": "x"}), b"yz").unwrap();
    let f = net::decode_frame(&ok).unwrap();
    assert_eq!(f.msg["t"], "x");
    assert_eq!(f.bin, b"yz");
}

// ---------------- beacons ----------------

fn beacon(kid: &str, ch: u8) -> Vec<u8> {
    serde_json::to_vec(&Beacon {
        lanlab: 2,
        ch,
        room: "Spoof".into(),
        teacher: "T".into(),
        course: String::new(),
        port: 1,
        http: 2,
        kid: kid.into(),
        pairing: false,
    })
    .unwrap()
}

/// Binds the real DISCOVERY_PORT (only test in this binary that does). Packets go to 127.0.0.1;
/// another listener on this machine (an installed studentd) may steal unicast datagrams on Windows.
#[test]
fn spoofed_beacon_flood_is_capped_and_existing_entries_still_update() {
    const SENT: usize = 1000;
    let listener = std::thread::spawn(|| net::listen_beacons(Duration::from_secs(4)));
    std::thread::sleep(Duration::from_millis(400));
    let s = UdpSocket::bind("127.0.0.1:0").unwrap();
    let to = ("127.0.0.1", labcore::DISCOVERY_PORT);
    s.send_to(&beacon("first", 1), to).unwrap();
    for i in 0..SENT {
        s.send_to(&beacon(&format!("spoof-{i:04}"), 3), to).unwrap();
        if i % 32 == 0 {
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    // an entry admitted before the flood still takes newer beacons once the list is full
    std::thread::sleep(Duration::from_millis(100));
    s.send_to(&beacon("first", 9), to).unwrap();
    let seen = listener.join().unwrap();
    assert!(seen.len() <= net::MAX_SEEN, "listen_beacons kept {} entries (cap {})", seen.len(), net::MAX_SEEN);
    assert_eq!(
        seen.len(),
        net::MAX_SEEN,
        "expected the list to fill up to the cap from {SENT} distinct beacons (packets lost or stolen by another listener?)"
    );
    assert_eq!(net::MAX_SEEN, 256);
    let first = seen.iter().find(|(_, b)| b.kid == "first").expect("first beacon missing");
    assert_eq!(first.1.ch, 9, "latest beacon for an existing (ip, kid) must win even when the list is full");
}
