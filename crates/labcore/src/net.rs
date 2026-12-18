//! Control-channel framing, teacher discovery beacon and multicast sockets.
//!
//! Frame layout: `u32 json_len | u32 bin_len | json | bin` (big endian lengths).
//! Every message is a JSON object with a `t` (type) field; bulk data (file
//! chunks, screenshots, recordings) rides in the binary part.

use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use socket2::{Domain, Protocol, Socket, Type};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const MAX_JSON: usize = 16 << 20;
pub const MAX_BIN: usize = 64 << 20;

pub type Bin = Arc<Vec<u8>>;

pub struct Frame {
    pub msg: Value,
    pub bin: Vec<u8>,
}

pub async fn read_frame<R: AsyncReadExt + Unpin>(r: &mut R) -> Result<Frame> {
    let jl = r.read_u32().await? as usize;
    let bl = r.read_u32().await? as usize;
    ensure!(jl <= MAX_JSON && bl <= MAX_BIN, "frame too large");
    // grow with the data actually received instead of trusting the header up front
    let (j, bin) = (read_exact_len(r, jl).await?, read_exact_len(r, bl).await?);
    Ok(Frame { msg: parse_msg(&j)?, bin })
}

async fn read_exact_len<R: AsyncReadExt + Unpin>(r: &mut R, len: usize) -> Result<Vec<u8>> {
    let mut v = Vec::new();
    (&mut *r).take(len as u64).read_to_end(&mut v).await?;
    ensure!(v.len() == len, "connection closed mid-frame");
    Ok(v)
}

fn parse_msg(j: &[u8]) -> Result<Value> {
    let msg: Value = serde_json::from_slice(j)?;
    ensure!(msg.get("t").and_then(Value::as_str).is_some(), "message without type");
    Ok(msg)
}

/// One whole frame in memory, with the same checks as [`read_frame`].
pub fn decode_frame(b: &[u8]) -> Result<Frame> {
    ensure!(b.len() >= 8, "short frame");
    let jl = u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize;
    let bl = u32::from_be_bytes([b[4], b[5], b[6], b[7]]) as usize;
    ensure!(jl <= MAX_JSON && bl <= MAX_BIN, "frame too large");
    ensure!(b.len() == 8 + jl + bl, "frame length mismatch");
    Ok(Frame { msg: parse_msg(&b[8..8 + jl])?, bin: b[8 + jl..].to_vec() })
}

/// The bytes [`write_frame`] puts on the wire.
pub fn encode_frame(msg: &Value, bin: &[u8]) -> Result<Vec<u8>> {
    let j = serde_json::to_vec(msg)?;
    let mut buf = Vec::with_capacity(8 + j.len() + bin.len());
    buf.extend((j.len() as u32).to_be_bytes());
    buf.extend((bin.len() as u32).to_be_bytes());
    buf.extend(&j);
    buf.extend(bin);
    Ok(buf)
}

pub async fn write_frame<W: AsyncWriteExt + Unpin>(w: &mut W, msg: &Value, bin: &[u8]) -> Result<()> {
    w.write_all(&encode_frame(msg, bin)?).await?;
    Ok(())
}

/// Non-loopback IPv4 interfaces with their broadcast address.
pub fn lan_ipv4s() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(a) => {
                let bc = a.broadcast.unwrap_or_else(|| {
                    Ipv4Addr::from(u32::from(a.ip) | !u32::from(a.netmask))
                });
                Some((a.ip, bc))
            }
            _ => None,
        })
        .collect()
}

/// Our address on the interface the OS would use to reach `dst` (no packet is sent).
pub fn ip_toward(dst: Ipv4Addr) -> Option<Ipv4Addr> {
    let a = UdpSocket::bind("0.0.0.0:0").and_then(|s| s.connect((dst, 9)).and_then(|_| s.local_addr())).ok()?;
    match a.ip() {
        std::net::IpAddr::V4(v) if !v.is_unspecified() => Some(v),
        _ => None,
    }
}

/// The IPv4 address of the interface holding the default route.
pub fn primary_ip() -> Ipv4Addr {
    ip_toward(Ipv4Addr::new(10, 255, 255, 255))
        .or_else(|| lan_ipv4s().first().map(|x| x.0))
        .unwrap_or(Ipv4Addr::LOCALHOST)
}

/// Multicast address for (kind, channel, group). kind 77 = audio, 78 = video.
pub fn mcast_addr(kind: u8, channel: u8, group: u8) -> Ipv4Addr {
    Ipv4Addr::new(239, kind, channel, group)
}

/// UDP socket bound to `port` that can join multicast groups; several
/// processes on one machine may bind it (needed to test teacher+student locally).
pub fn mcast_socket(port: u16, iface: Ipv4Addr) -> std::io::Result<UdpSocket> {
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    #[cfg(unix)]
    s.set_reuse_port(true)?;
    s.set_recv_buffer_size(4 << 20).ok();
    s.set_send_buffer_size(4 << 20).ok();
    s.bind(&SocketAddr::from(([0, 0, 0, 0], port)).into())?;
    s.set_multicast_loop_v4(true)?;
    s.set_multicast_ttl_v4(1)?;
    if !iface.is_loopback() && !iface.is_unspecified() {
        s.set_multicast_if_v4(&iface).ok();
    }
    Ok(s.into())
}

/// Send this socket's multicast out of the interface with address `ip`.
pub fn set_send_iface(s: &UdpSocket, ip: Ipv4Addr) {
    socket2::SockRef::from(s).set_multicast_if_v4(&ip).ok();
}

pub fn join_group(s: &UdpSocket, group: Ipv4Addr) {
    let mut ok = false;
    for (ip, _) in lan_ipv4s() {
        ok |= s.join_multicast_v4(&group, &ip).is_ok();
    }
    if !ok {
        s.join_multicast_v4(&group, &Ipv4Addr::UNSPECIFIED).ok();
    }
}

pub fn leave_group(s: &UdpSocket, group: Ipv4Addr) {
    for (ip, _) in lan_ipv4s() {
        s.leave_multicast_v4(&group, &ip).ok();
    }
    s.leave_multicast_v4(&group, &Ipv4Addr::UNSPECIFIED).ok();
}

/// Teacher side: broadcast `payload` (shared, may change) once a second on every interface.
pub fn spawn_beacon(payload: Arc<Mutex<Value>>, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        while !stop.load(Ordering::Relaxed) {
            let data = serde_json::to_vec(&*payload.lock().unwrap()).unwrap_or_default();
            let mut targets: Vec<(Ipv4Addr, Ipv4Addr)> = lan_ipv4s();
            targets.push((Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST));
            for (ip, bc) in targets {
                if let Ok(s) = UdpSocket::bind(SocketAddrV4::new(ip, 0)) {
                    s.set_broadcast(true).ok();
                    s.send_to(&data, (bc, crate::DISCOVERY_PORT)).ok();
                    if !ip.is_loopback() {
                        s.send_to(&data, (Ipv4Addr::BROADCAST, crate::DISCOVERY_PORT)).ok();
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    });
}

/// Teacher announcement broadcast to `DISCOVERY_PORT` once a second.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Beacon {
    pub lanlab: u8,
    pub ch: u8,
    pub room: String,
    pub teacher: String,
    pub course: String,
    pub port: u16,
    pub http: u16,
    pub kid: String,
    pub pairing: bool,
}

impl Beacon {
    pub fn parse(bytes: &[u8]) -> Option<Beacon> {
        serde_json::from_slice::<Beacon>(bytes).ok().filter(|b| b.lanlab == 2)
    }
}

/// Distinct (ip, kid) pairs kept by [`listen_beacons`]; a flood of spoofed beacons can't grow it further.
pub const MAX_SEEN: usize = 256;

/// Listen on DISCOVERY_PORT for `timeout`; every distinct (ip, kid) once, latest beacon wins.
pub fn listen_beacons(timeout: Duration) -> Vec<(Ipv4Addr, Beacon)> {
    let mut seen: Vec<(Ipv4Addr, Beacon)> = Vec::new();
    let Ok(s) = beacon_socket() else { return seen };
    let deadline = std::time::Instant::now() + timeout;
    let mut buf = [0u8; 2048];
    while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
        if s.set_read_timeout(Some(left.max(Duration::from_millis(10)))).is_err() {
            break;
        }
        let Ok((n, SocketAddr::V4(from))) = s.recv_from(&mut buf) else { continue };
        let Some(b) = Beacon::parse(&buf[..n]) else { continue };
        let ip = *from.ip();
        if let Some(slot) = seen.iter_mut().find(|(i, o)| *i == ip && o.kid == b.kid) {
            slot.1 = b;
        } else if seen.len() < MAX_SEEN {
            seen.push((ip, b));
        }
    }
    seen
}

/// A teacher on two networks shared with the student is heard from two addresses: keep its first entry only.
/// shortcut: a host copying the kid can win that slot, but SPAKE2 pairing then just fails (no key leaks);
/// try every address when pairing if that ever matters.
pub fn one_per_kid(seen: &mut Vec<(Ipv4Addr, Beacon)>) {
    let mut kids = std::collections::HashSet::new();
    seen.retain(|(_, b)| kids.insert(b.kid.clone()));
}

fn beacon_socket() -> std::io::Result<UdpSocket> {
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    #[cfg(unix)]
    s.set_reuse_port(true)?;
    s.set_broadcast(true)?;
    s.bind(&SocketAddr::from(([0, 0, 0, 0], crate::DISCOVERY_PORT)).into())?;
    Ok(s.into())
}

/// Lowest channel in 1..=250 not used by any beacon whose kid != own_kid; `preferred` wins if free.
/// If every channel is taken, falls back to `preferred` (when in range) or 1.
pub fn pick_free_channel(seen: &[Beacon], own_kid: &str, preferred: Option<u8>) -> u8 {
    let ok = |c: u8| (1..=250).contains(&c) && !seen.iter().any(|b| b.kid != own_kid && b.ch == c);
    let pref = preferred.filter(|c| (1..=250).contains(c));
    pref.filter(|&c| ok(c)).or_else(|| (1..=250).find(|&c| ok(c))).or(pref).unwrap_or(1)
}

/// Bytes of the truncated HMAC-SHA256 tag at the end of every audio/video multicast packet.
pub const MEDIA_TAG: usize = 8;

/// Class media key: authenticates audio/video multicast (docs/specs/stage1.md §5).
/// Clones share one key. Without a key nothing is sent and everything received is dropped.
#[derive(Clone, Default)]
pub struct MediaKey(Arc<std::sync::RwLock<Option<[u8; 32]>>>);

impl MediaKey {
    /// A fresh random key (teacher, once per app run).
    pub fn random() -> Self {
        let k = MediaKey::default();
        *k.0.write().unwrap() = Some(rand::random());
        k
    }

    /// 64 lowercase hex chars, "" without a key.
    pub fn hex(&self) -> String {
        self.0.read().unwrap().map(|k| crate::auth::hex(&k)).unwrap_or_default()
    }

    /// Take the key from a `media_key` message; false (key unchanged) unless exactly 64 hex chars.
    pub fn set_hex(&self, h: &str) -> bool {
        if h.len() != 64 || !h.bytes().all(|b| b.is_ascii_hexdigit()) {
            return false;
        }
        let mut k = [0u8; 32];
        for (i, b) in k.iter_mut().enumerate() {
            match u8::from_str_radix(&h[2 * i..2 * i + 2], 16) {
                Ok(v) => *b = v,
                Err(_) => return false,
            }
        }
        *self.0.write().unwrap() = Some(k);
        true
    }

    fn mac(&self, body: &[u8]) -> Option<hmac::Hmac<sha2::Sha256>> {
        use hmac::Mac;
        let k = (*self.0.read().unwrap())?;
        let mut m = <hmac::Hmac<sha2::Sha256> as Mac>::new_from_slice(&k).expect("hmac accepts any key");
        m.update(body);
        Some(m)
    }

    /// Append the tag over the whole packet; false (packet unchanged) without a key.
    pub fn seal(&self, pkt: &mut Vec<u8>) -> bool {
        use hmac::Mac;
        let Some(m) = self.mac(pkt) else { return false };
        pkt.extend_from_slice(&m.finalize().into_bytes()[..MEDIA_TAG]);
        true
    }

    /// The packet without its tag when the tag verifies (constant-time), else None.
    pub fn open<'a>(&self, pkt: &'a [u8]) -> Option<&'a [u8]> {
        use hmac::Mac;
        let body = pkt.get(..pkt.len().checked_sub(MEDIA_TAG)?)?;
        self.mac(body)?.verify_truncated_left(&pkt[body.len()..]).ok()?;
        Some(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Multicast leaves through the interface the teacher picked, not the default route's (loopback: any PC has it).
    #[test]
    fn set_send_iface_sets_multicast_if() {
        let s = mcast_socket(0, Ipv4Addr::UNSPECIFIED).unwrap();
        set_send_iface(&s, Ipv4Addr::LOCALHOST);
        assert_eq!(socket2::SockRef::from(&s).multicast_if_v4().unwrap(), Ipv4Addr::LOCALHOST);
    }

    /// Media goes out the card that reaches the teacher, not the default route's.
    #[test]
    fn ip_toward_picks_the_card_for_the_destination() {
        assert_eq!(ip_toward(Ipv4Addr::LOCALHOST), Some(Ipv4Addr::LOCALHOST));
        if let Some(&(ip, _)) = lan_ipv4s().first() {
            assert_eq!(ip_toward(ip), Some(ip), "own LAN address {ip}");
        }
    }

    #[test]
    fn media_key_seal_open() {
        let (k, other) = (MediaKey::random(), MediaKey::random());
        let mut p = b"LA\x01\x00payload".to_vec();
        assert!(!MediaKey::default().seal(&mut p.clone()), "no key: nothing to send");
        assert!(k.seal(&mut p));
        assert_eq!(k.open(&p), Some(&b"LA\x01\x00payload"[..]));
        assert_eq!(other.open(&p), None, "wrong key");
        assert_eq!(MediaKey::default().open(&p), None, "no key: drop");
        let mut bad = p.clone();
        bad[3] ^= 1;
        assert_eq!(k.open(&bad), None, "tampered header");
        assert_eq!(k.open(&p[..5]), None);
        assert_eq!(k.open(&[]), None);
        let s = MediaKey::default();
        assert!(!s.set_hex("zz") && !s.set_hex(&"g".repeat(64)) && !s.set_hex(&"é".repeat(32)));
        assert!(s.set_hex(&k.hex()));
        assert_eq!(s.open(&p).map(<[u8]>::len), Some(11));
    }
    #[tokio::test]
    async fn frame_roundtrip_and_limits() {
        let (mut a, mut b) = tokio::io::duplex(1 << 16);
        write_frame(&mut a, &serde_json::json!({"t":"x","n":1}), b"bin").await.unwrap();
        let f = read_frame(&mut b).await.unwrap();
        assert_eq!(f.msg["n"], 1);
        assert_eq!(f.bin, b"bin");
        a.write_all(&u32::MAX.to_be_bytes()).await.unwrap();
        a.write_all(&0u32.to_be_bytes()).await.unwrap();
        assert!(read_frame(&mut b).await.is_err());
        // a header promising more than arrives is an error, not a short frame
        let (mut a, mut b) = tokio::io::duplex(1 << 16);
        a.write_all(&[0, 0, 0, 2, 0, 0x10, 0, 0, b'{', b'}']).await.unwrap();
        drop(a);
        assert!(read_frame(&mut b).await.is_err());
    }

    #[test]
    fn beacons_and_channels() {
        let raw = br#"{"lanlab":2,"ch":7,"room":"Lab 3","teacher":"T","course":"C","port":1,"http":2,"kid":"ab","pairing":false}"#;
        let b = Beacon::parse(raw).unwrap();
        assert!(Beacon::parse(&raw.map(|c| if c == b'2' { b'1' } else { c })).is_none());
        let other = |ch, kid: &str| Beacon { ch, kid: kid.into(), ..b.clone() };
        let seen = [other(1, "x"), other(2, "mine"), other(3, "y")];
        assert_eq!(pick_free_channel(&seen, "mine", None), 2);
        assert_eq!(pick_free_channel(&seen, "mine", Some(3)), 2);
        assert_eq!(pick_free_channel(&seen, "mine", Some(9)), 9);
        assert_eq!(pick_free_channel(&seen, "other", None), 4);
    }
}
