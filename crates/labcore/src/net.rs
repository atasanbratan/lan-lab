//! Control-channel framing, teacher discovery beacon and multicast sockets.
//!
//! Frame layout: `u32 json_len | u32 bin_len | json | bin` (big endian lengths).
//! Every message is a JSON object with a `t` (type) field; bulk data (file
//! chunks, screenshots, recordings) rides in the binary part.

use anyhow::{ensure, Result};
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
    let mut j = vec![0; jl];
    r.read_exact(&mut j).await?;
    let mut bin = vec![0; bl];
    r.read_exact(&mut bin).await?;
    let msg: Value = serde_json::from_slice(&j)?;
    ensure!(msg.get("t").and_then(Value::as_str).is_some(), "message without type");
    Ok(Frame { msg, bin })
}

pub async fn write_frame<W: AsyncWriteExt + Unpin>(w: &mut W, msg: &Value, bin: &[u8]) -> Result<()> {
    let j = serde_json::to_vec(msg)?;
    let mut buf = Vec::with_capacity(8 + j.len() + bin.len());
    buf.extend((j.len() as u32).to_be_bytes());
    buf.extend((bin.len() as u32).to_be_bytes());
    buf.extend(&j);
    buf.extend(bin);
    w.write_all(&buf).await?;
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

/// The IPv4 address of the interface holding the default route.
pub fn primary_ip() -> Ipv4Addr {
    let via_route = UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("10.255.255.255:9").map(|_| s))
        .and_then(|s| s.local_addr())
        .ok()
        .and_then(|a| match a.ip() {
            std::net::IpAddr::V4(v) if !v.is_unspecified() => Some(v),
            _ => None,
        });
    via_route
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

/// Student side: wait up to `timeout` for a beacon on `channel`.
pub fn discover(channel: u64, timeout: Duration) -> Option<(Ipv4Addr, Value)> {
    let s = {
        let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)).ok()?;
        s.set_reuse_address(true).ok()?;
        #[cfg(unix)]
        s.set_reuse_port(true).ok()?;
        s.set_broadcast(true).ok()?;
        s.bind(&SocketAddr::from(([0, 0, 0, 0], crate::DISCOVERY_PORT)).into()).ok()?;
        UdpSocket::from(s)
    };
    let deadline = std::time::Instant::now() + timeout;
    let mut buf = [0u8; 2048];
    loop {
        let left = deadline.checked_duration_since(std::time::Instant::now())?;
        s.set_read_timeout(Some(left.max(Duration::from_millis(10)))).ok()?;
        let Ok((n, from)) = s.recv_from(&mut buf) else { continue };
        let Ok(v) = serde_json::from_slice::<Value>(&buf[..n]) else { continue };
        if v["lanlab"] == 1 && v["ch"].as_u64() == Some(channel) {
            if let std::net::IpAddr::V4(ip) = from.ip() {
                return Some((ip, v));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
    }
}
