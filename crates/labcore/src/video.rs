//! Screen/camera broadcast: JPEG frames fragmented over UDP multicast.
//!
//! Packet: `'L' 'V' channel group | frame u32 | idx u16 | count u16 | data | tag[8]`,
//! tag = HMAC-SHA256(media key, everything before it)[..8]; `Assembler` sees packets with the tag removed.
//! A lost fragment drops that frame; the next full frame repairs the picture.
// shortcut: full JPEG frames (no inter-frame deltas); ~3-6 Mbit/s at 5 fps 1280px. Upgrade to a real codec if bandwidth matters.

use anyhow::Result;
use crate::net::MediaKey;
use std::collections::{BTreeSet, HashMap};
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use image::{codecs::jpeg::JpegEncoder, imageops, DynamicImage, RgbaImage};

const HDR: usize = 12;
const CHUNK: usize = 1200;
/// Packets sent back-to-back before pacing, and the average time per packet (~50 Mbit/s).
const PACE_BURST: usize = 8;
const PACE_GAP: Duration = Duration::from_micros(190);
/// Most packets one frame may have (~4.9 MB of JPEG); larger counts are refused on receive.
const MAX_PARTS: usize = 4096;
/// Senders reassembled at once; more distinct sources reset the table.
const MAX_SOURCES: usize = 64;

pub struct VideoTx {
    sock: UdpSocket,
    key: MediaKey,
    channel: AtomicU8,
    frame: AtomicU32,
}

impl VideoTx {
    /// `key` authenticates every packet (shared with the audio engine).
    pub fn new(channel: u8, iface: Ipv4Addr, key: MediaKey) -> Result<Self> {
        Ok(VideoTx { sock: crate::net::mcast_socket(0, iface)?, key, channel: AtomicU8::new(channel), frame: AtomicU32::new(0) })
    }

    pub fn set_channel(&self, ch: u8) {
        self.channel.store(ch, Ordering::Relaxed);
    }

    pub fn set_iface(&self, ip: Ipv4Addr) {
        crate::net::set_send_iface(&self.sock, ip);
    }

    pub fn send(&self, group: u8, jpeg: &[u8]) {
        let ch = self.channel.load(Ordering::Relaxed);
        let id = self.frame.fetch_add(1, Ordering::Relaxed);
        let chunks: Vec<&[u8]> = jpeg.chunks(CHUNK).collect();
        if chunks.len() > MAX_PARTS {
            return;
        }
        let addr = (crate::net::mcast_addr(78, ch, group), crate::VIDEO_PORT);
        let mut pkt = Vec::with_capacity(HDR + CHUNK);
        let start = Instant::now();
        for (i, c) in chunks.iter().enumerate() {
            pkt.clear();
            pkt.extend([b'L', b'V', ch, group]);
            pkt.extend(id.to_le_bytes());
            pkt.extend((i as u16).to_le_bytes());
            pkt.extend((chunks.len() as u16).to_le_bytes());
            pkt.extend(*c);
            if !self.key.seal(&mut pkt) {
                return;
            }
            self.sock.send_to(&pkt, addr).ok();
            if i % PACE_BURST == PACE_BURST - 1 {
                // one lost packet loses the frame: keep to PACE_GAP per packet so switch/NIC buffers don't overflow
                // (48-packet bursts lost ~70% of packets on a Windows student with a Realtek card)
                if let Some(rest) = (PACE_GAP * (i as u32 + 1)).checked_sub(start.elapsed()) {
                    std::thread::sleep(rest);
                }
            }
        }
    }
}

struct Partial {
    id: u32,
    parts: Vec<Option<Vec<u8>>>,
    got: usize,
    /// Consecutive packets of older frames seen since the last accepted one.
    stale: u32,
}

impl Partial {
    fn new(id: u32, cnt: usize) -> Self {
        Partial { id, parts: vec![None; cnt], got: 0, stale: 0 }
    }
}

/// A sender whose frame ids went back (it restarted) takes over after this many older packets in a row.
const RESTART_AFTER: u32 = 64;

/// Reassembles broadcast frames from packets, one frame in progress per group (packet byte 3).
/// A newer frame id drops the incomplete frame; fragments of older frames (late or duplicate) are ignored.
#[derive(Default)]
pub struct Assembler {
    groups: HashMap<u8, Partial>,
}

impl Assembler {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed one packet; returns the complete JPEG when this packet finishes its frame.
    pub fn push(&mut self, pkt: &[u8]) -> Option<Vec<u8>> {
        if pkt.len() < HDR || pkt[0] != b'L' || pkt[1] != b'V' {
            return None;
        }
        let id = u32::from_le_bytes([pkt[4], pkt[5], pkt[6], pkt[7]]);
        let idx = u16::from_le_bytes([pkt[8], pkt[9]]) as usize;
        let cnt = u16::from_le_bytes([pkt[10], pkt[11]]) as usize;
        if cnt > MAX_PARTS || idx >= cnt {
            return None;
        }
        let p = self.groups.entry(pkt[3]).or_insert_with(|| Partial::new(id, cnt));
        if id != p.id {
            // ids wrap around: newer = ahead by less than half the range
            let newer = id.wrapping_sub(p.id) < 1 << 31;
            if !newer {
                p.stale += 1;
                if p.stale <= RESTART_AFTER {
                    return None;
                }
            }
            *p = Partial::new(id, cnt);
        }
        p.stale = 0;
        // a finished frame has no parts left, so its late duplicates stop here too
        if p.parts.len() != cnt {
            return None;
        }
        if p.parts[idx].is_none() {
            p.parts[idx] = Some(pkt[HDR..].to_vec());
            p.got += 1;
        }
        if p.got < cnt {
            return None;
        }
        Some(p.parts.drain(..).flatten().flatten().collect())
    }
}

pub struct VideoRx {
    sock: Arc<UdpSocket>,
    channel: Arc<AtomicU8>,
    groups: Arc<Mutex<BTreeSet<u8>>>,
}

impl VideoRx {
    pub fn new(channel: u8, iface: Ipv4Addr, key: MediaKey, on_frame: impl Fn(u8, Vec<u8>) + Send + 'static) -> Result<Self> {
        let sock = Arc::new(crate::net::mcast_socket(crate::VIDEO_PORT, iface)?);
        let channel = Arc::new(AtomicU8::new(channel));
        let groups: Arc<Mutex<BTreeSet<u8>>> = Arc::default();
        let (s, c, g) = (sock.clone(), channel.clone(), groups.clone());
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 4096];
            // one assembler per source address, so two senders never clobber each other's frame
            let mut asm: HashMap<IpAddr, Assembler> = HashMap::new();
            loop {
                let Ok((n, from)) = s.recv_from(&mut buf) else { continue };
                // unauthenticated packets never reach any assembler state
                let Some(pkt) = key.open(&buf[..n]) else { continue };
                if pkt.len() < HDR || pkt[2] != c.load(Ordering::Relaxed) {
                    continue;
                }
                let group = pkt[3];
                if !g.lock().unwrap().contains(&group) {
                    continue;
                }
                if !asm.contains_key(&from.ip()) && asm.len() >= MAX_SOURCES {
                    asm.clear();
                }
                if let Some(jpeg) = asm.entry(from.ip()).or_default().push(pkt) {
                    on_frame(group, jpeg);
                }
            }
        });
        Ok(VideoRx { sock, channel, groups })
    }

    pub fn set_groups(&self, want: &[u8]) {
        let mut g = self.groups.lock().unwrap();
        let ch = self.channel.load(Ordering::Relaxed);
        let new: BTreeSet<u8> = want.iter().copied().collect();
        for x in g.difference(&new) {
            crate::net::leave_group(&self.sock, crate::net::mcast_addr(78, ch, *x));
        }
        for x in new.difference(&g) {
            crate::net::join_group(&self.sock, crate::net::mcast_addr(78, ch, *x));
        }
        *g = new;
    }

    pub fn set_channel(&self, ch: u8) {
        let cur: Vec<u8> = self.groups.lock().unwrap().iter().copied().collect();
        self.set_groups(&[]);
        self.channel.store(ch, Ordering::Relaxed);
        self.set_groups(&cur);
    }
}

#[cfg(unix)]
mod x11cap;
#[cfg(unix)]
pub use x11cap::{capture, monitor_count};

#[cfg(windows)]
pub fn monitor_count() -> usize {
    xcap::Monitor::all().map(|m| m.len()).unwrap_or(0)
}

/// Grab `monitor` (0 = primary) as RGBA.
#[cfg(windows)]
pub fn capture(monitor: usize) -> Result<RgbaImage> {
    let mons = xcap::Monitor::all()?;
    let m = if monitor == 0 {
        mons.iter().find(|m| m.is_primary().unwrap_or(false)).or(mons.first())
    } else {
        mons.get(monitor).or(mons.first())
    }
    .ok_or_else(|| anyhow::anyhow!("no monitor"))?;
    Ok(m.capture_image()?)
}

pub fn encode_jpeg(img: RgbaImage, max_w: u32, quality: u8) -> Result<Vec<u8>> {
    let img = if img.width() > max_w && max_w > 0 {
        let h = (img.height() as u64 * max_w as u64 / img.width() as u64).max(1) as u32;
        imageops::thumbnail(&img, max_w, h)
    } else {
        img
    };
    let rgb = DynamicImage::ImageRgba8(img).to_rgb8();
    let mut out = Vec::with_capacity(200_000);
    JpegEncoder::new_with_quality(&mut out, quality.clamp(10, 95)).encode_image(&rgb)?;
    Ok(out)
}

pub fn screenshot_jpeg(monitor: usize, max_w: u32, quality: u8) -> Result<Vec<u8>> {
    encode_jpeg(capture(monitor)?, max_w, quality)
}

pub fn decode_size(jpeg: &[u8]) -> Option<(u32, u32)> {
    image::load_from_memory(jpeg).ok().map(|i| (i.width(), i.height()))
}

/// Captures the screen and multicasts it until dropped.
pub struct Caster {
    stop: Arc<AtomicBool>,
}

impl Caster {
    pub fn start(tx: Arc<VideoTx>, group: u8, fps: u32, max_w: u32, quality: u8, monitor: usize) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let s = stop.clone();
        std::thread::spawn(move || {
            let period = Duration::from_millis(1000 / fps.clamp(1, 30) as u64);
            while !s.load(Ordering::Relaxed) {
                let t = Instant::now();
                match screenshot_jpeg(monitor, max_w, quality) {
                    Ok(j) => tx.send(group, &j),
                    Err(e) => {
                        eprintln!("screen capture: {e}");
                        std::thread::sleep(Duration::from_secs(1));
                    }
                }
                if let Some(rest) = period.checked_sub(t.elapsed()) {
                    std::thread::sleep(rest);
                }
            }
        });
        Caster { stop }
    }
}

impl Drop for Caster {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pkt(id: u32, idx: u16, cnt: u16, data: &[u8]) -> Vec<u8> {
        let mut p = vec![b'L', b'V', 1, 0];
        p.extend(id.to_le_bytes());
        p.extend(idx.to_le_bytes());
        p.extend(cnt.to_le_bytes());
        p.extend(data);
        p
    }

    #[test]
    fn late_older_fragment_keeps_current_frame() {
        let mut a = Assembler::new();
        assert_eq!(a.push(&pkt(1, 0, 2, b"a")), None);
        assert_eq!(a.push(&pkt(2, 0, 2, b"x")), None);
        assert_eq!(a.push(&pkt(1, 1, 2, b"b")), None, "frame 1 was superseded");
        assert_eq!(a.push(&pkt(2, 1, 2, b"y")), Some(b"xy".to_vec()));
        assert_eq!(a.push(&pkt(2, 1, 2, b"y")), None, "duplicate of a finished frame");
    }

    #[test]
    fn restarted_sender_takes_over() {
        let mut a = Assembler::new();
        assert_eq!(a.push(&pkt(1000, 0, 1, b"z")), Some(b"z".to_vec()));
        for _ in 0..RESTART_AFTER {
            assert_eq!(a.push(&pkt(0, 0, 1, b"o")), None);
        }
        assert_eq!(a.push(&pkt(0, 0, 1, b"o")), Some(b"o".to_vec()));
        assert_eq!(a.push(&pkt(0, 0, 1, b"o")), None);
        assert_eq!(a.push(&pkt(u32::MAX, 0, 1, b"w")), None, "u32::MAX is older than 0 (wrap-around)");
    }
}
