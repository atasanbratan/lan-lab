//! Unit tests for the student app's commands (compiled only under `cargo test`).
use super::list_study;

/// Office lock files ("~$x.xlsx") and dot files in Downloads/LanLab/Study are not offered as study material.
#[test]
fn list_study_hides_lock_and_dot_files() {
    let home = std::env::temp_dir().join(format!("lanlab-study-test-{}", std::process::id()));
    let study = home.join("Downloads").join("LanLab").join("Study");
    std::fs::create_dir_all(&study).unwrap();
    for f in ["lesson1.mp3", "notes.pdf", "~$notes.xlsx", "~lock.tmp", ".DS_Store", ".hidden.mp3", "half.mp3.part"] {
        std::fs::write(study.join(f), b"x").unwrap();
    }
    // home_dir() reads USERPROFILE first, then HOME; this is the crate's only test, so nothing races on the env
    std::env::set_var("USERPROFILE", &home);
    std::env::set_var("HOME", &home);
    let mut names: Vec<String> = list_study().iter().map(|v| v["name"].as_str().unwrap().to_string()).collect();
    names.sort();
    std::fs::remove_dir_all(&home).ok();
    assert_eq!(names, ["lesson1.mp3", "notes.pdf"]);
}
