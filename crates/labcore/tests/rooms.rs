//! Spec §1.3 / §5.3: beacon v2 parsing and channel choice (`labcore::net`).
//! `listen_beacons` is not tested here: it binds the real DISCOVERY_PORT and would be flaky on CI.

use std::net::Ipv4Addr;

use labcore::net::{one_per_kid, pick_free_channel, Beacon};

const EXAMPLE: &str = r#"{"lanlab":2,"ch":7,"room":"Lab 3","teacher":"Ms. Carter","course":"English B1","port":47812,"http":47813,"kid":"0123456789abcdef","pairing":false}"#;
const OWN: &str = "aaaaaaaaaaaaaaaa";

fn beacon(ch: u8, kid: &str) -> Beacon {
    Beacon {
        lanlab: 2,
        ch,
        room: format!("Room {ch}"),
        teacher: "T".into(),
        course: String::new(),
        port: 47812,
        http: 47813,
        kid: kid.into(),
        pairing: false,
    }
}

#[test]
fn parse_accepts_spec_example() {
    let b = Beacon::parse(EXAMPLE.as_bytes()).expect("spec example beacon rejected");
    assert_eq!(
        b,
        Beacon {
            lanlab: 2,
            ch: 7,
            room: "Lab 3".into(),
            teacher: "Ms. Carter".into(),
            course: "English B1".into(),
            port: 47812,
            http: 47813,
            kid: "0123456789abcdef".into(),
            pairing: false,
        }
    );
    let pairing = EXAMPLE.replace(r#""pairing":false"#, r#""pairing":true"#);
    assert!(Beacon::parse(pairing.as_bytes()).unwrap().pairing);
}

#[test]
fn parse_round_trips_serialize() {
    let b = beacon(42, "0123456789abcdef");
    assert_eq!(Beacon::parse(&serde_json::to_vec(&b).unwrap()), Some(b));
}

#[test]
fn parse_rejects_other_versions() {
    for v in ["0", "1", "3", "255"] {
        let s = EXAMPLE.replace(r#""lanlab":2"#, &format!(r#""lanlab":{v}"#));
        assert_eq!(Beacon::parse(s.as_bytes()), None, "accepted lanlab={v}");
    }
    // stage-0 beacon shape (no lanlab field at all)
    assert_eq!(Beacon::parse(br#"{"ch":7,"port":47812,"teacher":"x"}"#), None);
}

#[test]
fn parse_rejects_garbage() {
    let garbage: [&[u8]; 8] = [b"", b"\x00\x01\x02", b"not json", b"[]", b"null", b"2", b"{", &[0xffu8; 64]];
    for g in garbage {
        assert_eq!(Beacon::parse(g), None, "accepted {g:?}");
    }
    assert_eq!(Beacon::parse(&EXAMPLE.as_bytes()[..EXAMPLE.len() - 1]), None, "accepted truncated beacon");
}

#[test]
fn parse_rejects_missing_fields() {
    for field in ["ch", "room", "teacher", "course", "port", "http", "kid", "pairing"] {
        let mut v: serde_json::Value = serde_json::from_str(EXAMPLE).unwrap();
        v.as_object_mut().unwrap().remove(field);
        assert_eq!(Beacon::parse(v.to_string().as_bytes()), None, "accepted beacon without {field}");
    }
}

#[test]
fn free_channel_is_1_when_nothing_seen() {
    assert_eq!(pick_free_channel(&[], OWN, None), 1);
}

#[test]
fn free_channel_skips_channels_of_other_rooms() {
    let seen = [beacon(1, "k1"), beacon(2, "k2"), beacon(4, "k4")];
    assert_eq!(pick_free_channel(&seen, OWN, None), 3);
    // same channel announced by two other rooms, order of beacons irrelevant
    let seen = [beacon(2, "k2"), beacon(1, "k1"), beacon(1, "k9")];
    assert_eq!(pick_free_channel(&seen, OWN, None), 3);
}

#[test]
fn free_channel_ignores_own_beacons() {
    assert_eq!(pick_free_channel(&[beacon(1, OWN)], OWN, None), 1);
    let seen = [beacon(1, "k1"), beacon(2, OWN)];
    assert_eq!(pick_free_channel(&seen, OWN, None), 2);
    // our own previous channel stays ours when preferred
    assert_eq!(pick_free_channel(&[beacon(9, OWN)], OWN, Some(9)), 9);
}

#[test]
fn free_channel_honours_free_preferred() {
    assert_eq!(pick_free_channel(&[], OWN, Some(37)), 37);
    assert_eq!(pick_free_channel(&[beacon(1, "k1")], OWN, Some(250)), 250);
    assert_eq!(pick_free_channel(&[beacon(5, "k5")], OWN, Some(1)), 1);
}

#[test]
fn free_channel_skips_taken_preferred() {
    let seen = [beacon(37, "k37"), beacon(1, "k1")];
    assert_eq!(pick_free_channel(&seen, OWN, Some(37)), 2);
}

#[test]
fn free_channel_ignores_out_of_range_preferred() {
    // "Lowest channel in 1..=250 ...": a preferred value outside that range is not a channel.
    assert_eq!(pick_free_channel(&[], OWN, Some(0)), 1);
    assert_eq!(pick_free_channel(&[beacon(1, "k1")], OWN, Some(251)), 2);
    assert_eq!(pick_free_channel(&[], OWN, Some(255)), 1);
}

#[test]
fn free_channel_stays_in_range_when_crowded() {
    let seen: Vec<Beacon> = (1..=249).map(|c| beacon(c, &format!("k{c}"))).collect();
    assert_eq!(pick_free_channel(&seen, OWN, None), 250);
    assert_eq!(pick_free_channel(&seen, OWN, Some(17)), 250);

    // everything taken (plus junk channels): whatever comes back must still be a valid channel
    let mut all: Vec<Beacon> = (0..=255).map(|c| beacon(c, &format!("k{c}"))).collect();
    all.reverse();
    for pref in [None, Some(1), Some(250), Some(0), Some(255)] {
        let c = pick_free_channel(&all, OWN, pref);
        assert!((1..=250).contains(&c), "got channel {c} with preferred {pref:?}");
    }
}

fn ip(last: u8) -> Ipv4Addr {
    Ipv4Addr::new(10, 255, 11, last)
}

#[test]
fn one_per_kid_keeps_first_address_of_a_teacher() {
    // teacher PC on two subnets the student also shares
    let mut seen = vec![(ip(5), beacon(7, "k1")), (Ipv4Addr::new(172, 16, 16, 5), beacon(7, "k1"))];
    one_per_kid(&mut seen);
    assert_eq!(seen, vec![(ip(5), beacon(7, "k1"))]);
}

#[test]
fn one_per_kid_keeps_distinct_teachers_in_order() {
    let original = vec![(ip(3), beacon(3, "k3")), (ip(1), beacon(1, "k1")), (ip(2), beacon(2, "k2"))];
    let mut seen = original.clone();
    one_per_kid(&mut seen);
    assert_eq!(seen, original);
}

#[test]
fn one_per_kid_leaves_empty_empty() {
    let mut seen = Vec::new();
    one_per_kid(&mut seen);
    assert!(seen.is_empty());
}

#[test]
fn one_per_kid_after_pairing_sort_keeps_pairing_entry() {
    // same ordering as studentd's rooms(): pairing beacons first, then one per kid
    let mut pairing = beacon(7, "k1");
    pairing.pairing = true;
    let mut seen = vec![(ip(5), beacon(7, "k1")), (ip(6), beacon(9, "k2")), (Ipv4Addr::new(172, 16, 16, 5), pairing.clone())];
    seen.sort_by_key(|(_, b)| !b.pairing);
    one_per_kid(&mut seen);
    assert_eq!(seen, vec![(Ipv4Addr::new(172, 16, 16, 5), pairing), (ip(6), beacon(9, "k2"))]);
}

#[test]
fn free_channel_ignores_out_of_range_beacon_channels() {
    // beacons on channel 0 / 251+ don't occupy any real channel
    let seen = [beacon(0, "k0"), beacon(251, "k251"), beacon(255, "k255")];
    assert_eq!(pick_free_channel(&seen, OWN, None), 1);
}
