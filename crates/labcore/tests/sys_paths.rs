//! `sys::safe_name` / `sys::safe_join`: names and relative paths that come from the network
//! must never place a file outside the intended folder.

use labcore::sys::{safe_join, safe_name};
use std::path::{Component, Path, PathBuf};

fn hostile() -> Vec<&'static str> {
    vec![
        "../../etc/passwd",
        "..\\..\\Windows\\System32\\evil.dll",
        "/etc/passwd",
        "\\Windows\\win.ini",
        "C:\\Windows\\x.txt",
        "C:/Windows/x.txt",
        "C:x.txt",
        "\\\\server\\share\\f.txt",
        "//server/share/f.txt",
        "\\\\?\\C:\\x.txt",
        "a/../../b",
        "a\\..\\..\\b",
        "./../x",
        "..",
        ".",
        "",
        "/",
        "x.txt:stream",
    ]
}

/// The joined path is `base` followed only by plain file-name components.
fn assert_inside(base: &Path, p: &Path, rel: &str) {
    let rest = p.strip_prefix(base).unwrap_or_else(|_| panic!("{rel:?} -> {p:?} not under {base:?}"));
    for c in rest.components() {
        assert!(matches!(c, Component::Normal(_)), "{rel:?} -> {p:?} has component {c:?}");
        let s = c.as_os_str().to_string_lossy();
        assert!(!s.contains(':') && !s.contains('/') && !s.contains('\\'), "{rel:?} -> {p:?}");
    }
}

#[test]
fn safe_join_never_leaves_base() {
    for base in [Path::new("base"), Path::new("/srv/lab/inbox"), &std::env::temp_dir()] {
        for rel in hostile() {
            assert_inside(base, &safe_join(base, rel), rel);
        }
    }
}

#[test]
fn safe_join_keeps_ordinary_relative_paths() {
    let b = Path::new("base");
    assert_eq!(safe_join(b, "unit1/song.mp3"), b.join("unit1").join("song.mp3"));
    assert_eq!(safe_join(b, "unit1\\song.mp3"), b.join("unit1").join("song.mp3"));
    assert_eq!(safe_join(b, "a/./b//c.txt"), b.join("a").join("b").join("c.txt"));
    assert_eq!(safe_join(b, "Lesson 1/Übung (2).docx"), b.join("Lesson 1").join("Übung (2).docx"));
    assert_eq!(safe_join(b, ""), PathBuf::from("base"));
    assert_eq!(safe_join(b, "../../etc/passwd"), b.join("etc").join("passwd"));
    assert_eq!(safe_join(b, "\\\\server\\share\\f.txt"), b.join("server").join("share").join("f.txt"));
}

/// Real file system check: segments the OS might normalise to `..` (trailing dots/spaces on
/// Windows) must not let a write land outside `base`.
#[test]
fn safe_join_writes_stay_inside_on_this_os() {
    let root = std::env::temp_dir().join(format!("lanlab-safejoin-{}", std::process::id()));
    let base = root.join("base");
    std::fs::create_dir_all(&base).unwrap();
    let base_c = base.canonicalize().unwrap();
    for (i, seg) in [".. ", "... ", "....", " ..", "..\t", ". .", "..."].iter().enumerate() {
        let name = format!("pwn{i}.txt");
        let rel = format!("{seg}/{name}");
        let p = safe_join(&base, &rel);
        // the OS may refuse odd names: that is fine, only a successful write outside is a failure
        let wrote = p.parent().map(|d| std::fs::create_dir_all(d).is_ok()).unwrap_or(false) && std::fs::write(&p, b"x").is_ok();
        assert!(!root.join(&name).exists(), "{rel:?} escaped to {:?}", root.join(&name));
        if wrote {
            let c = p.canonicalize().unwrap();
            assert!(c.starts_with(&base_c), "{rel:?} wrote to {c:?}, outside {base_c:?}");
        }
    }
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn safe_name_is_a_plain_file_name() {
    let cases = [
        ("report.docx", "report.docx"),
        ("..\\..\\evil.exe", "evil.exe"),
        ("../../etc/passwd", "passwd"),
        ("C:\\Windows\\win.ini", "win.ini"),
        ("\\\\server\\share\\f.txt", "f.txt"),
        ("dir/sub/", "file"),
        ("", "file"),
        (".", "file"),
        ("..", "file"),
        ("Lesson 1 – Übung.mp3", "Lesson 1 – Übung.mp3"),
    ];
    for (input, want) in cases {
        assert_eq!(safe_name(input), want, "{input:?}");
    }
}

#[test]
fn safe_name_has_no_separators_drive_or_stream() {
    let mut inputs = hostile();
    inputs.extend(["C:", "C:evil.exe", "a:b:c", "name.txt:Zone.Identifier"]);
    for input in inputs {
        let n = safe_name(input);
        assert!(!n.is_empty(), "{input:?}");
        assert!(!n.contains(['/', '\\', ':']), "{input:?} -> {n:?}");
        assert!(n != "." && n != "..", "{input:?} -> {n:?}");
        let p = Path::new("base").join(&n);
        assert_eq!(p.parent(), Some(Path::new("base")), "{input:?} -> {n:?}");
    }
}
