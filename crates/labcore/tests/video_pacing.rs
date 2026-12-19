//! Regression: `VideoTx::send` paces a frame at ~190 us per packet (bursts of 8). The old pacing sent
//! 48 packets back-to-back then slept 500 us, and a Windows student's NIC dropped ~70% of packets.

use labcore::net::MediaKey;
use labcore::video::VideoTx;
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};

#[test]
fn send_paces_a_large_frame() {
    let tx = VideoTx::new(9, Ipv4Addr::LOCALHOST, MediaKey::random()).expect("VideoTx::new");
    // 200 packets: the last one sleeps until 190 us * 200 = 38 ms after start.
    // Old code took ~2 ms on Linux and 5-25 ms on Windows (four 500 us sleeps, coarse timer).
    let jpeg = vec![0u8; 240_000];
    let t = Instant::now();
    tx.send(3, &jpeg);
    let took = t.elapsed();
    assert!(took >= Duration::from_millis(36), "200 packets sent in {took:?}: not paced (expected >= ~38 ms)");
    assert!(took < Duration::from_secs(1), "200 packets took {took:?}: pacing far too slow");
}
