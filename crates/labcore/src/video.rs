//! Screen/camera broadcast: JPEG frames fragmented over UDP multicast.
//!
//! Packet: `'L' 'V' channel group | frame u32 | idx u16 | count u16 | data`.
//! A lost fragment drops that frame; the next full frame repairs the picture.
// shortcut: full JPEG frames (no inter-frame deltas); ~3-6 Mbit/s at 5 fps 1280px. Upgrade to a real codec if bandwidth matters.

use anyhow::{anyhow, Result};
use std::collections::{BTreeSet, HashMap};
use std::net::{Ipv4Addr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use image::{codecs::jpeg::JpegEncoder, imageops, DynamicImage, RgbaImage};

const HDR: usize = 12;
const CHUNK: usize = 1200;

pub struct VideoTx {
    sock: UdpSocket,
    channel: AtomicU8,
    frame: AtomicU32,
}

impl VideoTx {
    pub fn new(channel: u8, iface: Ipv4Addr) -> Result<Self> {
        Ok(VideoTx { sock: crate::net::mcast_socket(0, iface)?, channel: AtomicU8::new(channel), frame: AtomicU32::new(0) })
    }

    pub fn set_channel(&self, ch: u8) {
        self.channel.store(ch, Ordering::Relaxed);
    }

    pub fn send(&self, group: u8, jpeg: &[u8]) {
        let ch = self.channel.load(Ordering::Relaxed);
        let id = self.frame.fetch_add(1, Ordering::Relaxed);
        let chunks: Vec<&[u8]> = jpeg.chunks(CHUNK).collect();
        if chunks.len() > u16::MAX as usize {
            return;
        }
        let addr = (crate::net::mcast_addr(78, ch, group), crate::VIDEO_PORT);
        let mut pkt = Vec::with_capacity(HDR + CHUNK);
        for (i, c) in chunks.iter().enumerate() {
            pkt.clear();
            pkt.extend([b'L', b'V', ch, group]);
            pkt.extend(id.to_le_bytes());
            pkt.extend((i as u16).to_le_bytes());
            pkt.extend((chunks.len() as u16).to_le_bytes());
            pkt.extend(*c);
            self.sock.send_to(&pkt, addr).ok();
            if i % 48 == 47 {
                // pace bursts so switch/NIC buffers don't overflow
                std::thread::sleep(Duration::from_micros(500));
            }
        }
    }
}

struct Partial {
    id: u32,
    parts: Vec<Option<Vec<u8>>>,
    got: usize,
}

pub struct VideoRx {
    sock: Arc<UdpSocket>,
    channel: Arc<AtomicU8>,
    groups: Arc<Mutex<BTreeSet<u8>>>,
}

impl VideoRx {
    pub fn new(channel: u8, iface: Ipv4Addr, on_frame: impl Fn(u8, Vec<u8>) + Send + 'static) -> Result<Self> {
        let sock = Arc::new(crate::net::mcast_socket(crate::VIDEO_PORT, iface)?);
        let channel = Arc::new(AtomicU8::new(channel));
        let groups: Arc<Mutex<BTreeSet<u8>>> = Arc::default();
        let (s, c, g) = (sock.clone(), channel.clone(), groups.clone());
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 4096];
            let mut parts: HashMap<u8, Partial> = HashMap::new();
            loop {
                let Ok(n) = s.recv(&mut buf) else { continue };
                if n < HDR || buf[0] != b'L' || buf[1] != b'V' || buf[2] != c.load(Ordering::Relaxed) {
                    continue;
                }
                let group = buf[3];
                if !g.lock().unwrap().contains(&group) {
                    continue;
                }
                let id = u32::from_le_bytes(buf[4..8].try_into().unwrap());
                let idx = u16::from_le_bytes([buf[8], buf[9]]) as usize;
                let cnt = u16::from_le_bytes([buf[10], buf[11]]) as usize;
                if idx >= cnt {
                    continue;
                }
                let p = parts.entry(group).or_insert(Partial { id, parts: vec![], got: 0 });
                if p.id != id || p.parts.len() != cnt {
                    // newer frame (or wrap-around): drop the incomplete one
                    *p = Partial { id, parts: vec![None; cnt], got: 0 };
                }
                if p.parts[idx].is_none() {
                    p.parts[idx] = Some(buf[HDR..n].to_vec());
                    p.got += 1;
                }
                if p.got == cnt {
                    let jpeg: Vec<u8> = p.parts.drain(..).flatten().flatten().collect();
                    p.got = 0;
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

pub fn monitor_count() -> usize {
    xcap::Monitor::all().map(|m| m.len()).unwrap_or(0)
}

/// Grab `monitor` (0 = primary) as RGBA.
pub fn capture(monitor: usize) -> Result<RgbaImage> {
    let mons = xcap::Monitor::all()?;
    let m = if monitor == 0 {
        mons.iter().find(|m| m.is_primary().unwrap_or(false)).or(mons.first())
    } else {
        mons.get(monitor).or(mons.first())
    }
    .ok_or_else(|| anyhow!("no monitor"))?;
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
