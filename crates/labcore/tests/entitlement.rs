//! Spec stage3 §2, §6: entitlement table for every rule and boundary (`labcore::license::entitlement`).

use labcore::license::{entitlement, Entitlement, License, Mode, TrialState};

const ME: &str = "ABCD-1234-EF56-7890";
const OTHER: &str = "FFFF-0000-FFFF-0000";

fn lic(machine: &str, students: u32, expires: Option<&str>) -> License {
    License {
        v: 1,
        id: "L-1".into(),
        customer: "Example School".into(),
        machine: machine.into(),
        students,
        expires: expires.map(Into::into),
        issued: "2026-01-01".into(),
    }
}

fn trial(first_run: &str, last_seen: &str) -> TrialState {
    TrialState { first_run: first_run.into(), last_seen: last_seen.into() }
}

fn mode_name(m: &Mode) -> &'static str {
    match m {
        Mode::Licensed => "Licensed",
        Mode::Trial => "Trial",
        Mode::TrialEnded => "TrialEnded",
        Mode::Expired => "Expired",
        Mode::WrongMachine => "WrongMachine",
        Mode::ClockRollback => "ClockRollback",
    }
}

fn check(e: &Entitlement, mode: &str, max: u32, ctx: &str) {
    assert_eq!(mode_name(&e.mode), mode, "{ctx}");
    assert_eq!(e.max_students, max, "{ctx}: max_students");
}

/// No license, `today` with last_seen = today (no rollback).
fn no_lic(first_run: &str, today: &str) -> Entitlement {
    entitlement(None, ME, today, &trial(first_run, today))
}

// ---------------- trial ----------------

#[test]
fn trial_day_0_and_29_are_trial_unlimited() {
    let d0 = no_lic("2026-03-01", "2026-03-01");
    check(&d0, "Trial", u32::MAX, "day 0");
    let d29 = no_lic("2026-03-01", "2026-03-30");
    check(&d29, "Trial", u32::MAX, "day 29");
    let (a, b) = (d0.days_left.expect("day 0 days_left"), d29.days_left.expect("day 29 days_left"));
    assert!(b >= 1, "day 29 must still have days left: {b}");
    assert_eq!(a - b, 29, "days_left must count down one per day: day0={a} day29={b}");
}

#[test]
fn trial_day_30_ended() {
    check(&no_lic("2026-03-01", "2026-03-31"), "TrialEnded", 5, "day 30");
    check(&no_lic("2026-03-01", "2027-03-01"), "TrialEnded", 5, "day 365");
}

#[test]
fn trial_boundary_uses_real_calendar_dates() {
    // February 2026 has 28 days: day 29 = Mar 2, day 30 = Mar 3
    check(&no_lic("2026-02-01", "2026-03-02"), "Trial", u32::MAX, "Feb: day 29");
    check(&no_lic("2026-02-01", "2026-03-03"), "TrialEnded", 5, "Feb: day 30");
    // across a year boundary: day 29 = Jan 13, day 30 = Jan 14
    check(&no_lic("2025-12-15", "2026-01-13"), "Trial", u32::MAX, "year: day 29");
    check(&no_lic("2025-12-15", "2026-01-14"), "TrialEnded", 5, "year: day 30");
    // leap year 2028: Feb has 29 days, day 29 = Mar 1, day 30 = Mar 2
    check(&no_lic("2028-02-01", "2028-03-01"), "Trial", u32::MAX, "leap: day 29");
    check(&no_lic("2028-02-01", "2028-03-02"), "TrialEnded", 5, "leap: day 30");
}

// ---------------- licensed ----------------

#[test]
fn valid_license_is_licensed_with_its_student_count() {
    let l = lic(ME, 25, Some("2027-06-30"));
    let e = entitlement(Some(&l), ME, "2026-12-11", &trial("2026-01-01", "2026-12-11"));
    check(&e, "Licensed", 25, "valid");
    assert_eq!(e.customer.as_deref(), Some("Example School"));
}

#[test]
fn license_overrides_ended_trial() {
    let l = lic(ME, 40, Some("2027-06-30"));
    let e = entitlement(Some(&l), ME, "2026-12-11", &trial("2025-01-01", "2026-12-11"));
    check(&e, "Licensed", 40, "licensed after trial end");
}

#[test]
fn expiry_day_is_inclusive() {
    let l = lic(ME, 25, Some("2026-12-11"));
    let e = entitlement(Some(&l), ME, "2026-12-11", &trial("2026-01-01", "2026-12-11"));
    check(&e, "Licensed", 25, "today == expires");
}

#[test]
fn expired_the_day_after() {
    let l = lic(ME, 25, Some("2026-12-10"));
    let e = entitlement(Some(&l), ME, "2026-12-11", &trial("2026-12-01", "2026-12-11"));
    check(&e, "Expired", 5, "today == expires + 1 (even with a fresh trial)");
    // across month/year boundary
    let l = lic(ME, 25, Some("2026-12-31"));
    let e = entitlement(Some(&l), ME, "2027-01-01", &trial("2026-01-01", "2027-01-01"));
    check(&e, "Expired", 5, "Dec 31 -> Jan 1");
}

#[test]
fn license_for_another_machine() {
    let l = lic(OTHER, 25, Some("2027-06-30"));
    let e = entitlement(Some(&l), ME, "2026-12-11", &trial("2026-12-01", "2026-12-11"));
    check(&e, "WrongMachine", 5, "other machine (even with a fresh trial)");
    let l = lic(OTHER, 25, None);
    check(&entitlement(Some(&l), ME, "2026-12-11", &trial("2026-12-01", "2026-12-11")), "WrongMachine", 5, "other, no expiry");
}

#[test]
fn no_expiry_never_expires() {
    let l = lic(ME, 30, None);
    for today in ["2026-12-11", "2050-01-01", "2099-12-31"] {
        let e = entitlement(Some(&l), ME, today, &trial("2026-01-01", today));
        check(&e, "Licensed", 30, today);
    }
}

// ---------------- clock rollback ----------------

#[test]
fn rollback_by_one_day_tolerated() {
    let e = entitlement(None, ME, "2026-03-09", &trial("2026-03-01", "2026-03-10"));
    check(&e, "Trial", u32::MAX, "today = last_seen - 1 (trial)");
    let l = lic(ME, 25, Some("2027-06-30"));
    let e = entitlement(Some(&l), ME, "2026-03-09", &trial("2026-03-01", "2026-03-10"));
    check(&e, "Licensed", 25, "today = last_seen - 1 (licensed)");
}

#[test]
fn rollback_by_two_days_detected_regardless_of_license() {
    let e = entitlement(None, ME, "2026-03-08", &trial("2026-03-01", "2026-03-10"));
    check(&e, "ClockRollback", 5, "today = last_seen - 2 (trial)");
    let l = lic(ME, 25, Some("2027-06-30"));
    let e = entitlement(Some(&l), ME, "2026-03-08", &trial("2026-03-01", "2026-03-10"));
    check(&e, "ClockRollback", 5, "today = last_seen - 2 (valid license)");
    let l = lic(ME, 25, None);
    let e = entitlement(Some(&l), ME, "2025-01-01", &trial("2026-01-01", "2026-12-11"));
    check(&e, "ClockRollback", 5, "far rollback (perpetual license)");
    // month boundary: last_seen Mar 1, today Feb 27 (2 days back in 2026)
    let e = entitlement(None, ME, "2026-02-27", &trial("2026-02-20", "2026-03-01"));
    check(&e, "ClockRollback", 5, "Mar 1 -> Feb 27");
    let e = entitlement(None, ME, "2026-02-28", &trial("2026-02-20", "2026-03-01"));
    check(&e, "Trial", u32::MAX, "Mar 1 -> Feb 28 (1 day)");
}
