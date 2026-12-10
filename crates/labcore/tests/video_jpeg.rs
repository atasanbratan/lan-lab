//! `video::encode_jpeg` / `decode_size`: frame encoding used for screen broadcast and thumbnails
//! (no capture: images are generated in memory). Fragment reassembly lives inside `VideoRx`'s
//! socket thread and is not reachable without multicast, so it is not covered here.

use labcore::image::{Rgba, RgbaImage};
use labcore::video::{decode_size, encode_jpeg};

fn img(w: u32, h: u32) -> RgbaImage {
    RgbaImage::from_fn(w, h, |x, y| Rgba([(x % 256) as u8, (y % 256) as u8, 128, 255]))
}

#[test]
fn small_frames_keep_their_size() {
    for (w, h) in [(1, 1), (640, 480), (1280, 800)] {
        let j = encode_jpeg(img(w, h), 1920, 70).unwrap();
        assert_eq!(&j[..2], &[0xFF, 0xD8], "JPEG SOI marker");
        assert_eq!(decode_size(&j), Some((w, h)));
    }
}

#[test]
fn max_w_zero_means_no_limit() {
    let j = encode_jpeg(img(800, 600), 0, 70).unwrap();
    assert_eq!(decode_size(&j), Some((800, 600)));
}

#[test]
fn wide_frames_are_scaled_to_max_w_keeping_aspect() {
    for ((w, h), max_w) in [((1920, 1080), 1280), ((2560, 1600), 960), ((3840, 2160), 320)] {
        let j = encode_jpeg(img(w, h), max_w, 70).unwrap();
        let (gw, gh) = decode_size(&j).unwrap();
        assert_eq!(gw, max_w);
        let want = h as f64 * max_w as f64 / w as f64;
        assert!((gh as f64 - want).abs() <= 1.0, "{w}x{h} -> {gw}x{gh}, want h≈{want}");
    }
}

#[test]
fn extreme_aspect_never_produces_zero_height() {
    let j = encode_jpeg(img(4000, 1), 100, 70).unwrap();
    let (w, h) = decode_size(&j).unwrap();
    assert_eq!(w, 100);
    assert!(h >= 1);
}

#[test]
fn quality_out_of_range_is_clamped_not_an_error() {
    let lo = encode_jpeg(img(320, 240), 0, 0).unwrap();
    let hi = encode_jpeg(img(320, 240), 0, 255).unwrap();
    assert_eq!(decode_size(&lo), Some((320, 240)));
    assert_eq!(decode_size(&hi), Some((320, 240)));
    assert!(hi.len() > lo.len(), "higher quality gives a larger file");
}

#[test]
fn decode_size_rejects_garbage() {
    assert_eq!(decode_size(&[]), None);
    assert_eq!(decode_size(b"not a jpeg"), None);
    let j = encode_jpeg(img(64, 64), 0, 70).unwrap();
    assert_eq!(decode_size(&j[..20]), None, "truncated header");
}
