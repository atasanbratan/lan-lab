use super::*;

/// Without the marker this service never restricted devices, so a reset must not touch the PC's device
/// settings (that would undo a policy the PC's own admin set). Proven by the log: any device_policy call logs.
/// Only test that sets LANLAB_STUDENTD_DIR / the log target; both are process-wide.
#[test]
fn reset_without_marker_does_nothing() {
    let dir = std::env::temp_dir().join(format!("lanlab-studentd-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::env::set_var("LANLAB_STUDENTD_DIR", &dir);
    labcore::diag::init_log(&dir.join("studentd.log"), LOG_MAX);
    assert_eq!(device_marker(), dir.join("device-policy"));

    reset_devices();

    let left: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
    std::fs::remove_dir_all(&dir).ok();
    assert!(left.is_empty(), "reset without a marker wrote {left:?}");
}
