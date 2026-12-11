//! Linux screen capture straight from the X server (Xorg session): RandR monitors + GetImage on the root window.
// shortcut: plain GetImage (one copy over the X socket, ~8 MB per 1080p frame); use MIT-SHM if capture CPU matters.

use anyhow::{anyhow, bail, Result};
use image::RgbaImage;
use std::cell::RefCell;
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{ConnectionExt as _, ImageFormat, ImageOrder};
use x11rb::rust_connection::RustConnection;

/// A monitor in root-window coordinates.
#[derive(Clone, Copy)]
struct Mon {
    x: i16,
    y: i16,
    w: u16,
    h: u16,
    primary: bool,
}

thread_local! {
    // one connection per capturing thread (thumbnails, broadcast); dropped after an error
    static CONN: RefCell<Option<(RustConnection, usize)>> = const { RefCell::new(None) };
}

fn with_conn<T>(f: impl FnOnce(&RustConnection, usize) -> Result<T>) -> Result<T> {
    CONN.with(|c| {
        let mut c = c.borrow_mut();
        if c.is_none() {
            *c = Some(x11rb::connect(None).map_err(|e| anyhow!("screen capture needs an Xorg session: {e}"))?);
        }
        let (conn, screen) = c.as_ref().unwrap();
        let r = f(conn, *screen);
        if r.is_err() {
            *c = None;
        }
        r
    })
}

fn monitors(conn: &RustConnection, screen: usize) -> Result<Vec<Mon>> {
    let s = &conn.setup().roots[screen];
    let mons: Vec<Mon> = conn
        .randr_get_monitors(s.root, true)
        .ok()
        .and_then(|c| c.reply().ok())
        .map(|r| r.monitors.iter().map(|m| Mon { x: m.x, y: m.y, w: m.width, h: m.height, primary: m.primary }).collect())
        .unwrap_or_default();
    if mons.is_empty() {
        // no RandR 1.5: the whole screen is one monitor
        return Ok(vec![Mon { x: 0, y: 0, w: s.width_in_pixels, h: s.height_in_pixels, primary: true }]);
    }
    Ok(mons)
}

pub fn monitor_count() -> usize {
    with_conn(|c, s| Ok(monitors(c, s)?.len())).unwrap_or(0)
}

/// Grab `monitor` (0 = primary) as RGBA.
pub fn capture(monitor: usize) -> Result<RgbaImage> {
    with_conn(|conn, screen| {
        let mons = monitors(conn, screen)?;
        let m = if monitor == 0 { mons.iter().find(|m| m.primary).or(mons.first()) } else { mons.get(monitor).or(mons.first()) }
            .copied()
            .ok_or_else(|| anyhow!("no monitor"))?;
        let setup = conn.setup();
        let root = setup.roots[screen].root;
        let img = conn.get_image(ImageFormat::Z_PIXMAP, root, m.x, m.y, m.w, m.h, !0)?.reply()?;
        let bpp = setup.pixmap_formats.iter().find(|f| f.depth == img.depth).map(|f| f.bits_per_pixel).unwrap_or(0);
        if bpp != 32 {
            bail!("unsupported X screen format: depth {} at {bpp} bits per pixel", img.depth);
        }
        let (w, h) = (m.w as u32, m.h as u32);
        if img.data.len() < (w * h * 4) as usize {
            bail!("short X image");
        }
        let lsb = setup.image_byte_order == ImageOrder::LSB_FIRST;
        let rgba = to_rgba(&img.data[..(w * h * 4) as usize], lsb);
        RgbaImage::from_raw(w, h, rgba).ok_or_else(|| anyhow!("bad image size"))
    })
}

/// 32-bit TrueColor pixels (B,G,R,X in memory when LSB first; X,R,G,B when MSB first) to opaque RGBA.
fn to_rgba(px: &[u8], lsb: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(px.len());
    for p in px.chunks_exact(4) {
        if lsb {
            out.extend([p[2], p[1], p[0], 255]);
        } else {
            out.extend([p[1], p[2], p[3], 255]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn bgrx_to_rgba() {
        assert_eq!(super::to_rgba(&[1, 2, 3, 0, 4, 5, 6, 9], true), [3, 2, 1, 255, 6, 5, 4, 255]);
        assert_eq!(super::to_rgba(&[0, 1, 2, 3], false), [1, 2, 3, 255]);
    }
}
