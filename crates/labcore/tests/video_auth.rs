//! stage1.md §5: `VideoRx` drops unauthenticated 'L''V' packets before the assembler and drops everything
//! while it has no key; authenticated frames reach `on_frame`.
//!
//! Uses unicast to 127.0.0.1:VIDEO_PORT (the receive socket is bound to 0.0.0.0:47821), so no multicast
//! routing is needed. One `VideoRx` per process: its socket lives for the process, so this file has one test.

use labcore::net::MediaKey;
use labcore::video::VideoRx;
use std::net::{Ipv4Addr, UdpSocket};
use std::sync::mpsc;
use std::time::Duration;

const CH: u8 = 9;
const GROUP: u8 = 3;

fn pkt(frame: u32, idx: u16, count: u16, data: &[u8]) -> Vec<u8> {
    let mut p = vec![b'L', b'V', CH, GROUP];
    p.extend(frame.to_le_bytes());
    p.extend(idx.to_le_bytes());
    p.extend(count.to_le_bytes());
    p.extend(data);
    p
}

fn sealed(k: &MediaKey, mut p: Vec<u8>) -> Vec<u8> {
    assert!(k.seal(&mut p));
    p
}

#[test]
fn only_authenticated_video_reaches_on_frame() {
    let key = MediaKey::default(); // starts without a key
    let (tx, rx) = mpsc::channel::<(u8, Vec<u8>)>();
    let vrx = VideoRx::new(CH, Ipv4Addr::LOCALHOST, key.clone(), move |g, j| {
        tx.send((g, j)).ok();
    })
    .expect("VideoRx::new");
    vrx.set_groups(&[GROUP]);
    let s = UdpSocket::bind("127.0.0.1:0").unwrap();
    let send = |p: &[u8]| {
        s.send_to(p, ("127.0.0.1", labcore::VIDEO_PORT)).unwrap();
        std::thread::sleep(Duration::from_millis(30));
    };
    let wait = Duration::from_secs(if std::env::var_os("CI").is_some() { 15 } else { 5 });
    let quiet = Duration::from_millis(700);

    let real = MediaKey::random();

    // 1. receiver without a key drops even correctly sealed packets
    send(&sealed(&real, pkt(1, 0, 1, b"nokey")));
    assert_eq!(rx.recv_timeout(quiet).ok(), None, "§5: a receiver without a key must drop everything");

    assert!(key.set_hex(&real.hex()));

    // 2. untagged, wrongly tagged and tampered packets never produce frames
    send(&pkt(2, 0, 1, b"untagged-plus-8b")); // 8+ bytes past the header, could pass as a "tag"
    send(&sealed(&MediaKey::random(), pkt(3, 0, 1, b"wrongkey")));
    let mut t = sealed(&real, pkt(4, 0, 1, b"tampered"));
    t[12] ^= 1;
    send(&t);
    assert_eq!(rx.recv_timeout(quiet).ok(), None, "unauthenticated packet reached on_frame");

    // 3. an unauthenticated fragment must not touch the assembler: forged part 0 of frame 10,
    //    then the authentic part 1 must NOT complete a frame
    send(&pkt(10, 0, 2, b"EVIL"));
    send(&sealed(&MediaKey::random(), pkt(10, 0, 2, b"EVIL")));
    send(&sealed(&real, pkt(10, 1, 2, b"-two")));
    assert_eq!(rx.recv_timeout(quiet).ok(), None, "forged fragment was merged into an authentic frame");

    // 4. the authentic part 0 completes the frame with authentic bytes only (tag stripped)
    send(&sealed(&real, pkt(10, 0, 2, b"one")));
    let (g, jpeg) = rx.recv_timeout(wait).expect("authenticated frame never reached on_frame (is UDP 47821 free?)");
    assert_eq!(g, GROUP);
    assert_eq!(jpeg, b"one-two", "frame must be the authentic parts without tags");

    // 5. single-part authenticated frame also works; nothing else is pending
    send(&sealed(&real, pkt(11, 0, 1, b"frame11")));
    assert_eq!(rx.recv_timeout(wait).map(|x| x.1).ok(), Some(b"frame11".to_vec()));
    assert_eq!(rx.recv_timeout(quiet).ok(), None, "unexpected extra frame");
}
