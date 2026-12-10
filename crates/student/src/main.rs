#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Student agent: finds the teacher on its channel, proves the classroom key,
//! executes system commands and forwards everything else to the student UI.

use labcore::{audio::Audio, auth, net, sys, video::Caster, video::VideoRx, video::VideoTx, CONTROL_PORT};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tokio::sync::mpsc;

type Res<T> = Result<T, String>;
fn er<E: std::fmt::Display>(x: E) -> String {
    x.to_string()
}

struct St {
    cfg: Mutex<Value>,
    cfg_path: PathBuf,
    out: Mutex<Option<mpsc::Sender<(Value, net::Bin)>>>,
    teacher: Mutex<Value>,
    audio: Audio,
    vrx: VideoRx,
    vtx: Arc<VideoTx>,
    caster: Mutex<Option<Caster>>,
    frames: Arc<Mutex<HashMap<u8, Vec<u8>>>>,
    thumbs: Mutex<Option<Arc<AtomicBool>>>,
    incoming: Mutex<HashMap<String, std::fs::File>>,
    reconnect: AtomicBool,
}

impl St {
    fn save(&self) -> Res<()> {
        if let Some(d) = self.cfg_path.parent() {
            std::fs::create_dir_all(d).map_err(er)?;
        }
        std::fs::write(&self.cfg_path, serde_json::to_vec_pretty(&*self.cfg.lock().unwrap()).map_err(er)?).map_err(er)
    }
    fn channel(&self) -> u8 {
        self.cfg.lock().unwrap()["channel"].as_u64().unwrap_or(1) as u8
    }
    fn name(&self) -> String {
        let n = self.cfg.lock().unwrap()["name"].as_str().unwrap_or("").trim().to_string();
        if n.is_empty() {
            sys::hostname()
        } else {
            n
        }
    }
    fn send(&self, msg: Value, bin: Vec<u8>) -> Res<()> {
        let tx = self.out.lock().unwrap().clone().ok_or("not connected to a teacher")?;
        tx.try_send((msg, Arc::new(bin))).map_err(er)
    }
    fn admin_ok(&self, pw: &str) -> bool {
        let c = self.cfg.lock().unwrap();
        c["admin"].as_str() == Some(&auth::hash_password(c["salt"].as_str().unwrap_or(""), pw))
    }
}

fn home_dir(sub: &str) -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(sub)
        .join("LanLab")
}

fn bytes(v: &Value) -> Vec<u8> {
    v.as_array().into_iter().flatten().filter_map(Value::as_u64).map(|x| x as u8).collect()
}

// ---------------- connection ----------------

async fn connect_loop(app: AppHandle) {
    loop {
        let st = app.state::<St>();
        let (ch, has_key) = (st.channel() as u64, !st.cfg.lock().unwrap()["key"].as_str().unwrap_or("").is_empty());
        if !has_key {
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        let found = tauri::async_runtime::spawn_blocking(move || net::discover(ch, Duration::from_secs(3))).await.ok().flatten();
        if let Some((ip, beacon)) = found {
            if let Err(e) = session(&app, ip, beacon).await {
                eprintln!("session: {e}");
                app.emit("conn_error", e.to_string()).ok();
            }
            cleanup(&app);
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

fn cleanup(app: &AppHandle) {
    let st = app.state::<St>();
    st.out.lock().unwrap().take();
    st.audio.set_routes(&[], &[]);
    st.vrx.set_groups(&[]);
    st.caster.lock().unwrap().take();
    if let Some(f) = st.thumbs.lock().unwrap().take() {
        f.store(true, Ordering::Relaxed);
    }
    sys::lock_input(false, false).ok();
    *st.teacher.lock().unwrap() = Value::Null;
    app.emit("teacher", Value::Null).ok();
    if let Some(t) = app.tray_by_id("tray") {
        t.set_tooltip(Some("LanLab Student - not connected")).ok();
    }
}

async fn session(app: &AppHandle, ip: Ipv4Addr, beacon: Value) -> anyhow::Result<()> {
    use anyhow::ensure;
    let st = app.state::<St>();
    let port = beacon["port"].as_u64().unwrap_or(CONTROL_PORT as u64) as u16;
    let s = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect((ip, port))).await??;
    s.set_nodelay(true)?;
    let local = s.local_addr()?.ip();
    let (mut r, mut w) = s.into_split();
    let key = st.cfg.lock().unwrap()["key"].as_str().unwrap_or("").to_string();
    let ns = auth::nonce();
    let hello = json!({"t": "hello", "ch": st.channel(), "nonce": ns, "mid": sys::machine_id(), "name": st.name(),
        "host": sys::hostname(), "user": sys::username(), "os": sys::os_name(), "macs": sys::macs(),
        "ver": labcore::VERSION, "local": local.to_string()});
    net::write_frame(&mut w, &hello, &[]).await?;
    let wel = tokio::time::timeout(Duration::from_secs(10), net::read_frame(&mut r)).await??.msg;
    ensure!(
        wel["t"] == "welcome" && auth::verify(&key, "T", &ns, wel["proof"].as_str().unwrap_or("")),
        "teacher rejected: wrong classroom key?"
    );
    net::write_frame(&mut w, &json!({"t": "auth", "proof": auth::proof(&key, "S", wel["nonce"].as_str().unwrap_or(""))}), &[]).await?;

    let (tx, mut rx) = mpsc::channel::<(Value, net::Bin)>(256);
    *st.out.lock().unwrap() = Some(tx);
    let writer = tauri::async_runtime::spawn(async move {
        while let Some((m, b)) = rx.recv().await {
            if net::write_frame(&mut w, &m, &b).await.is_err() {
                break;
            }
        }
    });
    let teacher = json!({"name": wel["teacher"], "course": wel["course"], "ip": ip.to_string(), "http": wel["http"]});
    *st.teacher.lock().unwrap() = teacher.clone();
    app.emit("teacher", &teacher).ok();
    if let Some(t) = app.tray_by_id("tray") {
        t.set_tooltip(Some(format!("LanLab Student - connected to {}", wel["teacher"].as_str().unwrap_or("teacher")))).ok();
    }
    st.reconnect.store(false, Ordering::Relaxed);
    let res = loop {
        if st.reconnect.swap(false, Ordering::Relaxed) {
            break Ok(());
        }
        match tokio::time::timeout(Duration::from_secs(20), net::read_frame(&mut r)).await {
            Ok(Ok(f)) => handle(app, f),
            Ok(Err(e)) => break Err(e),
            Err(_) => break Err(anyhow::anyhow!("teacher stopped responding")),
        }
    };
    writer.abort();
    res
}

fn handle(app: &AppHandle, f: net::Frame) {
    let st = app.state::<St>();
    let m = &f.msg;
    let t = m["t"].as_str().unwrap_or("").to_string();
    let s = |k: &str| m[k].as_str().unwrap_or("").to_string();
    let r: anyhow::Result<()> = (|| {
        match t.as_str() {
            "ping" => {}
            "audio" => st.audio.set_routes(&bytes(&m["listen"]), &bytes(&m["talk"])),
            "video" => st.vrx.set_groups(&bytes(&m["groups"])),
            "file" => recv_file(app, m, &f.bin)?,
            "thumbs" => thumbs(app, m),
            "input" => sys::inject(m.clone()),
            "lock_input" => sys::lock_input(m["kb"] == true, m["mouse"] == true)?,
            "power" => {
                let (a, force, delay) = (s("action"), m["force"] == true, m["delay"].as_u64().unwrap_or(0));
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(delay));
                    sys::power(&a, force).map_err(|e| eprintln!("power: {e}")).ok();
                });
            }
            "run" => sys::spawn_program(&s("path"), &s("args"))?,
            "open_url" => sys::open(&s("url"))?,
            "time" => sys::set_time(m["ms"].as_i64().unwrap_or(0))?,
            "netfilter" => {
                if !m["url"].is_null() {
                    sys::set_url_filter(sys::Filter::from_json(&m["url"]))?;
                }
                if !m["proc"].is_null() {
                    sys::set_process_filter(sys::Filter::from_json(&m["proc"]));
                }
            }
            "device" => sys::device_policy(&s("usb"), m["noexec"] == true, m["cdrom"] != false)?,
            "settings" => {
                if let Some(v) = m["volume"].as_u64() {
                    sys::set_volume(v as u8)?;
                }
                if let Some(g) = m["mic"].as_f64() {
                    st.audio.set_gain(g as f32, 1.0);
                }
                if let (Some(a), Some(b)) = (m["monitorOff"].as_u64(), m["standby"].as_u64()) {
                    sys::set_power_timeouts(a as u32, b as u32)?;
                }
                if let (Some(w), Some(h)) = (m["width"].as_u64(), m["height"].as_u64()) {
                    sys::set_resolution(w as u32, h as u32)?;
                }
            }
            "cast" => {
                let c = (m["on"] == true).then(|| {
                    Caster::start(st.vtx.clone(), m["group"].as_u64().unwrap_or(0) as u8, m["fps"].as_u64().unwrap_or(5) as u32, 1280, 60, 0)
                });
                *st.caster.lock().unwrap() = c;
            }
            "channel" => {
                let ch = m["ch"].as_u64().filter(|c| (1..=255).contains(c)).ok_or_else(|| anyhow::anyhow!("bad channel"))?;
                st.cfg.lock().unwrap()["channel"] = json!(ch);
                st.save().map_err(anyhow::Error::msg)?;
                st.audio.set_channel(ch as u8);
                st.vrx.set_channel(ch as u8);
                st.vtx.set_channel(ch as u8);
                st.reconnect.store(true, Ordering::Relaxed);
            }
            "set_admin" => {
                let mut c = st.cfg.lock().unwrap();
                let h = auth::hash_password(c["salt"].as_str().unwrap_or(""), &s("password"));
                c["admin"] = json!(h);
                drop(c);
                st.save().map_err(anyhow::Error::msg)?;
            }
            "uninstall" => {
                app.autolaunch().disable().ok();
                app.exit(0);
            }
            _ => {}
        }
        Ok(())
    })();
    if let Err(e) = r {
        st.send(json!({"t": "err", "what": t, "error": e.to_string()}), vec![]).ok();
    }
    if !matches!(t.as_str(), "ping" | "file" | "input" | "thumbs") {
        app.emit("cmd", m).ok();
    }
}

fn recv_file(app: &AppHandle, m: &Value, bin: &[u8]) -> anyhow::Result<()> {
    use std::io::Write;
    let st = app.state::<St>();
    let dest = m["dest"].as_str().filter(|d| !d.is_empty()).map(PathBuf::from).unwrap_or_else(|| home_dir("Downloads"));
    let path = sys::safe_join(&dest, m["rel"].as_str().unwrap_or("file"));
    let key = format!("{}|{}", m["tid"].as_str().unwrap_or(""), m["rel"].as_str().unwrap_or(""));
    let mut inc = st.incoming.lock().unwrap();
    if m["off"].as_u64() == Some(0) {
        std::fs::create_dir_all(path.parent().unwrap_or(&dest))?;
        inc.insert(key.clone(), std::fs::File::create(&path)?);
    }
    inc.get_mut(&key).ok_or_else(|| anyhow::anyhow!("chunk without start"))?.write_all(bin)?;
    if m["last"] == true {
        inc.remove(&key);
        app.emit("file_received", json!({"path": path, "dest": dest})).ok();
        if m["open"] == true {
            sys::open(&dest.to_string_lossy()).ok();
        }
    }
    Ok(())
}

/// Periodic screenshots to the teacher (monitoring wall or remote control); `ms: 0` stops.
fn thumbs(app: &AppHandle, m: &Value) {
    let st = app.state::<St>();
    if let Some(f) = st.thumbs.lock().unwrap().take() {
        f.store(true, Ordering::Relaxed);
    }
    let ms = m["ms"].as_u64().unwrap_or(0);
    if ms == 0 {
        return;
    }
    let (w, q) = (m["w"].as_u64().unwrap_or(480) as u32, m["q"].as_u64().unwrap_or(50) as u8);
    let stop = Arc::new(AtomicBool::new(false));
    *st.thumbs.lock().unwrap() = Some(stop.clone());
    let app = app.clone();
    std::thread::spawn(move || {
        while !stop.load(Ordering::Relaxed) {
            let t = std::time::Instant::now();
            if let Ok(j) = labcore::video::screenshot_jpeg(0, w, q) {
                if app.state::<St>().send(json!({"t": "thumb"}), j).is_err() {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(ms).saturating_sub(t.elapsed()));
        }
    });
}

// ---------------- commands for the UI ----------------

#[tauri::command]
fn cfg_get(st: State<St>) -> Value {
    let c = st.cfg.lock().unwrap();
    json!({"channel": c["channel"], "name": c["name"], "configured": !c["key"].as_str().unwrap_or("").is_empty(),
           "host": sys::hostname(), "user": sys::username(), "version": labcore::VERSION})
}

/// Change channel / classroom key / display name / admin password; needs the current admin password.
#[tauri::command]
fn cfg_set(st: State<St>, admin: String, patch: Value) -> Res<()> {
    if !st.admin_ok(&admin) {
        return Err("Wrong administrator password".into());
    }
    {
        let mut c = st.cfg.lock().unwrap();
        if let Some(ch) = patch["channel"].as_u64() {
            if !(1..=255).contains(&ch) {
                return Err("channel must be 1-255".into());
            }
            c["channel"] = json!(ch);
        }
        if let Some(k) = patch["key"].as_str() {
            c["key"] = json!(k.trim());
        }
        if let Some(n) = patch["name"].as_str() {
            c["name"] = json!(n.trim());
        }
        if let Some(pw) = patch["newAdmin"].as_str() {
            c["admin"] = json!(auth::hash_password(c["salt"].as_str().unwrap_or(""), pw));
        }
    }
    let ch = st.channel();
    st.audio.set_channel(ch);
    st.vrx.set_channel(ch);
    st.vtx.set_channel(ch);
    st.reconnect.store(true, Ordering::Relaxed);
    st.save()
}

#[tauri::command]
fn check_admin(st: State<St>, password: String) -> bool {
    st.admin_ok(&password)
}

#[tauri::command]
fn teacher(st: State<St>) -> Value {
    st.teacher.lock().unwrap().clone()
}

/// Send a message to the teacher (hand up, chat, answers...).
#[tauri::command]
fn emit(st: State<St>, msg: Value) -> Res<()> {
    if !msg["t"].is_string() {
        return Err("message without type".into());
    }
    st.send(msg, vec![])
}

/// Upload a file to the teacher; `kind` picks the teacher's folder (Submitted, Oral, ...).
#[tauri::command]
async fn upload(app: AppHandle, path: String, kind: String, meta: Value) -> Res<()> {
    use tokio::io::AsyncReadExt;
    let st = app.state::<St>();
    let tx = st.out.lock().unwrap().clone().ok_or("not connected to a teacher")?;
    let who = st.name();
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let size = tokio::fs::metadata(&path).await.map_err(er)?.len();
    let mut f = tokio::fs::File::open(&path).await.map_err(er)?;
    let tid = auth::nonce()[..10].to_string();
    let mut off = 0u64;
    loop {
        let mut buf = vec![0u8; 256 * 1024];
        let n = f.read(&mut buf).await.map_err(er)?;
        buf.truncate(n);
        let last = n == 0 || off + n as u64 >= size;
        let msg = json!({"t": "upload", "kind": kind, "name": name, "who": who, "tid": tid, "off": off, "last": last, "meta": meta});
        tx.send((msg, Arc::new(buf))).await.map_err(er)?;
        off += n as u64;
        app.emit("upload_progress", json!({"path": path, "done": off, "total": size})).ok();
        if last {
            return Ok(());
        }
    }
}

#[tauri::command]
fn rec_start(st: State<St>, name: String) -> Res<String> {
    let p = home_dir("Documents").join("Recordings").join(sys::safe_name(&name));
    st.audio.record_start(&p).map_err(er)?;
    Ok(p.to_string_lossy().into())
}

#[tauri::command]
fn rec_stop(st: State<St>) -> Res<()> {
    st.audio.record_stop().map_err(er)
}

#[tauri::command]
fn rec_level(st: State<St>) -> f32 {
    st.audio.level()
}

/// Download a self-study resource ("/f/..." path on the teacher) into the study folder.
#[tauri::command]
async fn download(app: AppHandle, path: String, name: String) -> Res<String> {
    let t = app.state::<St>().teacher.lock().unwrap().clone();
    let url = format!("http://{}:{}{}", t["ip"].as_str().ok_or("not connected")?, t["http"].as_u64().unwrap_or(47813), path);
    let dest = home_dir("Downloads").join("Study").join(sys::safe_name(&name));
    let d2 = dest.clone();
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        sys::download(&url, &d2, |done, total| {
            a.emit("dl", json!({"name": name, "done": done, "total": total})).ok();
        })
    })
    .await
    .map_err(er)?
    .map_err(er)?;
    Ok(dest.to_string_lossy().into())
}

#[tauri::command]
fn list_study() -> Vec<Value> {
    std::fs::read_dir(home_dir("Downloads").join("Study"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_none_or(|x| x != "part"))
        .map(|e| json!({"name": e.file_name().to_string_lossy(), "path": e.path()}))
        .collect()
}

#[tauri::command]
fn clear_study() {
    std::fs::remove_dir_all(home_dir("Downloads").join("Study")).ok();
}

#[tauri::command]
fn open_path(path: String) -> Res<()> {
    sys::open(&path).map_err(er)
}

/// "panel" normal window, "full" full-screen on top (broadcast/lock/exam), "hidden" tray only.
#[tauri::command]
fn window_mode(app: AppHandle, mode: String) -> Res<()> {
    let w = app.get_webview_window("main").ok_or("no window")?;
    match mode.as_str() {
        "full" => {
            w.show().map_err(er)?;
            w.set_always_on_top(true).ok();
            w.set_fullscreen(true).map_err(er)?;
            w.set_focus().ok();
        }
        "hidden" => {
            w.set_fullscreen(false).ok();
            w.set_always_on_top(false).ok();
            w.hide().map_err(er)?;
        }
        _ => {
            w.set_fullscreen(false).ok();
            w.set_always_on_top(mode == "top").ok();
            w.show().map_err(er)?;
            w.unminimize().ok();
            w.set_focus().ok();
        }
    }
    Ok(())
}

#[tauri::command]
fn quit(app: AppHandle, admin: String) -> Res<()> {
    if !app.state::<St>().admin_ok(&admin) {
        return Err("Wrong administrator password".into());
    }
    app.exit(0);
    Ok(())
}

fn config_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")));
    // LANLAB_PROFILE lets several students run on one PC for testing
    let profile = std::env::var("LANLAB_PROFILE").unwrap_or_default();
    base.unwrap_or_else(std::env::temp_dir).join(format!("LanLabStudent{profile}"))
}

fn main() {
    let cfg_path = config_dir().join("student.json");
    let cfg: Value = std::fs::read(&cfg_path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| {
        let salt = auth::random_key(16);
        json!({"salt": salt, "channel": 1, "key": "", "admin": auth::hash_password(&salt, ""), "name": ""})
    });
    let ch = cfg["channel"].as_u64().unwrap_or(1) as u8;
    let ip = net::primary_ip();
    let frames: Arc<Mutex<HashMap<u8, Vec<u8>>>> = Arc::default();
    let st = St {
        cfg: Mutex::new(cfg),
        cfg_path,
        out: Mutex::default(),
        teacher: Mutex::new(Value::Null),
        audio: Audio::new(ch, ip).expect("audio sockets"),
        vrx: {
            let f = frames.clone();
            let app_slot: Arc<Mutex<Option<AppHandle>>> = APP.clone();
            VideoRx::new(ch, ip, move |g, jpeg| {
                f.lock().unwrap().insert(g, jpeg);
                if let Some(a) = app_slot.lock().unwrap().as_ref() {
                    a.emit("frame", g).ok();
                }
            })
            .expect("video socket")
        },
        vtx: Arc::new(VideoTx::new(ch, ip).expect("video socket")),
        caster: Mutex::default(),
        frames,
        thumbs: Mutex::default(),
        incoming: Mutex::default(),
        reconnect: AtomicBool::new(false),
    };
    st.save().ok();

    let mut b = tauri::Builder::default();
    if std::env::var_os("LANLAB_PROFILE").is_none() {
        b = b.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                w.show().ok();
                w.set_focus().ok();
            }
        }));
    }
    b.plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .manage(st)
        .register_uri_scheme_protocol("lab", |ctx, req| {
            let st = ctx.app_handle().state::<St>();
            let g: Option<u8> = req.uri().path().trim_start_matches("/frame/").parse().ok();
            let body = g.and_then(|g| st.frames.lock().unwrap().get(&g).cloned());
            let b = tauri::http::Response::builder().header("Cache-Control", "no-store").header("Access-Control-Allow-Origin", "*");
            match body {
                Some(j) => b.header("Content-Type", "image/jpeg").body(j),
                None => b.status(404).body(vec![]),
            }
            .unwrap()
        })
        .setup(|app| {
            *APP.lock().unwrap() = Some(app.handle().clone());
            if !cfg!(debug_assertions) {
                app.autolaunch().enable().ok();
            }
            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = app.get_webview_window("main") {
                    w.hide().ok();
                }
            }
            let items = [
                ("show", "Show panel"),
                ("message", "Message teacher"),
                ("help", "Request support"),
                ("submit", "Submit file"),
                ("channel", "Change channel..."),
                ("password", "Change admin password..."),
                ("about", "About"),
                ("quit", "Exit..."),
            ];
            let menu = Menu::new(app)?;
            for (i, (id, label)) in items.iter().enumerate() {
                if i == 4 || i == 7 {
                    menu.append(&PredefinedMenuItem::separator(app)?)?;
                }
                menu.append(&MenuItem::with_id(app, *id, *label, true, None::<&str>)?)?;
            }
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().expect("icon"))
                .tooltip("LanLab Student - not connected")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| {
                    if let Some(w) = app.get_webview_window("main") {
                        w.show().ok();
                        w.set_focus().ok();
                    }
                    app.emit("tray", ev.id().as_ref()).ok();
                })
                .on_tray_icon_event(|t, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, .. } = ev {
                        if let Some(w) = t.app_handle().get_webview_window("main") {
                            w.show().ok();
                            w.set_focus().ok();
                        }
                    }
                })
                .build(app)?;
            tauri::async_runtime::spawn(connect_loop(app.handle().clone()));
            Ok(())
        })
        .on_window_event(|w, ev| {
            // students can't close the agent; the window just hides to the tray
            if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                api.prevent_close();
                w.hide().ok();
            }
        })
        .invoke_handler(tauri::generate_handler![
            cfg_get, cfg_set, check_admin, teacher, emit, upload, rec_start, rec_stop, rec_level, download, list_study,
            clear_study, open_path, window_mode, quit
        ])
        .run(tauri::generate_context!())
        .expect("error while running LanLab Student");
}

/// Handle for the video thread, which starts before the Tauri app exists.
static APP: std::sync::LazyLock<Arc<Mutex<Option<AppHandle>>>> = std::sync::LazyLock::new(Arc::default);
