//! Hostile-sender tests for `labcore::video::Assembler`: fragment counts above 4096 (MAX_PARTS)
//! or idx >= cnt are ignored, and such packets cannot disturb a frame in progress.
//! Wire format: `'L' 'V' channel group | frame u32 LE | idx u16 LE | count u16 LE | data`.

use labcore::video::Assembler;

fn pkt(frame: u32, idx: u16, count: u16, data: &[u8]) -> Vec<u8> {
    let mut p = vec![b'L', b'V', 3, 0];
    p.extend(frame.to_le_bytes());
    p.extend(idx.to_le_bytes());
    p.extend(count.to_le_bytes());
    p.extend(data);
    p
}

#[test]
fn frame_with_more_than_4096_parts_never_completes() {
    for cnt in [4097u16, u16::MAX] {
        let mut a = Assembler::new();
        for i in 0..cnt {
            assert_eq!(a.push(&pkt(1, i, cnt, b"x")), None, "cnt={cnt} idx={i} completed a frame");
        }
    }
}

#[test]
fn frame_with_exactly_4096_parts_still_completes() {
    let mut a = Assembler::new();
    let mut out = None;
    for i in 0..4096u16 {
        assert!(out.is_none(), "completed early at idx {i}");
        out = a.push(&pkt(1, i, 4096, &[i as u8]));
    }
    let f = out.expect("4096-part frame rejected");
    assert_eq!(f.len(), 4096);
    assert_eq!(f[300], 300u16 as u8);
}

#[test]
fn idx_at_or_past_count_is_ignored() {
    let mut a = Assembler::new();
    assert_eq!(a.push(&pkt(1, 2, 2, b"x")), None);
    assert_eq!(a.push(&pkt(1, 0, 0, b"x")), None);
    assert_eq!(a.push(&pkt(1, u16::MAX, 1, b"x")), None);
    // a valid single-part frame afterwards is unaffected
    assert_eq!(a.push(&pkt(1, 0, 1, b"ok")), Some(b"ok".to_vec()));
}

#[test]
fn oversized_or_invalid_packets_do_not_reset_a_frame_in_progress() {
    let mut a = Assembler::new();
    assert_eq!(a.push(&pkt(10, 0, 3, b"aa")), None);
    // newer frame ids with a refused count / bad index must not replace frame 10
    assert_eq!(a.push(&pkt(11, 0, 5000, b"evil")), None);
    assert_eq!(a.push(&pkt(12, 7, 3, b"evil")), None);
    assert_eq!(a.push(&pkt(10, 1, 3, b"bb")), None);
    assert_eq!(a.push(&pkt(10, 2, 3, b"cc")), Some(b"aabbcc".to_vec()));
}
