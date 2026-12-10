//! Contract tests for `labcore::video::Assembler` (docs/specs/stage2.md §7).
//! Packets are built here from the sender's wire format:
//! `'L' 'V' channel group | frame u32 LE | idx u16 LE | count u16 LE | data`.

use labcore::video::Assembler;

const CH: u8 = 3;
const GROUP: u8 = 0;

fn pkt(frame: u32, idx: u16, count: u16, data: &[u8]) -> Vec<u8> {
    let mut p = vec![b'L', b'V', CH, GROUP];
    p.extend(frame.to_le_bytes());
    p.extend(idx.to_le_bytes());
    p.extend(count.to_le_bytes());
    p.extend(data);
    p
}

/// A fake JPEG split like the sender does (1200-byte chunks); distinct bytes per frame id.
fn frame(id: u32, len: usize) -> (Vec<u8>, Vec<Vec<u8>>) {
    let mut jpeg = vec![0xFF, 0xD8];
    jpeg.extend((0..len.saturating_sub(4)).map(|i| (i as u32).wrapping_mul(31).wrapping_add(id * 7) as u8));
    jpeg.extend([0xFF, 0xD9]);
    let chunks: Vec<&[u8]> = jpeg.chunks(1200).collect();
    let n = chunks.len() as u16;
    let pkts = chunks.iter().enumerate().map(|(i, c)| pkt(id, i as u16, n, c)).collect();
    (jpeg, pkts)
}

fn new() -> Assembler {
    Assembler::default()
}

/// Push all packets, return every completed frame.
fn push_all(a: &mut Assembler, pkts: &[Vec<u8>]) -> Vec<Vec<u8>> {
    pkts.iter().filter_map(|p| a.push(p)).collect()
}

#[test]
fn in_order_fragments_give_one_frame_equal_to_the_original() {
    let (jpeg, pkts) = frame(0, 5000);
    assert_eq!(pkts.len(), 5);
    let mut a = new();
    for p in &pkts[..4] {
        assert_eq!(a.push(p), None, "no frame before the last fragment");
    }
    assert_eq!(a.push(&pkts[4]), Some(jpeg));
}

#[test]
fn single_fragment_frame() {
    let (jpeg, pkts) = frame(7, 300);
    assert_eq!(pkts.len(), 1);
    let mut a = new();
    assert_eq!(a.push(&pkts[0]), Some(jpeg));
}

#[test]
fn consecutive_frames_each_complete() {
    let mut a = new();
    for id in 0..5 {
        let (jpeg, pkts) = frame(id, 2500 + id as usize * 100);
        assert_eq!(push_all(&mut a, &pkts), vec![jpeg], "frame {id}");
    }
}

#[test]
fn out_of_order_fragments() {
    let (jpeg, pkts) = frame(3, 6000);
    let mut a = new();
    let order = [4, 0, 3, 1, 2];
    for (k, &i) in order.iter().enumerate() {
        let r = a.push(&pkts[i]);
        if k + 1 < order.len() {
            assert_eq!(r, None);
        } else {
            assert_eq!(r, Some(jpeg.clone()));
        }
    }
}

#[test]
fn missing_fragment_gives_no_frame() {
    let (_, pkts) = frame(1, 4000);
    let mut a = new();
    for (i, p) in pkts.iter().enumerate() {
        if i != 2 {
            assert_eq!(a.push(p), None);
        }
    }
}

#[test]
fn missing_fragment_drops_only_that_frame() {
    let (_, p1) = frame(1, 4000);
    let (jpeg2, p2) = frame(2, 4000);
    let mut a = new();
    assert!(push_all(&mut a, &[p1[0].clone(), p1[1].clone(), p1[3].clone()]).is_empty());
    assert_eq!(push_all(&mut a, &p2), vec![jpeg2]);
}

#[test]
fn duplicate_fragments_are_not_counted_twice() {
    let (jpeg, pkts) = frame(4, 3000); // 3 fragments
    let mut a = new();
    assert_eq!(a.push(&pkts[0]), None);
    assert_eq!(a.push(&pkts[0]), None);
    assert_eq!(a.push(&pkts[1]), None, "0,0,1 is not a complete frame");
    assert_eq!(a.push(&pkts[1]), None);
    assert_eq!(a.push(&pkts[2]), Some(jpeg));
}

#[test]
fn duplicate_after_completion_does_not_emit_the_frame_again() {
    let (jpeg, pkts) = frame(4, 3000);
    let mut a = new();
    assert_eq!(push_all(&mut a, &pkts), vec![jpeg]);
    assert!(push_all(&mut a, &pkts[..2]).is_empty());
}

#[test]
fn late_fragment_of_older_frame_does_not_reset_newer_frame() {
    let (_, old) = frame(9, 3000);
    let (jpeg, new_pkts) = frame(10, 3000);
    let mut a = new();
    assert_eq!(a.push(&new_pkts[0]), None);
    assert_eq!(a.push(&new_pkts[1]), None);
    assert_eq!(a.push(&old[2]), None, "late fragment of frame 9");
    assert_eq!(a.push(&old[0]), None, "late fragment of frame 9");
    assert_eq!(a.push(&new_pkts[2]), Some(jpeg), "frame 10 must survive the late frame-9 fragments");
}

#[test]
fn newer_id_starts_a_new_frame() {
    let (_, p5) = frame(5, 3000);
    let (jpeg6, p6) = frame(6, 2000);
    let mut a = new();
    assert_eq!(a.push(&p5[0]), None);
    assert_eq!(a.push(&p5[1]), None);
    assert_eq!(push_all(&mut a, &p6), vec![jpeg6], "frame 6 completes on its own");
}

#[test]
fn newer_id_abandons_the_unfinished_frame_without_mixing_bytes() {
    // same fragment count, so stale fragments of frame 5 would fit frame 6's slots if not reset
    let (_, p5) = frame(5, 3000);
    let (jpeg6, p6) = frame(6, 3000);
    let mut a = new();
    assert_eq!(a.push(&p5[0]), None);
    assert_eq!(a.push(&p5[1]), None);
    assert_eq!(a.push(&p6[2]), None, "only 1 of 3 fragments of frame 6");
    assert_eq!(a.push(&p6[0]), None);
    assert_eq!(a.push(&p6[1]), Some(jpeg6));
}

#[test]
fn garbage_and_short_packets_are_ignored_without_panicking() {
    let mut a = new();
    let mut bad: Vec<Vec<u8>> = vec![
        vec![],
        vec![b'L'],
        vec![b'L', b'V'],
        vec![b'L', b'V', CH, GROUP, 0, 0, 0, 0, 0, 0, 1], // 11 bytes, header cut short
        b"hello world, not a video packet at all".to_vec(),
        {
            let mut p = pkt(1, 0, 1, b"x");
            p[0] = b'X'; // wrong magic
            p
        },
        pkt(1, 0, 0, b"count zero"),
        pkt(1, 5, 3, b"idx beyond count"),
        pkt(1, u16::MAX, u16::MAX, b""),
        pkt(u32::MAX, 3, 2, b"idx beyond count"),
    ];
    bad.push(vec![0xFF; 2000]);
    for p in &bad {
        assert_eq!(a.push(p), None, "garbage {:?} must not yield a frame", &p[..p.len().min(16)]);
    }
    // still works afterwards
    let (jpeg, pkts) = frame(20, 2500);
    assert_eq!(push_all(&mut a, &pkts), vec![jpeg]);
}

#[test]
fn garbage_mid_frame_does_not_break_assembly() {
    let (jpeg, pkts) = frame(30, 3000);
    let mut a = new();
    assert_eq!(a.push(&pkts[0]), None);
    assert_eq!(a.push(&[]), None);
    assert_eq!(a.push(&[b'L', b'V', CH]), None);
    assert_eq!(a.push(&pkt(30, 9, 3, b"bad idx")), None);
    assert_eq!(a.push(&pkts[1]), None);
    assert_eq!(a.push(&pkts[2]), Some(jpeg));
}
