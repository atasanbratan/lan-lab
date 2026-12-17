//! `sys::Filter`: web (host) and program black/white lists, as the teacher sends them.

use labcore::sys::Filter;
use serde_json::json;

fn f(mode: &str, list: &[&str]) -> Filter {
    Filter::from_json(&json!({ "mode": mode, "list": list }))
}

#[test]
fn from_json_normalises_the_list() {
    let x = Filter::from_json(&json!({"mode": "black", "list": ["  YouTube.COM ", "", "   ", 5, null, "Game.EXE"]}));
    assert_eq!(x.mode, "black");
    assert_eq!(x.list, vec!["youtube.com".to_string(), "game.exe".to_string()]);
    let d = Filter::from_json(&json!({}));
    assert_eq!(d.mode, "allow");
    assert!(d.list.is_empty());
}

#[test]
fn allow_and_forbid_modes_ignore_the_list() {
    let a = f("allow", &["youtube.com"]);
    assert!(a.allows_host("youtube.com") && a.allows_host("example.org"));
    assert!(a.allows_process("game.exe"));
    let x = f("forbid", &["wikipedia.org"]);
    assert!(!x.allows_host("wikipedia.org") && !x.allows_host("example.org"));
    assert!(!x.allows_process("notepad.exe"));
    // an unknown mode must not block anything (it would lock students out by accident)
    assert!(Filter::from_json(&json!({"mode": "???", "list": ["a.com"]})).allows_host("a.com"));
}

#[test]
fn black_list_blocks_host_and_subdomains_only() {
    let b = f("black", &["youtube.com"]);
    for h in ["youtube.com", "www.youtube.com", "m.youtube.com", "a.b.youtube.com", "YouTube.COM"] {
        assert!(!b.allows_host(h), "{h} should be blocked");
    }
    for h in ["notyoutube.com", "youtube.co", "youtube.com.evil.org", "example.org", "tube.com"] {
        assert!(b.allows_host(h), "{h} should be allowed");
    }
}

#[test]
fn white_list_allows_host_and_subdomains_only() {
    let w = f("white", &["wikipedia.org", "school.edu"]);
    for h in ["wikipedia.org", "en.wikipedia.org", "SCHOOL.EDU", "mail.school.edu"] {
        assert!(w.allows_host(h), "{h} should be allowed");
    }
    for h in ["google.com", "notwikipedia.org", "wikipedia.org.evil.com", "edu", "org"] {
        assert!(!w.allows_host(h), "{h} should be blocked");
    }
    assert!(!f("white", &[]).allows_host("anything.com"), "empty white list allows nothing");
}

#[test]
fn url_style_entries_match_by_their_host() {
    let w = f("white", &["https://www.wikipedia.org/wiki/Main_Page", "http://dict.example.com/"]);
    assert!(w.allows_host("wikipedia.org"));
    assert!(w.allows_host("www.wikipedia.org"));
    assert!(w.allows_host("en.wikipedia.org"));
    assert!(w.allows_host("dict.example.com"));
    assert!(!w.allows_host("example.com"), "a sub-domain entry must not allow its parent");
    assert!(!w.allows_host("google.com"));
}

// BUG: crates/labcore/src/sys.rs:374 allows_host compares the raw host, so the fully-qualified
// form with a trailing dot ("youtube.com.", which browsers and DNS accept as the same site)
// slips past a black list. Expected: a trailing dot is ignored when matching.
#[test]
fn black_list_cannot_be_bypassed_with_trailing_dot() {
    let b = f("black", &["youtube.com"]);
    assert!(!b.allows_host("youtube.com."));
    assert!(!b.allows_host("www.youtube.com."));
}

#[test]
fn process_lists_ignore_case_and_exe_suffix() {
    let b = f("black", &["Notepad.exe", "game"]);
    for n in ["notepad.exe", "NOTEPAD.EXE", "notepad", "game.exe", "Game", "game"] {
        assert!(!b.allows_process(n), "{n} should be blocked");
    }
    for n in ["calc.exe", "notepad++.exe", "gamebar.exe", "mygame.exe"] {
        assert!(b.allows_process(n), "{n} should be allowed");
    }
    let w = f("white", &["winword.exe", "firefox"]);
    assert!(w.allows_process("WINWORD.EXE") && w.allows_process("firefox.exe") && w.allows_process("firefox"));
    assert!(!w.allows_process("chrome.exe"));
}
