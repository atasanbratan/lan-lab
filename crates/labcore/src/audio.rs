//! Real-time voice over UDP multicast.
//!
//! One primitive covers every voice feature: each machine has a set of groups
//! it *listens* to and a set it *talks* to. Broadcast = teacher talks on CLASS,
//! students listen to CLASS; intercom = both talk+listen on PRIVATE; group chat =
//! members talk+listen on their group; monitoring = teacher only listens; etc.
//!
//! Packets: `'L' 'A' channel group | sender u32 | seq u32 | pcm i16le... | tag[8]`,
//! 16 kHz mono, 20 ms per packet; tag = HMAC-SHA256(media key, everything before it)[..8].
// shortcut: raw PCM (256 kbit/s per talker) instead of Opus; fine on a 100 Mbit LAN, switch to Opus for Wi-Fi.

use anyhow::{anyhow, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::io::BufWriter;
use std::net::{Ipv4Addr, UdpSocket};
use std::sync::atomic::{AtomicU32, AtomicU8, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

pub const RATE: u32 = 16_000;
const FRAME: usize = 320;
const HDR: usize = 12;
const MAX_BUF: usize = RATE as usize / 2;
const PRIME: usize = 960;
/// Peers silent this long are dropped; at most MAX_PEERS senders are mixed (spoofed ids cannot grow the map).
const PEER_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_PEERS: usize = 64;
pub const LOOPBACK: &str = "Local audio (what you hear)";

/// Streaming linear resampler; `step` = input_rate / output_rate.
pub struct Lin {
    step: f64,
    t: f64,
    prev: f32,
}

impl Lin {
    pub fn new(step: f64) -> Self {
        Lin { step, t: 0.0, prev: 0.0 }
    }
    pub fn push(&mut self, inp: &[f32], out: &mut Vec<f32>) {
        let n = inp.len() as f64;
        while self.t < n {
            let i = self.t as usize;
            let f = (self.t - i as f64) as f32;
            let a = if i == 0 { self.prev } else { inp[i - 1] };
            out.push(a + (inp[i] - a) * f);
            self.t += self.step;
        }
        self.t -= n;
        if let Some(&l) = inp.last() {
            self.prev = l;
        }
    }
}

struct Peer {
    buf: VecDeque<f32>,
    /// Last accepted sequence number: replayed or duplicated packets are dropped.
    seq: u32,
    primed: bool,
    last: Instant,
}

#[derive(Default)]
struct Routes {
    listen: BTreeSet<u8>,
    talk: BTreeSet<u8>,
}

struct Inner {
    me: u32,
    key: crate::net::MediaKey,
    channel: AtomicU8,
    rx: UdpSocket,
    tx: UdpSocket,
    routes: Mutex<Routes>,
    peers: Mutex<HashMap<u32, Peer>>,
    mic_gain: AtomicU32,
    spk_gain: AtomicU32,
    level: AtomicU32,
    mic_ok: std::sync::atomic::AtomicBool,
    seq: AtomicU32,
    rec: Mutex<Option<hound::WavWriter<BufWriter<std::fs::File>>>>,
}

enum Ctl {
    Input(Option<String>),
    Output(Option<String>),
    /// reopen the devices as they are (a mic plugged in after start)
    Retry,
}

pub struct Audio {
    inner: Arc<Inner>,
    ctl: Mutex<mpsc::Sender<Ctl>>,
}

fn f(a: &AtomicU32) -> f32 {
    f32::from_bits(a.load(Ordering::Relaxed))
}

impl Inner {
    fn group_addr(&self, g: u8) -> Ipv4Addr {
        crate::net::mcast_addr(77, self.channel.load(Ordering::Relaxed), g)
    }

    fn mic_frame(&self, frame: &[f32]) {
        let gain = f(&self.mic_gain);
        let pcm: Vec<i16> = frame.iter().map(|s| ((s * gain).clamp(-1.0, 1.0) * 32767.0) as i16).collect();
        let peak = pcm.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0) as f32 / 32767.0;
        self.level.store(peak.to_bits(), Ordering::Relaxed);
        if let Some(w) = self.rec.lock().unwrap().as_mut() {
            for s in &pcm {
                w.write_sample(*s).ok();
            }
        }
        let talk: Vec<u8> = self.routes.lock().unwrap().talk.iter().copied().collect();
        if talk.is_empty() {
            return;
        }
        let ch = self.channel.load(Ordering::Relaxed);
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let mut pkt = Vec::with_capacity(HDR + pcm.len() * 2);
        pkt.extend([b'L', b'A', ch, 0]);
        pkt.extend(self.me.to_le_bytes());
        pkt.extend(seq.to_le_bytes());
        for s in &pcm {
            pkt.extend(s.to_le_bytes());
        }
        let body = pkt.len();
        for g in talk {
            pkt.truncate(body);
            pkt[3] = g;
            if !self.key.seal(&mut pkt) {
                return;
            }
            self.tx.send_to(&pkt, (self.group_addr(g), crate::AUDIO_PORT)).ok();
        }
    }

    fn receive_loop(self: Arc<Self>) {
        let mut buf = [0u8; 2048];
        loop {
            let Ok(n) = self.rx.recv(&mut buf) else { continue };
            // unauthenticated packets never reach any per-sender state
            let Some(pkt) = self.key.open(&buf[..n]) else { continue };
            if pkt.len() < HDR || pkt[0] != b'L' || pkt[1] != b'A' || pkt[2] != self.channel.load(Ordering::Relaxed) {
                continue;
            }
            let sender = u32::from_le_bytes(pkt[4..8].try_into().unwrap());
            let seq = u32::from_le_bytes(pkt[8..12].try_into().unwrap());
            if sender == self.me || !self.routes.lock().unwrap().listen.contains(&pkt[3]) {
                continue;
            }
            let mut peers = self.peers.lock().unwrap();
            if !peers.contains_key(&sender) && peers.len() >= MAX_PEERS {
                peers.retain(|_, p| p.last.elapsed() < PEER_TIMEOUT);
                if peers.len() >= MAX_PEERS {
                    continue;
                }
            }
            let p = peers.entry(sender).or_insert_with(|| Peer { buf: VecDeque::new(), seq: seq.wrapping_sub(1), primed: false, last: Instant::now() });
            // seq wraps: accept only packets ahead of the last one by less than half the range
            if seq.wrapping_sub(p.seq).wrapping_sub(1) >= 1 << 31 {
                continue;
            }
            p.seq = seq;
            p.last = Instant::now();
            p.buf.extend(pkt[HDR..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0));
            let over = p.buf.len().saturating_sub(MAX_BUF);
            p.buf.drain(..over);
        }
    }

    fn mix(&self, n: usize, out: &mut Vec<f32>) {
        let start = out.len();
        out.resize(start + n, 0.0);
        let mut peers = self.peers.lock().unwrap();
        peers.retain(|_, p| p.last.elapsed() < PEER_TIMEOUT);
        for p in peers.values_mut() {
            if !p.primed && p.buf.len() >= PRIME {
                p.primed = true;
            }
            if !p.primed {
                continue;
            }
            for o in out[start..].iter_mut() {
                match p.buf.pop_front() {
                    Some(s) => *o += s,
                    None => {
                        p.primed = false;
                        break;
                    }
                }
            }
        }
        let g = f(&self.spk_gain);
        for o in out[start..].iter_mut() {
            *o = (*o * g).clamp(-1.0, 1.0);
        }
    }
}

fn find_device(input: bool, name: Option<&str>) -> Option<(cpal::Device, cpal::SupportedStreamConfig)> {
    let host = cpal::default_host();
    if input && name == Some(LOOPBACK) {
        let d = host.default_output_device()?;
        let c = d.default_output_config().ok()?;
        return Some((d, c));
    }
    let named = name.and_then(|n| {
        let mut it = if input { host.input_devices().ok()? } else { host.output_devices().ok()? };
        it.find(|d| d.name().ok().as_deref() == Some(n))
    });
    let d = named.or_else(|| if input { host.default_input_device() } else { host.default_output_device() })?;
    let c = if input { d.default_input_config().ok()? } else { d.default_output_config().ok()? };
    Some((d, c))
}

fn build_in<T>(dev: &cpal::Device, cfg: &cpal::StreamConfig, inner: Arc<Inner>) -> Result<cpal::Stream>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let ch = cfg.channels as usize;
    let mut lin = Lin::new(cfg.sample_rate.0 as f64 / RATE as f64);
    let (mut mono, mut acc) = (Vec::new(), Vec::new());
    let s = dev.build_input_stream(
        cfg,
        move |data: &[T], _| {
            mono.clear();
            mono.extend(data.chunks(ch).map(|fr| fr.iter().map(|s| f32::from_sample_(*s)).sum::<f32>() / ch as f32));
            lin.push(&mono, &mut acc);
            while acc.len() >= FRAME {
                let frame: Vec<f32> = acc.drain(..FRAME).collect();
                inner.mic_frame(&frame);
            }
        },
        |e| crate::logln!("audio input: {e}"),
        None,
    )?;
    s.play()?;
    Ok(s)
}

fn build_out<T>(dev: &cpal::Device, cfg: &cpal::StreamConfig, inner: Arc<Inner>) -> Result<cpal::Stream>
where
    T: SizedSample + FromSample<f32>,
{
    let ch = cfg.channels as usize;
    let mut lin = Lin::new(RATE as f64 / cfg.sample_rate.0 as f64);
    let (mut tmp, mut pend) = (Vec::new(), Vec::new());
    let s = dev.build_output_stream(
        cfg,
        move |data: &mut [T], _| {
            let frames = data.len() / ch;
            while pend.len() < frames {
                tmp.clear();
                inner.mix(160, &mut tmp);
                lin.push(&tmp, &mut pend);
            }
            for (fr, v) in data.chunks_mut(ch).zip(pend.drain(..frames)) {
                fr.fill(T::from_sample_(v));
            }
        },
        |e| crate::logln!("audio output: {e}"),
        None,
    )?;
    s.play()?;
    Ok(s)
}

fn open(inner: &Arc<Inner>, input: bool, name: Option<&str>) -> Result<cpal::Stream> {
    let (d, c) = find_device(input, name).ok_or_else(|| anyhow!("no audio device"))?;
    let cfg = c.config();
    let i = inner.clone();
    use cpal::SampleFormat as F;
    match (input, c.sample_format()) {
        (true, F::F32) => build_in::<f32>(&d, &cfg, i),
        (true, F::I16) => build_in::<i16>(&d, &cfg, i),
        (true, F::U16) => build_in::<u16>(&d, &cfg, i),
        (true, F::I32) => build_in::<i32>(&d, &cfg, i),
        (false, F::F32) => build_out::<f32>(&d, &cfg, i),
        (false, F::I16) => build_out::<i16>(&d, &cfg, i),
        (false, F::U16) => build_out::<u16>(&d, &cfg, i),
        (false, F::I32) => build_out::<i32>(&d, &cfg, i),
        (_, f) => Err(anyhow!("unsupported sample format {f:?}")),
    }
}

impl Audio {
    pub fn set_iface(&self, ip: Ipv4Addr) {
        crate::net::set_send_iface(&self.inner.tx, ip);
    }

    /// `key` authenticates every packet sent and received (shared with the video engines).
    pub fn new(channel: u8, iface: Ipv4Addr, key: crate::net::MediaKey) -> Result<Self> {
        let rx = crate::net::mcast_socket(crate::AUDIO_PORT, iface)?;
        let tx = crate::net::mcast_socket(0, iface)?;
        let inner = Arc::new(Inner {
            me: rand::random(),
            key,
            channel: AtomicU8::new(channel),
            rx,
            tx,
            routes: Mutex::default(),
            peers: Mutex::default(),
            mic_gain: AtomicU32::new(1f32.to_bits()),
            spk_gain: AtomicU32::new(1f32.to_bits()),
            level: AtomicU32::new(0),
            seq: AtomicU32::new(0),
            rec: Mutex::new(None),
            mic_ok: Default::default(),
        });
        std::thread::spawn({
            let i = inner.clone();
            move || i.receive_loop()
        });
        let (ctl, crx) = mpsc::channel::<Ctl>();
        std::thread::spawn({
            let inner = inner.clone();
            // cpal streams are !Send, so they live on this thread and are rebuilt on device change
            move || {
                let (mut i_name, mut o_name) = (None::<String>, None::<String>);
                loop {
                    let _i = open(&inner, true, i_name.as_deref()).map_err(|e| crate::logln!("mic: {e}")).ok();
                    inner.mic_ok.store(_i.is_some(), Ordering::Relaxed);
                    let _o = open(&inner, false, o_name.as_deref()).map_err(|e| crate::logln!("speaker: {e}")).ok();
                    match crx.recv() {
                        Ok(Ctl::Input(n)) => i_name = n,
                        Ok(Ctl::Output(n)) => o_name = n,
                        Ok(Ctl::Retry) => {}
                        Err(_) => return,
                    }
                }
            }
        });
        Ok(Audio { inner, ctl: Mutex::new(ctl) })
    }

    /// Replace which groups this machine hears and speaks to.
    pub fn set_routes(&self, listen: &[u8], talk: &[u8]) {
        let mut r = self.inner.routes.lock().unwrap();
        let new: BTreeSet<u8> = listen.iter().copied().collect();
        for g in r.listen.difference(&new) {
            crate::net::leave_group(&self.inner.rx, self.inner.group_addr(*g));
        }
        for g in new.difference(&r.listen) {
            crate::net::join_group(&self.inner.rx, self.inner.group_addr(*g));
        }
        r.listen = new;
        r.talk = talk.iter().copied().collect();
        if r.listen.is_empty() {
            self.inner.peers.lock().unwrap().clear();
        }
    }

    pub fn routes(&self) -> (Vec<u8>, Vec<u8>) {
        let r = self.inner.routes.lock().unwrap();
        (r.listen.iter().copied().collect(), r.talk.iter().copied().collect())
    }

    pub fn set_channel(&self, ch: u8) {
        let (l, t) = self.routes();
        self.set_routes(&[], &[]);
        self.inner.channel.store(ch, Ordering::Relaxed);
        self.set_routes(&l, &t);
    }

    pub fn set_gain(&self, mic: f32, speaker: f32) {
        self.inner.mic_gain.store(mic.clamp(0.0, 4.0).to_bits(), Ordering::Relaxed);
        self.inner.spk_gain.store(speaker.clamp(0.0, 4.0).to_bits(), Ordering::Relaxed);
    }

    pub fn level(&self) -> f32 {
        f(&self.inner.level)
    }

    pub fn set_input(&self, name: Option<String>) {
        self.ctl.lock().unwrap().send(Ctl::Input(name)).ok();
    }

    pub fn set_output(&self, name: Option<String>) {
        self.ctl.lock().unwrap().send(Ctl::Output(name)).ok();
    }

    pub fn input_devices() -> Vec<String> {
        let mut v: Vec<String> = cpal::default_host()
            .input_devices()
            .map(|it| it.filter_map(|d| d.name().ok()).collect())
            .unwrap_or_default();
        if cfg!(windows) {
            v.push(LOOPBACK.into());
        }
        v
    }

    /// Start recording this machine's microphone (after gain) to a 16 kHz mono WAV.
    /// Fails when no microphone is open, so an answer is never silently an empty file.
    pub fn record_start(&self, path: &std::path::Path) -> Result<()> {
        if !self.inner.mic_ok.load(Ordering::Relaxed) {
            self.ctl.lock().unwrap().send(Ctl::Retry).ok();
            std::thread::sleep(std::time::Duration::from_millis(500));
            if !self.inner.mic_ok.load(Ordering::Relaxed) {
                return Err(anyhow!("no microphone"));
            }
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let spec = hound::WavSpec { channels: 1, sample_rate: RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let w = hound::WavWriter::create(path, spec)?;
        if let Some(old) = self.inner.rec.lock().unwrap().replace(w) {
            old.finalize().ok();
        }
        Ok(())
    }

    pub fn record_stop(&self) -> Result<()> {
        if let Some(w) = self.inner.rec.lock().unwrap().take() {
            w.finalize()?;
        }
        Ok(())
    }

    pub fn recording(&self) -> bool {
        self.inner.rec.lock().unwrap().is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::Lin;
    #[test]
    fn resampler_ratio_and_continuity() {
        let mut l = Lin::new(48_000.0 / 16_000.0);
        let mut out = Vec::new();
        for _ in 0..100 {
            l.push(&[0.5; 480], &mut out);
        }
        assert_eq!(out.len(), 16_000);
        assert!(out[10..].iter().all(|s| (s - 0.5).abs() < 1e-6));
        let mut up = Lin::new(16_000.0 / 48_000.0);
        let mut o2 = Vec::new();
        up.push(&[1.0; 160], &mut o2);
        assert_eq!(o2.len(), 480);
    }
}
