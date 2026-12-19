#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Student agent: UI, capture, input and media for the logged-in user. It talks to the
//! LanLab service (`lanlab-studentd`) over local IPC; the service owns the teacher connection.

use labcore::{audio::Audio, auth, diag, logln, net, nettest, sys, video::Caster, video::VideoRx, video::VideoTx};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot};

type Res<T> = Result<T, String>;
fn er<E: std::fmt::Display>(x: E) -> String {
    x.to_string()
}

use labcore::i18n::t as tr;

fn svc_down() -> String {
    tr("err.svcDown", &[])
}

struct St {
    /// Frames to the service (teacher-bound ones are relayed by it).
    out: Mutex<Option<mpsc::Sender<(Value, net::Bin)>>>,
    /// Waiters for `svc_*_r` replies, by reply type.
    pending: Mutex<HashMap<String, Vec<oneshot::Sender<Value>>>>,
    teacher: Mutex<Value>,
    audio: Audio,
    vrx: VideoRx,
    vtx: Arc<VideoTx>,
    /// Class audio/video key from the teacher (`media_key`), shared by audio, vrx and vtx.
    media: net::MediaKey,
    caster: Mutex<Option<Caster>>,
    frames: Arc<Mutex<HashMap<u8, Vec<u8>>>>,
    thumbs: Mutex<Option<Arc<AtomicBool>>>,
    incoming: Mutex<HashMap<String, std::fs::File>>,
    /// Latest service state (null while the service is unreachable).
    svc: Mutex<Value>,
}

impl St {
    fn name(&self) -> String {
        self.svc.lock().unwrap()["name"].as_str().map(String::from).unwrap_or_else(sys::hostname)
    }
    /// Sender for teacher-bound frames; errors when no teacher is connected.
    fn to_teacher(&self) -> Res<mpsc::Sender<(Value, net::Bin)>> {
        if self.teacher.lock().unwrap().is_null() {
            return Err(tr("err.noTeacher", &[]));
        }
        self.out.lock().unwrap().clone().ok_or_else(svc_down)
    }
    fn send(&self, msg: Value, bin: Vec<u8>) -> Res<()> {
        self.to_teacher()?.try_send((msg, Arc::new(bin))).map_err(er)
    }
}

fn profile() -> u16 {
    std::env::var("LANLAB_PROFILE").ok().and_then(|p| p.trim().parse().ok()).filter(|n| *n <= 20).unwrap_or(0)
}

fn home_dir(sub: &str) -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(sub)
        .join("LanLab")
}

/// `agent.log` in the user's config folder (one per dev profile).
fn log_path() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(unix)]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")));
    let name = match profile() {
        0 => "agent.log".to_string(),
        p => format!("agent-{p}.log"),
    };
    base.unwrap_or_else(std::env::temp_dir).join("LanLabStudent").join(name)
}

/// Screen capture, input and locking need Xorg; GNOME on Wayland only shows the agent its own windows.
fn wayland() -> bool {
    let set = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    cfg!(target_os = "linux")
        && (std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t.eq_ignore_ascii_case("wayland")) || (set("WAYLAND_DISPLAY") && !set("DISPLAY")))
}

fn bytes(v: &Value) -> Vec<u8> {
    v.as_array().into_iter().flatten().filter_map(Value::as_u64).map(|x| x as u8).collect()
}

// ---------------- service IPC ----------------

async fn ipc_loop(app: AppHandle) {
    let port = 47830 + profile();
    loop {
        if let Ok(s) = tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await {
            if let Err(e) = ipc(&app, s).await {
                logln!("service connection: {e}");
            }
        }
        on_state(&app, Value::Null);
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

async fn ipc(app: &AppHandle, s: tokio::net::TcpStream) -> anyhow::Result<()> {
    let st = app.state::<St>();
    s.set_nodelay(true)?;
    let (mut r, mut w) = s.into_split();
    let (tx, mut rx) = mpsc::channel::<(Value, net::Bin)>(256);
    let hello = json!({"t": "svc_hello", "info": {"user": sys::username(), "local": net::primary_ip().to_string()}});
    tx.try_send((hello, Arc::default()))?;
    *st.out.lock().unwrap() = Some(tx);
    let writer = tauri::async_runtime::spawn(async move {
        while let Some((m, b)) = rx.recv().await {
            if net::write_frame(&mut w, &m, &b).await.is_err() {
                break;
            }
        }
    });
    let res = loop {
        match net::read_frame(&mut r).await {
            Ok(f) => on_frame(app, f),
            Err(e) => break Err(e),
        }
    };
    st.out.lock().unwrap().take();
    st.pending.lock().unwrap().clear();
    writer.abort();
    res
}

fn on_frame(app: &AppHandle, f: net::Frame) {
    let t = f.msg["t"].as_str().unwrap_or("").to_string();
    if !t.starts_with("svc_") {
        return handle(app, f);
    }
    if f.msg.get("state").is_some() {
        on_state(app, f.msg["state"].clone());
    }
    if t.ends_with("_r") {
        let st = app.state::<St>();
        let mut p = st.pending.lock().unwrap();
        let waiters = p.entry(t).or_default();
        waiters.retain(|w| !w.is_closed());
        if !waiters.is_empty() {
            waiters.remove(0).send(f.msg).ok();
        }
    }
}

/// New service state: tell the UI, and follow teacher connect/disconnect.
fn on_state(app: &AppHandle, state: Value) {
    let st = app.state::<St>();
    if *st.svc.lock().unwrap() == state {
        return;
    }
    *st.svc.lock().unwrap() = state.clone();
    app.emit("svc_state", &state).ok();
    let teacher = state["teacher"].clone();
    if *st.teacher.lock().unwrap() == teacher {
        return;
    }
    *st.teacher.lock().unwrap() = teacher.clone();
    if teacher.is_null() {
        cleanup(app);
    } else {
        if let Some(ch) = teacher["ch"].as_u64().filter(|c| (1..=255).contains(c)) {
            st.audio.set_channel(ch as u8);
            st.vrx.set_channel(ch as u8);
            st.vtx.set_channel(ch as u8);
        }
        // send our media out the card the teacher is on, not the default route (e.g. a USB modem)
        if let Some(ip) = teacher["ip"].as_str().and_then(|i| i.parse().ok()).and_then(net::ip_toward) {
            st.audio.set_iface(ip);
            st.vtx.set_iface(ip);
        }
        if let Some(t) = app.tray_by_id("tray") {
            t.set_tooltip(Some(tip(&teacher))).ok();
        }
        if wayland() {
            st.send(json!({"t": "warn", "what": "wayland"}), vec![]).ok();
        }
    }
    app.emit("teacher", &teacher).ok();
}

/// Request/response with the service (`t` → `t_r`).
async fn req(app: &AppHandle, msg: Value, secs: u64) -> Res<Value> {
    let st = app.state::<St>();
    let tx = st.out.lock().unwrap().clone().ok_or_else(svc_down)?;
    let (otx, orx) = oneshot::channel();
    st.pending.lock().unwrap().entry(format!("{}_r", msg["t"].as_str().unwrap_or(""))).or_default().push(otx);
    tx.send((msg, Arc::default())).await.map_err(|_| svc_down())?;
    tokio::time::timeout(Duration::from_secs(secs), orx)
        .await
        .map_err(|_| tr("err.svcSilent", &[]))?
        .map_err(|_| svc_down())
}

/// `{ok, error?}` replies.
fn ok(r: Value) -> Res<()> {
    if r["ok"] == true {
        Ok(())
    } else {
        Err(r["error"].as_str().map(String::from).unwrap_or_else(|| tr("err.failed", &[])))
    }
}

fn cleanup(app: &AppHandle) {
    let st = app.state::<St>();
    st.audio.set_routes(&[], &[]);
    st.vrx.set_groups(&[]);
    st.caster.lock().unwrap().take();
    if let Some(f) = st.thumbs.lock().unwrap().take() {
        f.store(true, Ordering::Relaxed);
    }
    sys::lock_input(false, false).ok();
    if let Some(t) = app.tray_by_id("tray") {
        t.set_tooltip(Some(tip(&Value::Null))).ok();
    }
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
            "media_key" => anyhow::ensure!(st.media.set_hex(&s("key")), "bad media key"),
            "file" => recv_file(app, m, &f.bin)?,
            "thumbs" => thumbs(app, m),
            "input" => sys::inject(m.clone()),
            "lock_input" => sys::lock_input(m["kb"] == true, m["mouse"] == true)?,
            // the service only forwards this when remote commands are allowed
            "run" => sys::spawn_program(&s("path"), &s("args"))?,
            "open_url" => sys::open(&s("url"))?,
            "netfilter" => {
                if !m["url"].is_null() {
                    sys::set_url_filter(sys::Filter::from_json(&m["url"]))?;
                }
                if !m["proc"].is_null() {
                    sys::set_process_filter(sys::Filter::from_json(&m["proc"]));
                }
            }
            "settings" => {
                if let Some(v) = m["volume"].as_u64() {
                    sys::set_volume(v as u8)?;
                }
                if let Some(g) = m["mic"].as_f64() {
                    st.audio.set_gain(g as f32, 1.0);
                }
                if let (Some(w), Some(h)) = (m["width"].as_u64(), m["height"].as_u64()) {
                    sys::set_resolution(w as u32, h as u32)?;
                }
            }
            "nettest" => net_test(app, m),
            "cast" => {
                let c = (m["on"] == true).then(|| {
                    Caster::start(st.vtx.clone(), m["group"].as_u64().unwrap_or(0) as u8, m["fps"].as_u64().unwrap_or(5) as u32, 1280, 60, 0)
                });
                *st.caster.lock().unwrap() = c;
            }
            _ => {}
        }
        Ok(())
    })();
    if let Err(e) = r {
        logln!("{t}: {e:#}");
        st.send(json!({"t": "err", "what": t, "error": e.to_string()}), vec![]).ok();
    }
    if !matches!(t.as_str(), "ping" | "file" | "input" | "thumbs" | "media_key") {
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

/// Count the teacher's network-test packets on both class groups, then report.
fn net_test(app: &AppHandle, m: &Value) {
    let st = app.state::<St>();
    let Some(ch) = st.teacher.lock().unwrap()["ch"].as_u64().and_then(|c| u8::try_from(c).ok()) else { return };
    let id: String = m["id"].as_str().unwrap_or("").chars().take(64).collect();
    let count = m["count"].as_u64().unwrap_or(200).clamp(1, 10_000) as u32;
    let ms = m["ms"].as_u64().unwrap_or(10).clamp(1, 1000);
    // the teacher starts sending ~0.5 s after the message; count until 5 s after the last packet
    let deadline = Instant::now() + Duration::from_millis(1000 + count as u64 * ms + 5000);
    let app = app.clone();
    std::thread::spawn(move || {
        let r = match nettest::receive(ch, net::primary_ip(), &id, count, deadline) {
            Ok((audio, video)) => json!({"t": "nettest_r", "id": id, "audio": audio, "video": video}),
            Err(e) => {
                logln!("network test: {e}");
                json!({"t": "err", "what": "nettest", "error": e.to_string()})
            }
        };
        app.state::<St>().send(r, vec![]).ok();
    });
}

/// "Export diagnostics" (admin): service log + redacted service config from the service, and our log.
#[tauri::command]
async fn diag_export(app: AppHandle, admin: String, path: String) -> Res<()> {
    let r = req(&app, json!({"t": "svc_diag", "admin": admin}), 15).await?;
    ok(r.clone())?;
    let files = [
        ("studentd.log", r["log"].as_str().unwrap_or("").as_bytes().to_vec()),
        ("agent.log", diag::log_tail(&log_path(), 2 << 20)),
        ("config.json", serde_json::to_vec_pretty(&r["config"]).map_err(er)?),
    ];
    diag::write_zip(Path::new(&path), &files).map_err(er)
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
async fn svc_state(app: AppHandle) -> Res<Value> {
    Ok(req(&app, json!({"t": "svc_state"}), 10).await?["state"].take())
}

#[tauri::command]
async fn svc_rooms(app: AppHandle) -> Res<Value> {
    Ok(req(&app, json!({"t": "svc_rooms"}), 10).await?["rooms"].take())
}

/// Join a room with the PIN shown on the teacher; `admin` is needed when already paired.
#[tauri::command]
async fn svc_pair(app: AppHandle, ip: String, port: u16, pin: String, admin: String) -> Res<()> {
    // longer than the 10 s default: connect (5 s) + PIN exchange (up to 15 s)
    ok(req(&app, json!({"t": "svc_pair", "ip": ip, "port": port, "pin": pin, "admin": admin}), 30).await?)
}

#[tauri::command]
async fn svc_unpair(app: AppHandle, admin: String) -> Res<()> {
    ok(req(&app, json!({"t": "svc_unpair", "admin": admin}), 10).await?)
}

/// `patch`: `{name?, allowCommands?, newAdmin?}`.
#[tauri::command]
async fn svc_cfg_set(app: AppHandle, admin: String, patch: Value) -> Res<()> {
    ok(req(&app, json!({"t": "svc_cfg_set", "admin": admin, "patch": patch}), 10).await?)
}

#[tauri::command]
async fn check_admin(app: AppHandle, password: String) -> Res<bool> {
    Ok(req(&app, json!({"t": "svc_check_admin", "password": password}), 10).await?["ok"] == true)
}

/// True on a Linux Wayland session (the UI shows a one-time notice).
#[tauri::command]
fn is_wayland() -> bool {
    wayland()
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
    let tx = st.to_teacher()?;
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
        // Office lock files (~$x.docx) and dot files are not study material
        .filter(|e| !e.file_name().to_string_lossy().starts_with(['~', '.']))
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
    static GEN: AtomicU64 = AtomicU64::new(0);
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let w = app.get_webview_window("main").ok_or("no window")?;
    match mode.as_str() {
        "full" => {
            w.show().map_err(er)?;
            w.set_always_on_top(true).ok();
            w.set_fullscreen(true).map_err(er)?;
            w.set_focus().ok();
            // GTK/X11 drops the fullscreen request while a just-shown window is not mapped yet (seen on Zorin 18).
            let w = w.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(500));
                if GEN.load(Ordering::SeqCst) == gen {
                    w.set_fullscreen(true).ok();
                }
            });
        }
        "hidden" => {
            w.set_fullscreen(false).ok();
            w.set_always_on_top(false).ok();
            w.hide().map_err(er)?;
        }
        _ => {
            static WIDE: AtomicBool = AtomicBool::new(false);
            w.set_fullscreen(false).ok();
            w.set_always_on_top(mode != "panel").ok();
            // "window" (a screen or video in a window) gets 70% of the monitor; leaving it restores the 400x600 panel.
            let wide = mode == "window";
            if WIDE.swap(wide, Ordering::SeqCst) != wide {
                let ((mx, my), (mw, mh)) = match w.current_monitor().ok().flatten() {
                    Some(m) => {
                        let (p, s) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
                        ((p.x, p.y), (s.width, s.height))
                    }
                    None => ((0.0, 0.0), (1280.0, 800.0)),
                };
                let (ww, wh) = if wide { (mw * 0.7, mh * 0.7) } else { (400.0, 600.0) };
                // shortcut: on Zorin (Mutter, X11) the window ends up right-aligned, not centred, whatever the
                // order of these two calls; it stays fully on screen. Revisit if a WM-specific fix is needed.
                w.set_position(tauri::LogicalPosition::new(mx + (mw - ww) / 2.0, my + (mh - wh) / 2.0)).ok();
                w.set_size(tauri::LogicalSize::new(ww, wh)).ok();
            }
            w.show().map_err(er)?;
            w.unminimize().ok();
            w.set_focus().ok();
        }
    }
    Ok(())
}

fn tip(teacher: &Value) -> String {
    match teacher["name"].as_str() {
        Some(n) => tr("tray.connected", &[("name", n)]),
        None if teacher.is_null() => tr("tray.notConnected", &[]),
        None => tr("tray.connected", &[("name", &tr("dl.teacher", &[]))]),
    }
}

/// Tray menu in the current UI language (ids are what the `tray` event carries to the UI).
fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let items = ["show", "message", "help", "submit", "classroom", "settings", "about", "diag", "quit"];
    let menu = Menu::new(app)?;
    for (i, id) in items.iter().enumerate() {
        if i == 4 || *id == "quit" {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        menu.append(&MenuItem::with_id(app, *id, tr(&format!("tray.{id}"), &[]), true, None::<&str>)?)?;
    }
    Ok(menu)
}

/// The UI picked a language (saved setting or the OS one): Rust-side text and the tray follow it.
#[tauri::command]
fn set_lang(app: AppHandle, lang: String) -> Res<()> {
    labcore::i18n::set_lang(&lang);
    if let Some(t) = app.tray_by_id("tray") {
        t.set_menu(Some(tray_menu(&app).map_err(er)?)).map_err(er)?;
        t.set_tooltip(Some(tip(&app.state::<St>().teacher.lock().unwrap()))).ok();
    }
    Ok(())
}

#[tauri::command]
async fn quit(app: AppHandle, admin: String) -> Res<()> {
    if !check_admin(app.clone(), admin).await? {
        return Err(tr("err.wrongAdmin", &[]));
    }
    app.exit(0);
    Ok(())
}

fn main() {
    diag::init_log(&log_path(), 1 << 20);
    logln!("LanLab Student agent {} starting", labcore::VERSION);
    // a web filter left on by a crash would leave the student without internet
    std::thread::spawn(sys::reset_url_filter);
    // the real channel comes with the teacher (service state)
    let ch = 1;
    let ip = net::primary_ip();
    let frames: Arc<Mutex<HashMap<u8, Vec<u8>>>> = Arc::default();
    let media = net::MediaKey::default();
    let st = St {
        out: Mutex::default(),
        pending: Mutex::default(),
        teacher: Mutex::new(Value::Null),
        audio: Audio::new(ch, ip, media.clone()).expect("audio sockets"),
        vrx: {
            let f = frames.clone();
            let app_slot: Arc<Mutex<Option<AppHandle>>> = APP.clone();
            VideoRx::new(ch, ip, media.clone(), move |g, jpeg| {
                f.lock().unwrap().insert(g, jpeg);
                if let Some(a) = app_slot.lock().unwrap().as_ref() {
                    a.emit("frame", g).ok();
                }
            })
            .expect("video socket")
        },
        vtx: Arc::new(VideoTx::new(ch, ip, media.clone()).expect("video socket")),
        media,
        caster: Mutex::default(),
        frames,
        thumbs: Mutex::default(),
        incoming: Mutex::default(),
        svc: Mutex::new(Value::Null),
    };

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
            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = app.get_webview_window("main") {
                    w.hide().ok();
                }
            }
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().expect("icon"))
                .tooltip(tip(&Value::Null))
                .menu(&tray_menu(app.handle())?)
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
            tauri::async_runtime::spawn(ipc_loop(app.handle().clone()));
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
            set_lang, svc_state, svc_rooms, svc_pair, svc_unpair, svc_cfg_set, check_admin, is_wayland, teacher, emit, upload, rec_start, rec_stop, rec_level, download, list_study,
            clear_study, open_path, window_mode, quit, diag_export
        ])
        .run(tauri::generate_context!())
        .expect("error while running LanLab Student");
}

/// Handle for the video thread, which starts before the Tauri app exists.
static APP: std::sync::LazyLock<Arc<Mutex<Option<AppHandle>>>> = std::sync::LazyLock::new(Arc::default);

#[cfg(test)]
mod tests;
