//! Network test: the teacher sends numbered packets to the class audio and video multicast
//! groups; every student counts what arrived. Payload: `LLNT` + test id + u32 BE sequence.

use crate::{groups::CLASS, net, AUDIO_PORT, VIDEO_PORT};
use std::collections::HashSet;
use std::io;
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};

const MAGIC: &[u8; 4] = b"LLNT";

/// Random test id in UUID v4 text form.
pub fn new_id() -> String {
    let mut b: [u8; 16] = rand::random();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = crate::auth::hex(&b);
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

pub fn packet(id: &str, seq: u32) -> Vec<u8> {
    [MAGIC.as_slice(), id.as_bytes(), &seq.to_be_bytes()].concat()
}

/// Sequence number of a test packet for `id`, or None for anything else.
pub fn parse(id: &str, pkt: &[u8]) -> Option<u32> {
    let rest = pkt.strip_prefix(MAGIC.as_slice())?.strip_prefix(id.as_bytes())?;
    Some(u32::from_be_bytes(rest.try_into().ok()?))
}

/// Teacher (blocking): `count` packets to the audio and `count` to the video CLASS group of
/// `channel`, one of each every `ms`.
pub fn send(channel: u8, iface: Ipv4Addr, id: &str, count: u32, ms: u64) -> io::Result<()> {
    let s = net::mcast_socket(0, iface)?;
    let to = [(net::mcast_addr(77, channel, CLASS), AUDIO_PORT), (net::mcast_addr(78, channel, CLASS), VIDEO_PORT)];
    for seq in 0..count {
        let p = packet(id, seq);
        for a in to {
            s.send_to(&p, a)?;
        }
        std::thread::sleep(Duration::from_millis(ms));
    }
    Ok(())
}

/// Student (blocking): distinct sequence numbers below `count` received until `deadline`,
/// as (audio, video). Uses its own sockets, so the normal audio/video receivers are untouched.
pub fn receive(channel: u8, iface: Ipv4Addr, id: &str, count: u32, deadline: Instant) -> io::Result<(u32, u32)> {
    let one = |kind: u8, port: u16| -> io::Result<u32> {
        let s = net::mcast_socket(port, iface)?;
        net::join_group(&s, net::mcast_addr(kind, channel, CLASS));
        let mut seen = HashSet::new();
        let mut buf = [0u8; 512];
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(seen.len() as u32);
            }
            s.set_read_timeout(Some(left.min(Duration::from_millis(200))))?;
            if let Ok(n) = s.recv(&mut buf) {
                if let Some(q) = parse(id, &buf[..n]).filter(|q| *q < count) {
                    seen.insert(q);
                }
            }
        }
    };
    std::thread::scope(|sc| {
        let audio = sc.spawn(|| one(77, AUDIO_PORT));
        let video = one(78, VIDEO_PORT)?;
        Ok((audio.join().unwrap_or_else(|_| Err(io::Error::other("audio counter panicked")))?, video))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packet_roundtrip() {
        let id = new_id();
        assert_eq!(id.len(), 36);
        assert_eq!(parse(&id, &packet(&id, 7)), Some(7));
        assert_eq!(parse(&id, &packet(&new_id(), 7)), None);
        assert_eq!(parse(&id, &packet(&id, 7)[..39]), None);
        assert_eq!(parse(&id, b"LA\x01\x00rest"), None);
    }
}
