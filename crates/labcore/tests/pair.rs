//! Spec §1.4 / §5.2: PIN pairing (`labcore::pair`) — both sides run over an in-memory stream.

use labcore::net;
use labcore::pair::{pair_student, pair_teacher, PairResult};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::duplex;

fn info() -> Value {
    json!({"host": "LAB3-PC07", "user": "pupil", "os": "Windows 11", "macs": ["00:11:22:33:44:55"],
           "mid": "a1b2c3d4", "ver": "0.1.0"})
}

fn offer() -> PairResult {
    PairResult { key: labcore::auth::new_classroom_key(), room: "Lab 3".into(), teacher: "Ms. Carter".into() }
}

/// Run both sides concurrently. The teacher reads the first frame with `net::read_frame`
/// (as the teacher's control port does), checks it is `pair_hello`, then calls `pair_teacher`.
async fn run(student_pin: &str, teacher_pin: &str, offer: &PairResult) -> (anyhow::Result<PairResult>, anyhow::Result<Value>) {
    let (s, mut t) = duplex(1 << 16);
    let student = pair_student(s, student_pin, info());
    let teacher = async move {
        let hello = net::read_frame(&mut t).await?;
        assert_eq!(hello.msg["t"], "pair_hello");
        assert!(hello.msg["spake"].is_string());
        assert_eq!(hello.msg["info"], info(), "pair_hello must carry the student's info");
        pair_teacher(t, hello.msg, teacher_pin, offer).await
    };
    tokio::time::timeout(Duration::from_secs(20), async { tokio::join!(student, teacher) })
        .await
        .expect("pairing did not finish")
}

#[tokio::test]
async fn right_pin_pairs() {
    let offer = offer();
    let (s, t) = run("482913", "482913", &offer).await;
    let got = s.expect("student side failed with the right PIN");
    assert_eq!(got.key, offer.key);
    assert_eq!(got.room, offer.room);
    assert_eq!(got.teacher, offer.teacher);
    assert_eq!(t.expect("teacher side failed with the right PIN"), info());
}

#[tokio::test]
async fn pin_with_leading_zeros_pairs() {
    for pin in ["000000", "007531", "010203"] {
        let offer = offer();
        let (s, t) = run(pin, pin, &offer).await;
        assert_eq!(s.unwrap_or_else(|e| panic!("pin {pin}: {e:#}")).key, offer.key);
        assert_eq!(t.unwrap_or_else(|e| panic!("pin {pin}: {e:#}")), info());
    }
}

#[tokio::test]
async fn wrong_pin_fails_on_both_sides() {
    for (sp, tp) in [("123456", "123457"), ("000000", "999999"), ("012345", "12345"), ("482913", "482913 ")] {
        let (s, t) = run(sp, tp, &offer()).await;
        assert!(s.is_err(), "student accepted wrong PIN {sp:?} vs {tp:?}");
        assert!(t.is_err(), "teacher accepted wrong PIN {sp:?} vs {tp:?}");
    }
}

#[tokio::test]
async fn teacher_rejects_malformed_spake_message() {
    // The fake student keeps its end open: the teacher must fail on the bad message itself, not on EOF.
    for spake in [json!("zz"), json!("00"), json!(""), json!(42), Value::Null] {
        let (_keep, t) = duplex(1 << 16);
        let hello = json!({"t": "pair_hello", "spake": spake, "info": info()});
        let res = tokio::time::timeout(Duration::from_secs(5), pair_teacher(t, hello, "123456", &offer()))
            .await
            .unwrap_or_else(|_| panic!("teacher hung on spake {spake}"));
        assert!(res.is_err(), "teacher accepted spake {spake}");
    }
}

#[tokio::test]
async fn student_fails_when_teacher_hangs_up() {
    let (s, t) = duplex(1 << 16);
    drop(t);
    let res = tokio::time::timeout(Duration::from_secs(20), pair_student(s, "123456", info()))
        .await
        .expect("student hung after teacher closed the stream");
    assert!(res.is_err());
}
