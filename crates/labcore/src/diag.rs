//! Support diagnostics: size-capped local log files, config redaction and the export zip.

use anyhow::Result;
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static LOG: Mutex<Option<(PathBuf, u64)>> = Mutex::new(None);

/// Config keys that never leave the machine in a diagnostics export.
const SECRET_KEYS: [&str; 5] = ["key", "salt", "admin", "hash", "password"];

/// Copy of `v` without the keys `key`, `salt`, `admin`, `hash`, `password` at any depth.
pub fn redact_config(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(
            o.iter().filter(|(k, _)| !SECRET_KEYS.contains(&k.as_str())).map(|(k, v)| (k.clone(), redact_config(v))).collect(),
        ),
        Value::Array(a) => Value::Array(a.iter().map(redact_config).collect()),
        _ => v.clone(),
    }
}

/// Write a new zip at `path` holding `files` as (name in the zip, contents).
pub fn write_zip(path: &Path, files: &[(&str, Vec<u8>)]) -> Result<()> {
    let mut z = zip::ZipWriter::new(std::fs::File::create(path)?);
    let opt = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in files {
        z.start_file(*name, opt)?;
        z.write_all(data)?;
    }
    z.finish()?;
    Ok(())
}

fn rotated(p: &Path) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(".1");
    s.into()
}

/// Send `log` lines (and panics) to `path` too. When it grows past `max` bytes it is moved to
/// `<path>.1`, so at most about 2 × `max` is kept.
pub fn init_log(path: &Path, max: u64) {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).ok();
    }
    *LOG.lock().unwrap_or_else(|e| e.into_inner()) = Some((path.to_path_buf(), max));
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |i| {
        log(&format!("panic: {i}"));
        prev(i);
    }));
}

/// Timestamped line to stderr and, after `init_log`, to the log file.
pub fn log(line: &str) {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let line = format!("[{secs}] {line}");
    eprintln!("{line}");
    let Some((p, max)) = LOG.lock().ok().and_then(|g| g.clone()) else { return };
    if std::fs::metadata(&p).is_ok_and(|m| m.len() > max) {
        std::fs::rename(&p, rotated(&p)).ok();
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        writeln!(f, "{line}").ok();
    }
}

/// `log(&format!(...))`.
#[macro_export]
macro_rules! logln { ($($a:tt)*) => { $crate::diag::log(&format!($($a)*)) } }

/// The last `max` bytes of the log at `path`, including its rotated `.1` part.
pub fn log_tail(path: &Path, max: usize) -> Vec<u8> {
    let mut b = std::fs::read(rotated(path)).unwrap_or_default();
    b.extend(std::fs::read(path).unwrap_or_default());
    b.split_off(b.len().saturating_sub(max))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redacts_secrets_at_any_depth() {
        let v = json!({"key": "k", "room": "R", "accounts": [{"name": "a", "hash": "h", "x": {"password": 1, "salt": 2}}], "admin": "x"});
        assert_eq!(redact_config(&v), json!({"room": "R", "accounts": [{"name": "a", "x": {}}]}));
    }

    #[test]
    fn tail_spans_rotation_and_zip_roundtrips() {
        let d = std::env::temp_dir().join(format!("lanlab-diag-{}", crate::auth::nonce()));
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("x.log");
        std::fs::write(rotated(&p), b"0123").unwrap();
        std::fs::write(&p, b"4567").unwrap();
        assert_eq!(log_tail(&p, 6), b"234567");
        assert_eq!(log_tail(&p, 100), b"01234567");
        let z = d.join("d.zip");
        write_zip(&z, &[("a.txt", b"hello".to_vec())]).unwrap();
        let mut a = zip::ZipArchive::new(std::fs::File::open(&z).unwrap()).unwrap();
        let mut s = String::new();
        std::io::Read::read_to_string(&mut a.by_name("a.txt").unwrap(), &mut s).unwrap();
        assert_eq!(s, "hello");
        std::fs::remove_dir_all(&d).ok();
    }
}
