#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Teacher console backend: accepts authenticated student connections, fans
//! commands out to them, serves media over HTTP and runs the audio/video engines.
//! Almost all classroom logic lives in the React UI; this is the transport.

use labcore::{audio::Audio, auth, diag, license, logln, net, nettest, pair, secure, sys, video::Caster, video::VideoTx, CONTROL_PORT, HTTP_PORT};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::mpsc;

type Res<T> = Result<T, String>;
use labcore::i18n::t as tr;

/// The UI language (saved in settings, or the OS one): Rust-side messages follow it.
#[tauri::command]
fn set_lang(lang: String) {
    labcore::i18n::set_lang(&lang);
}

fn er<E: std::fmt::Display>(x: E) -> String {
    x.to_string()
}

type Out = mpsc::Sender<(Value, net::Bin)>;
type Shares = Arc<Mutex<HashMap<String, PathBuf>>>;

struct Conn {
    tx: Out,
    gen: u64,
    /// last `join`/`info` payload, replayed by `students` when the UI reloads
    info: Value,
}

#[derive(Clone)]
struct Session {
    channel: u8,
    key: String,
}

/// "Add computers" is open: the PIN students type and wrong attempts against it.
struct Pairing {
    pin: String,
    /// failed attempts against this PIN (3 draw a new one)
    fails: u32,
    /// failed attempts since "Add computers" opened (MAX_PAIR_FAILS close it)
    failed: u32,
}

const MAX_PAIR_FAILS: u32 = 5;
/// One student upload may not exceed this; a student may have MAX_OPEN_UPLOADS going at once.
const MAX_UPLOAD: u64 = 2 << 30;
const MAX_OPEN_UPLOADS: usize = 4;

/// An upload being received: file, bytes written so far, where it goes.
struct Upload {
    file: std::fs::File,
    written: u64,
    path: PathBuf,
}

struct Engines {
    audio: Audio,
    vtx: Arc<VideoTx>,
    /// Authenticates class audio/video; sent to each student as `media_key`.
    media: net::MediaKey,
}

struct St {
    cfg: Mutex<Value>,
    cfg_path: PathBuf,
    session: Mutex<Option<Session>>,
    engines: OnceLock<Engines>,
    conns: Mutex<HashMap<String, Conn>>,
    thumbs: Mutex<HashMap<String, Vec<u8>>>,
    shot: Mutex<Vec<u8>>,
    caster: Mutex<Option<Caster>>,
    shares: Shares,
    upload_dirs: Mutex<HashMap<String, PathBuf>>,
    uploads: Mutex<HashMap<(String, String), Upload>>,
    beacon: Arc<Mutex<Value>>,
    pairing: Mutex<Option<Pairing>>,
    /// held for a whole pairing attempt: PIN guesses run one at a time
    pair_turn: tokio::sync::Mutex<()>,
    /// `license_get` answer, recomputed at startup, hourly and on `license_load`.
    license: Mutex<Value>,
    max_students: AtomicU32,
}

static CONN_GEN: AtomicU64 = AtomicU64::new(1);
/// Our address on the network the students connect over: the default route can be another card (VPN, second NIC).
static LAN_IP: Mutex<Option<std::net::Ipv4Addr>> = Mutex::new(None);

impl St {
    fn save(&self) -> Res<()> {
        let c = self.cfg.lock().unwrap();
        if let Some(d) = self.cfg_path.parent() {
            std::fs::create_dir_all(d).map_err(er)?;
        }
        sys::write_atomic(&self.cfg_path, &serde_json::to_vec_pretty(&*c).map_err(er)?).map_err(er)
    }
    fn engines(&self) -> Res<&Engines> {
        self.engines.get().ok_or_else(|| "not logged in".into())
    }
    fn room(&self) -> String {
        room_name(&self.cfg.lock().unwrap())
    }
    fn teacher(&self) -> String {
        self.cfg.lock().unwrap()["teacher"].as_str().unwrap_or("").to_string()
    }
    /// Rebuild the beacon from session + config + pairing state (no-op before login).
    fn refresh_beacon(&self) {
        let Some(s) = self.session.lock().unwrap().clone() else { return };
        let b = {
            let c = self.cfg.lock().unwrap();
            net::Beacon {
                lanlab: 2,
                ch: s.channel,
                room: room_name(&c),
                teacher: c["teacher"].as_str().unwrap_or("").into(),
                course: c["course"].as_str().unwrap_or("").into(),
                port: CONTROL_PORT,
                http: HTTP_PORT,
                kid: auth::key_id(&s.key),
                pairing: self.pairing.lock().unwrap().is_some(),
            }
        };
        *self.beacon.lock().unwrap() = serde_json::to_value(b).unwrap_or_default();
    }
    /// Trial state from the config; a MAC that doesn't match this machine ends the trial for good.
    /// Also persists `last_seen = max(last_seen, today)`.
    fn trial_state(&self, machine: &str, today: &str) -> license::TrialState {
        let mut c = self.cfg.lock().unwrap();
        let stored = serde_json::from_value::<license::TrialState>(c["trial"].clone()).ok();
        let mut t = match stored {
            Some(t) if c["trial"]["mac"].as_str() == Some(license::trial_mac(&t, machine).as_str()) => t,
            None if c.get("trial").is_none() => license::TrialState { first_run: today.into(), last_seen: today.into() },
            _ => {
                logln!("trial state does not match this computer: trial ended");
                license::TrialState { first_run: "1970-01-01".into(), last_seen: today.into() }
            }
        };
        if today > t.last_seen.as_str() {
            t.last_seen = today.into();
        }
        let mut v = serde_json::to_value(&t).unwrap_or_default();
        v["mac"] = json!(license::trial_mac(&t, machine));
        if c["trial"] != v {
            c["trial"] = v;
            drop(c);
            self.save().map_err(|e| logln!("saving trial state: {e}")).ok();
        }
        t
    }
    /// Recompute the entitlement from `license.lic` + trial state.
    fn refresh_license(&self) -> Value {
        let machine = license::machine_code();
        let today = license::today();
        let trial = self.trial_state(&machine, &today);
        let lic = std::fs::read_to_string(cfg_dir().join("license.lic"))
            .ok()
            .and_then(|t| license::verify_license(&t, license::vendor_public_key()).map_err(|e| logln!("license.lic: {e:#}")).ok());
        let e = license::entitlement(lic.as_ref(), &machine, &today, &trial);
        self.max_students.store(e.max_students, Ordering::Relaxed);
        let mut v = serde_json::to_value(&e).unwrap_or_default();
        v["expires"] = json!(lic.and_then(|l| l.expires));
        v["machine"] = json!(machine);
        let mut cur = self.license.lock().unwrap();
        if *cur != v {
            logln!("license: {:?}, max {} students", e.mode, e.max_students);
        }
        *cur = v.clone();
        v
    }
    fn targets(&self, ids: &[String]) -> Vec<Out> {
        let c = self.conns.lock().unwrap();
        if ids.is_empty() {
            c.values().map(|c| c.tx.clone()).collect()
        } else {
            ids.iter().filter_map(|i| c.get(i)).map(|c| c.tx.clone()).collect()
        }
    }
}

fn room_name(cfg: &Value) -> String {
    match cfg["room"].as_str().map(str::trim) {
        Some(r) if !r.is_empty() => r.into(),
        _ => default_room(),
    }
}
fn default_room() -> String {
    tr("rs.roomOn", &[("host", &sys::hostname())])
}

fn default_cfg() -> Value {
    let salt = auth::random_key(16);
    json!({
        "salt": salt, "key": auth::new_classroom_key(), "room": "", "channel": 1, "teacher": "Teacher", "course": "English",
        "accounts": [{"name": "admin", "desc": "Administrator", "hash": auth::hash_password(&salt, ""), "perms": "*", "disabled": false}],
        "settings": {}, "layout": {}, "groups": [], "commands": [], "urls": []
    })
}

fn docs_dir(kind: &str) -> PathBuf {
    let base = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|h| PathBuf::from(h).join("Documents"))
        .unwrap_or_else(std::env::temp_dir);
    base.join("LanLab").join(kind)
}

// ---------------- config & login ----------------

#[tauri::command]
fn cfg_get(st: State<St>) -> Value {
    let mut c = st.cfg.lock().unwrap().clone();
    if let Some(a) = c["accounts"].as_array_mut() {
        for x in a {
            x.as_object_mut().map(|o| o.remove("hash"));
        }
    }
    c.as_object_mut().map(|o| {
        o.remove("salt");
        o.remove("key");
    });
    c
}

/// Merge top-level keys (UI-owned settings, layout, groups, ...). Secrets are not writable here.
#[tauri::command]
fn cfg_set(st: State<St>, patch: Value) -> Res<()> {
    {
        let mut c = st.cfg.lock().unwrap();
        for (k, v) in patch.as_object().ok_or("patch must be an object")? {
            if !matches!(k.as_str(), "salt" | "accounts" | "key" | "channel" | "trial") {
                c[k] = v.clone();
            }
        }
    }
    st.refresh_beacon();
    st.save()
}

/// Replace accounts. An entry with `password` gets it hashed; without, it keeps its old hash.
#[tauri::command]
fn accounts_set(st: State<St>, accounts: Vec<Value>) -> Res<()> {
    {
        let mut c = st.cfg.lock().unwrap();
        let salt = c["salt"].as_str().unwrap_or("").to_string();
        let old: HashMap<String, Value> = c["accounts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| Some((a["name"].as_str()?.to_string(), a["hash"].clone())))
            .collect();
        let mut out = vec![];
        for mut a in accounts {
            let name = a["name"].as_str().unwrap_or("").trim().to_string();
            if name.is_empty() {
                return Err(tr("rs.accEmpty", &[]));
            }
            let hash = match a.get("password").and_then(Value::as_str) {
                Some(pw) => json!(auth::hash_password(&salt, pw)),
                None => old.get(&name).cloned().unwrap_or(json!(auth::hash_password(&salt, ""))),
            };
            let o = a.as_object_mut().ok_or("bad account")?;
            o.remove("password");
            o.insert("hash".into(), hash);
            out.push(a);
        }
        if !out.iter().any(|a| a["perms"] == "*" && a["disabled"] != true) {
            return Err(tr("rs.keepAdmin", &[]));
        }
        c["accounts"] = json!(out);
    }
    st.save()
}

#[tauri::command]
async fn login(app: AppHandle, user: String, password: String, course: String, teacher: String) -> Res<Value> {
    let st = app.state::<St>();
    let (perms, key, last) = {
        let mut c = st.cfg.lock().unwrap();
        let salt = c["salt"].as_str().unwrap_or("").to_string();
        let acc = c["accounts"]
            .as_array_mut()
            .and_then(|a| a.iter_mut().find(|a| a["name"] == user.as_str() && a["disabled"] != true))
            .filter(|a| auth::verify_password(&salt, &password, a["hash"].as_str().unwrap_or("")))
            .ok_or_else(|| tr("rs.wrongLogin", &[]))?;
        // old single-SHA-256 hash: upgrade now that we know the password (saved below)
        if !auth::hash_is_current(acc["hash"].as_str().unwrap_or("")) {
            acc["hash"] = json!(auth::hash_password(&salt, &password));
        }
        let acc = acc.clone();
        c["course"] = json!(course);
        c["teacher"] = json!(teacher);
        let last = c["channel"].as_u64().and_then(|n| u8::try_from(n).ok()).filter(|&n| n > 0);
        (acc["perms"].clone(), c["key"].as_str().unwrap_or("").to_string(), last)
    };
    // other teachers in this building: take a channel nobody else is using
    let seen = tauri::async_runtime::spawn_blocking(|| net::listen_beacons(Duration::from_millis(2500))).await.map_err(er)?;
    let seen: Vec<net::Beacon> = seen.into_iter().map(|(_, b)| b).collect();
    let channel = net::pick_free_channel(&seen, &auth::key_id(&key), last);
    st.cfg.lock().unwrap()["channel"] = json!(channel);
    st.save()?;
    *st.session.lock().unwrap() = Some(Session { channel, key });
    logln!("signed in, channel {channel}");
    st.refresh_beacon();
    let ip = net::primary_ip();
    if let Some(e) = st.engines.get() {
        e.audio.set_channel(channel);
        e.vtx.set_channel(channel);
    } else {
        let listener = tokio::net::TcpListener::bind(("0.0.0.0", CONTROL_PORT))
            .await
            .map_err(|e| tr("rs.portBusy", &[("port", &CONTROL_PORT.to_string()), ("error", &e.to_string())]))?;
        let media = net::MediaKey::random();
        let audio = Audio::new(channel, ip, media.clone()).map_err(er)?;
        let vtx = Arc::new(VideoTx::new(channel, ip, media.clone()).map_err(er)?);
        st.engines.set(Engines { audio, vtx, media }).ok();
        net::spawn_beacon(st.beacon.clone(), Default::default());
        let a = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let (s, peer) = match listener.accept().await {
                    Ok(x) => x,
                    Err(e) => {
                        // e.g. out of file handles: keep serving once it passes
                        logln!("accept: {e}");
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    }
                };
                let a = a.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = handle_conn(a, s, peer).await {
                        logln!("student {peer}: {e:#}");
                    }
                });
            }
        });
        tauri::async_runtime::spawn(http_server(st.shares.clone()));
    }
    Ok(json!({"perms": perms, "ip": ip.to_string(), "channel": channel, "defaultRoom": default_room()}))
}

// ---------------- student connections ----------------

async fn handle_conn(app: AppHandle, mut s: tokio::net::TcpStream, peer: SocketAddr) -> anyhow::Result<()> {
    use anyhow::ensure;
    let to = Duration::from_secs(10);
    s.set_nodelay(true)?;
    let hello = tokio::time::timeout(to, net::read_frame(&mut s)).await??.msg;
    if hello["t"] == "pair_hello" {
        return pair_conn(&app, s, hello, peer).await;
    }
    let sess = app.state::<St>().session.lock().unwrap().clone().ok_or_else(|| anyhow::anyhow!("no session"))?;
    ensure!(hello["t"] == "hello", "expected hello");
    // students follow our beacon's channel; an explicit mismatch means a stale client
    ensure!(hello.get("ch").and_then(Value::as_u64).map_or(true, |c| c == sess.channel as u64), "wrong channel");
    let (mut r, mut w) = s.into_split();
    let ns = hello["nonce"].as_str().unwrap_or("");
    let nt = auth::nonce();
    let (teacher, course) = {
        let c = app.state::<St>().cfg.lock().unwrap().clone();
        (c["teacher"].clone(), c["course"].clone())
    };
    let welcome = json!({"t": "welcome", "proof": auth::proof(&sess.key, "T", ns), "nonce": nt,
        "teacher": teacher, "course": course, "http": HTTP_PORT});
    net::write_frame(&mut w, &welcome, &[]).await?;
    let a = tokio::time::timeout(to, net::read_frame(&mut r)).await??.msg;
    ensure!(a["t"] == "auth" && auth::verify(&sess.key, "S", &nt, a["proof"].as_str().unwrap_or("")), "bad classroom key");
    // shortcut: students on two networks at once get media only on the last one's card; send per card if a school needs it
    if let (Ok(SocketAddr::V4(l)), Ok(e)) = (r.as_ref().local_addr(), app.state::<St>().engines()) {
        if !l.ip().is_loopback() && LAN_IP.lock().unwrap().replace(*l.ip()) != Some(*l.ip()) {
            logln!("media goes out via {}", l.ip());
            e.audio.set_iface(*l.ip());
            e.vtx.set_iface(*l.ip());
        }
    }
    let id: String = hello["mid"].as_str().unwrap_or("").chars().filter(char::is_ascii_alphanumeric).take(32).collect();
    ensure!(!id.is_empty(), "missing machine id");
    let (mut r, mut w) = secure::SessionKeys::derive(&sess.key, ns, &nt, secure::Role::Teacher).split(r, w);

    let (tx, mut rx) = mpsc::channel::<(Value, net::Bin)>(512);
    let gen = CONN_GEN.fetch_add(1, Ordering::Relaxed);
    let st = app.state::<St>();
    let mut info = hello.clone();
    info["ip"] = json!(peer.ip().to_string());
    info.as_object_mut().map(|o| o.remove("nonce"));
    let max = st.max_students.load(Ordering::Relaxed) as usize;
    let refused = {
        let mut c = st.conns.lock().unwrap();
        // a reconnect replaces its own slot; only a newcomer beyond the limit is refused
        let full = !c.contains_key(&id) && c.len() >= max;
        if !full {
            c.insert(id.clone(), Conn { tx: tx.clone(), gen, info: info.clone() });
        }
        full
    };
    if refused {
        w.write_frame(&json!({"t": "err", "what": "license", "error": "student limit reached"}), &[]).await.ok();
        app.emit("license_limit", json!({"max": max})).ok();
        // let the frame arrive before the socket closes (unread input would reset it)
        tokio::time::timeout(Duration::from_secs(2), async { while r.read_frame().await.is_ok() {} }).await.ok();
        return Ok(());
    }
    // the student service's admin password follows the teacher's (it starts empty)
    let admin = st.cfg.lock().unwrap()["studentAdmin"].as_str().unwrap_or("").to_string();
    if !admin.is_empty() {
        tx.try_send((json!({"t": "set_admin", "password": admin}), Arc::default())).ok();
    }
    // class audio/video key; resent on `info` because the agent may connect to its service later
    let media_key = st.engines.get().map(|e| json!({"t": "media_key", "key": e.media.hex()}));
    if let Some(m) = &media_key {
        tx.try_send((m.clone(), Arc::default())).ok();
    }
    let key_tx = tx.clone();
    let writer = tauri::async_runtime::spawn(async move {
        while let Some((m, b)) = rx.recv().await {
            if w.write_frame(&m, &b).await.is_err() {
                break;
            }
        }
    });
    let ping = tauri::async_runtime::spawn(async move {
        let empty: net::Bin = Arc::default();
        while tx.send((json!({"t": "ping"}), empty.clone())).await.is_ok() {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    app.emit("student", json!({"ev": "join", "id": id, "info": info})).ok();
    logln!("student {peer} joined ({})", info["os"].as_str().unwrap_or("?"));

    while let Ok(Ok(f)) = tokio::time::timeout(Duration::from_secs(30), r.read_frame()).await {
        if f.msg["t"] == "info" {
            // the student's agent (re)connected to its service: fresh user / display name
            let mut info = f.msg;
            info.as_object_mut().map(|o| {
                o.remove("t");
                o.remove("mid");
            });
            info["ip"] = json!(peer.ip().to_string());
            if let Some(c) = st.conns.lock().unwrap().get_mut(&id).filter(|c| c.gen == gen) {
                if let (Some(all), Some(new)) = (c.info.as_object_mut(), info.as_object()) {
                    all.extend(new.clone());
                }
            }
            app.emit("student", json!({"ev": "info", "id": id, "info": info})).ok();
            if let Some(m) = &media_key {
                key_tx.try_send((m.clone(), Arc::default())).ok();
            }
        } else {
            on_student_msg(&app, &id, f);
        }
    }

    ping.abort();
    writer.abort();
    let mine = {
        let mut c = st.conns.lock().unwrap();
        let mine = c.get(&id).is_some_and(|c| c.gen == gen);
        if mine {
            c.remove(&id);
        }
        mine
    };
    if mine {
        st.uploads.lock().unwrap().retain(|k, _| k.0 != id);
        app.emit("student", json!({"ev": "leave", "id": id})).ok();
        logln!("student {peer} left");
    }
    Ok(())
}

/// First frame was `pair_hello`: PIN pairing while "Add computers" is open.
async fn pair_conn(app: &AppHandle, mut s: tokio::net::TcpStream, hello: Value, peer: SocketAddr) -> anyhow::Result<()> {
    let st = app.state::<St>();
    // one attempt at a time, counted as failed before it runs (an abandoned attempt stays failed)
    let Ok(_turn) = tokio::time::timeout(Duration::from_secs(30), st.pair_turn.lock()).await else {
        net::write_frame(&mut s, &json!({"t": "pair_result", "ok": false, "error": "pairing is busy, try again"}), &[]).await?;
        return Ok(());
    };
    let pin = st.pairing.lock().unwrap().as_mut().map(|p| {
        p.fails += 1;
        p.failed += 1;
        p.pin.clone()
    });
    let sess = st.session.lock().unwrap().clone();
    let (Some(pin), Some(sess)) = (pin, sess) else {
        net::write_frame(&mut s, &json!({"t": "pair_result", "ok": false, "error": "pairing is closed"}), &[]).await?;
        return Ok(());
    };
    let offer = pair::PairResult { key: sess.key, room: st.room(), teacher: st.teacher() };
    let res = pair::pair_teacher(s, hello, &pin, &offer).await;
    let (mut new_pin, mut closed) = (None, false);
    {
        let mut g = st.pairing.lock().unwrap();
        // skipped if the teacher closed or reopened "Add computers" meanwhile
        if let Some(p) = g.as_mut().filter(|p| p.pin == pin) {
            if res.is_ok() {
                p.fails = p.fails.saturating_sub(1);
                p.failed = p.failed.saturating_sub(1);
            } else if p.failed >= MAX_PAIR_FAILS {
                closed = true;
            } else if p.fails >= 3 {
                // 3 failures against one PIN draw a new one
                p.pin = auth::new_pin();
                p.fails = 0;
                new_pin = Some(p.pin.clone());
            }
        }
        if closed {
            g.take();
        }
    }
    if closed {
        logln!("pairing closed after {MAX_PAIR_FAILS} failed attempts");
        st.refresh_beacon();
        app.emit("pairing", json!({"closed": true})).ok();
    }
    if let Some(pin) = new_pin {
        app.emit("pairing", json!({"pin": pin})).ok();
    }
    match res {
        Ok(mut info) => {
            if let Some(o) = info.as_object_mut() {
                o.insert("ip".into(), json!(peer.ip().to_string()));
            }
            app.emit("paired", json!({"info": info})).ok();
            Ok(())
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
fn pairing_open(st: State<St>) -> Res<Value> {
    if st.session.lock().unwrap().is_none() {
        return Err(tr("rs.signInFirst", &[]));
    }
    let pin = auth::new_pin();
    *st.pairing.lock().unwrap() = Some(Pairing { pin: pin.clone(), fails: 0, failed: 0 });
    st.refresh_beacon();
    Ok(json!({"pin": pin, "room": st.room()}))
}

#[tauri::command]
fn pairing_close(st: State<St>) {
    st.pairing.lock().unwrap().take();
    st.refresh_beacon();
}

fn on_student_msg(app: &AppHandle, id: &str, f: net::Frame) {
    let st = app.state::<St>();
    match f.msg["t"].as_str().unwrap_or("") {
        "pong" => {}
        "thumb" => {
            st.thumbs.lock().unwrap().insert(id.to_string(), f.bin);
            app.emit("thumb", id).ok();
        }
        "upload" => {
            if let Err(e) = receive_upload(app, id, &f) {
                app.emit("toast", tr("rs.recvFailed", &[("error", &e.to_string())])).ok();
            }
        }
        // only receive_upload reports finished uploads; a student's own "uploaded" would name any path
        "uploaded" => {}
        _ => {
            app.emit("msg", json!({"id": id, "msg": f.msg})).ok();
        }
    }
}

/// Folder for a student's uploads: the teacher's own name for the PC first (imaged classroom PCs
/// often share one host name), else the student's claim; the connection id keeps classmates apart.
fn upload_folder(nick: &Value, who: &Value, id: &str) -> String {
    let name = nick.as_str().filter(|n| !n.trim().is_empty()).or(who.as_str()).unwrap_or(id);
    format!("{} [{}]", sys::safe_name(name), sys::safe_name(id))
}

/// A file from a student (submitted file, oral exam recording, oral answer...).
fn receive_upload(app: &AppHandle, id: &str, f: &net::Frame) -> anyhow::Result<()> {
    use std::io::Write;
    let st = app.state::<St>();
    let m = &f.msg;
    let kind = sys::safe_name(m["kind"].as_str().unwrap_or("Submitted"));
    let dir = st.upload_dirs.lock().unwrap().get(&kind).cloned().unwrap_or_else(|| docs_dir(&kind));
    let who = upload_folder(&st.cfg.lock().unwrap()["layout"][id]["nick"], &m["who"], id);
    let key = (id.to_string(), m["tid"].as_str().unwrap_or("").to_string());
    let mut ups = st.uploads.lock().unwrap();
    if m["off"].as_u64() == Some(0) {
        if !ups.contains_key(&key) && ups.keys().filter(|k| k.0 == id).count() >= MAX_OPEN_UPLOADS {
            anyhow::bail!("too many uploads at once");
        }
        let path = dir.join(&who).join(sys::safe_name(m["name"].as_str().unwrap_or("file")));
        std::fs::create_dir_all(path.parent().unwrap())?;
        ups.insert(key.clone(), Upload { file: std::fs::File::create(&path)?, written: 0, path });
    }
    let up = ups.get_mut(&key).ok_or_else(|| anyhow::anyhow!("upload chunk without start"))?;
    if up.written + f.bin.len() as u64 > MAX_UPLOAD {
        ups.remove(&key);
        anyhow::bail!("file larger than 2 GB");
    }
    up.file.write_all(&f.bin)?;
    up.written += f.bin.len() as u64;
    if m["last"] == true {
        let path = ups.remove(&key).map(|u| u.path);
        app.emit("msg", json!({"id": id, "msg": {"t": "uploaded", "kind": kind, "path": path, "meta": m["meta"]}})).ok();
    }
    Ok(())
}

// ---------------- sending ----------------

/// Students connected now, as `[{id, info}]`: a reloaded UI missed their `join` events.
#[tauri::command]
fn students(st: State<St>) -> Vec<Value> {
    st.conns.lock().unwrap().iter().map(|(id, c)| json!({"id": id, "info": c.info})).collect()
}

/// `{reached, skipped, warning?}`: a student whose queue is full (or just disconnected) is skipped, not waited for.
#[tauri::command]
fn send(st: State<St>, ids: Vec<String>, msg: Value) -> Res<Value> {
    if !msg["t"].is_string() {
        return Err("message without type".into());
    }
    let empty: net::Bin = Arc::default();
    let t = st.targets(&ids);
    let reached = t.iter().filter(|tx| tx.try_send((msg.clone(), empty.clone())).is_ok()).count();
    let skipped = t.len() - reached;
    if skipped > 0 {
        logln!("{} not delivered to {skipped} of {} students (queue full)", msg["t"], t.len());
        return Ok(json!({"reached": reached, "skipped": skipped, "warning": tr("rs.sendSkipped", &[("n", &skipped.to_string())])}));
    }
    Ok(json!({"reached": reached, "skipped": 0}))
}

/// File chunks leave this many queue slots free for control messages (`send` never waits).
const XFER_HEADROOM: usize = 32;

fn walk(p: &Path, rel: String, out: &mut Vec<(PathBuf, String, u64)>) {
    if p.is_dir() {
        for e in std::fs::read_dir(p).into_iter().flatten().flatten() {
            walk(&e.path(), format!("{rel}/{}", e.file_name().to_string_lossy()), out);
        }
    } else if let Ok(m) = p.metadata() {
        out.push((p.to_path_buf(), rel, m.len()));
    }
}

/// Send files/folders to students' `dest` folder (empty = their default). Progress via "xfer" events.
#[tauri::command]
fn send_files(app: AppHandle, st: State<St>, ids: Vec<String>, paths: Vec<String>, dest: String, open: bool) -> Res<String> {
    let tid = auth::nonce()[..10].to_string();
    let txs = st.targets(&ids);
    let mut files = vec![];
    for p in &paths {
        let p = PathBuf::from(p);
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        walk(&p, name, &mut files);
    }
    let total: u64 = files.iter().map(|f| f.2).sum();
    let t = tid.clone();
    tauri::async_runtime::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut done = 0u64;
        for (abs, rel, size) in files {
            let Ok(mut f) = tokio::fs::File::open(&abs).await else { continue };
            let mut off = 0u64;
            loop {
                let mut buf = vec![0u8; 256 * 1024];
                let n = f.read(&mut buf).await.unwrap_or(0);
                buf.truncate(n);
                let last = n == 0 || off + n as u64 >= size;
                let msg = json!({"t": "file", "tid": t, "rel": rel, "size": size, "off": off, "last": last, "dest": dest, "open": open});
                let bin: net::Bin = Arc::new(buf);
                for tx in &txs {
                    while tx.capacity() < XFER_HEADROOM && !tx.is_closed() {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    tx.send((msg.clone(), bin.clone())).await.ok();
                }
                off += n as u64;
                done += n as u64;
                app.emit("xfer", json!({"tid": t, "done": done, "total": total})).ok();
                if last {
                    break;
                }
            }
        }
        app.emit("xfer", json!({"tid": t, "done": total, "total": total, "finished": true})).ok();
    });
    Ok(tid)
}

// ---------------- audio / video ----------------

#[tauri::command]
fn audio_routes(st: State<St>, listen: Vec<u8>, talk: Vec<u8>) -> Res<()> {
    st.engines()?.audio.set_routes(&listen, &talk);
    Ok(())
}

#[tauri::command]
fn audio_devices() -> Vec<String> {
    Audio::input_devices()
}

#[tauri::command]
fn audio_input(st: State<St>, name: Option<String>) -> Res<()> {
    st.engines()?.audio.set_input(name);
    Ok(())
}

#[tauri::command]
fn audio_gain(st: State<St>, mic: f32, speaker: f32) -> Res<()> {
    st.engines()?.audio.set_gain(mic, speaker);
    Ok(())
}

#[tauri::command]
fn audio_level(st: State<St>) -> f32 {
    st.engines.get().map(|e| e.audio.level()).unwrap_or(0.0)
}

#[tauri::command]
fn rec_start(st: State<St>, path: Option<String>) -> Res<String> {
    let p = path.map(PathBuf::from).unwrap_or_else(|| {
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
        docs_dir("Recordings").join(format!("lesson-{ts}.wav"))
    });
    st.engines()?.audio.record_start(&p).map_err(er)?;
    Ok(p.to_string_lossy().into())
}

#[tauri::command]
fn rec_stop(st: State<St>) -> Res<()> {
    st.engines()?.audio.record_stop().map_err(er)
}

#[tauri::command]
fn cast_start(st: State<St>, group: u8, fps: u32, max_w: u32, quality: u8, monitor: usize) -> Res<()> {
    let vtx = st.engines()?.vtx.clone();
    *st.caster.lock().unwrap() = Some(Caster::start(vtx, group, fps, max_w, quality, monitor));
    Ok(())
}

#[tauri::command]
fn cast_stop(st: State<St>) {
    st.caster.lock().unwrap().take();
}

/// Camera frame (JPEG body) from the UI's getUserMedia canvas; header `group`.
#[tauri::command]
fn push_frame(st: State<St>, request: tauri::ipc::Request) -> Res<()> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("expected raw JPEG body".into()) };
    let g = request.headers().get("group").and_then(|v| v.to_str().ok()?.parse().ok()).unwrap_or(0);
    st.engines()?.vtx.send(g, data);
    Ok(())
}

// ---------------- media http ----------------

async fn http_server(shares: Shares) {
    use axum::{extract, http, response::IntoResponse, routing::get};
    use tower::ServiceExt;
    async fn serve(
        extract::State(sh): extract::State<Shares>,
        extract::Path((tok, _name)): extract::Path<(String, String)>,
        req: extract::Request,
    ) -> axum::response::Response {
        let Some(p) = sh.lock().unwrap().get(&tok).cloned() else { return http::StatusCode::NOT_FOUND.into_response() };
        let mut r = match tower_http::services::ServeFile::new(p).oneshot(req).await {
            Ok(r) => r.map(axum::body::Body::new).into_response(),
            Err(e) => match e {},
        };
        r.headers_mut().insert(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, http::HeaderValue::from_static("*"));
        r
    }
    let app = axum::Router::new().route("/f/{token}/{*name}", get(serve)).with_state(shares);
    match tokio::net::TcpListener::bind(("0.0.0.0", HTTP_PORT)).await {
        Ok(l) => {
            axum::serve(l, app).await.ok();
        }
        Err(e) => logln!("http port {HTTP_PORT}: {e}"),
    }
}

fn pct(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// Publish a local file; returns its path on the media server ("/f/<token>/<name>").
#[tauri::command]
fn share(st: State<St>, path: String) -> Res<String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err(format!("not a file: {path}"));
    }
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut sh = st.shares.lock().unwrap();
    let tok = sh.iter().find(|(_, v)| **v == p).map(|(k, _)| k.clone()).unwrap_or_else(|| auth::nonce()[..12].to_string());
    sh.insert(tok.clone(), p);
    Ok(format!("/f/{tok}/{}", pct(&name)))
}

// ---------------- licensing ----------------

#[tauri::command]
fn license_get(st: State<St>) -> Value {
    st.license.lock().unwrap().clone()
}

/// Verify a `.lic` for this computer, then keep a copy as `license.lic` in the config dir.
#[tauri::command]
fn license_load(app: AppHandle, st: State<St>, path: String) -> Res<Value> {
    let text = std::fs::read_to_string(&path).map_err(er)?;
    let lic = license::verify_license(&text, license::vendor_public_key()).map_err(|e| tr("rs.badLicense", &[("error", &e.to_string())]))?;
    let machine = license::machine_code();
    if !lic.machine.eq_ignore_ascii_case(&machine) {
        return Err(tr("rs.wrongMachine", &[("lic", &lic.machine), ("machine", &machine)]));
    }
    std::fs::create_dir_all(cfg_dir()).map_err(er)?;
    sys::write_atomic(&cfg_dir().join("license.lic"), text.as_bytes()).map_err(er)?;
    let v = st.refresh_license();
    app.emit("license", &v).ok();
    Ok(v)
}

// ---------------- updates ----------------

fn fetch_json(url: &str) -> anyhow::Result<Value> {
    let v: Value = serde_json::from_str(&ureq::get(url).timeout(Duration::from_secs(20)).call()?.into_string()?)?;
    anyhow::ensure!(v["version"].is_string(), "no version in {url}");
    Ok(v)
}

/// Last path segment of a download URL, safe as a local file name.
fn url_file(url: &str) -> String {
    sys::safe_name(url.split(['?', '#']).next().unwrap_or("").rsplit('/').next().unwrap_or("").replace("%20", " ").as_str())
}

/// Fetch `latest.json`; adds `current` (this app's version).
#[tauri::command]
async fn update_check(url: String) -> Res<Value> {
    let mut v = tauri::async_runtime::spawn_blocking(move || fetch_json(&url)).await.map_err(er)?.map_err(er)?;
    v["current"] = json!(labcore::VERSION);
    Ok(v)
}

/// Download the student installers + `.sig`s named in `latest.json` into Documents/LanLab/Updates
/// (each checked against the vendor key), and keep that `latest.json` beside them.
#[tauri::command]
async fn update_download(url: String) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<Value> {
        let latest = fetch_json(&url)?;
        let ver = latest["version"].as_str().unwrap_or("");
        let dir = docs_dir("Updates");
        std::fs::create_dir_all(&dir)?;
        for key in ["student-windows", "student-linux"] {
            let Some(u) = latest["files"][key].as_str() else { continue };
            let name = url_file(u);
            let (path, sig) = (dir.join(&name), dir.join(format!("{name}.sig")));
            sys::download(u, &path, |_, _| {})?;
            sys::download(&format!("{u}.sig"), &sig, |_, _| {})?;
            if !license::verify_file(&std::fs::read(&path)?, ver, std::fs::read_to_string(&sig)?.trim(), license::vendor_public_key()) {
                std::fs::remove_file(&path).ok();
                std::fs::remove_file(&sig).ok();
                anyhow::bail!("{name}: bad signature, not saved");
            }
        }
        std::fs::write(dir.join("latest.json"), serde_json::to_vec_pretty(&latest)?)?;
        Ok(json!({"version": latest["version"], "dir": dir}))
    })
    .await
    .map_err(er)?
    .map_err(er)
}

/// Student packages already in Documents/LanLab/Updates: `{version, windows?, linux?: {path, name, sig}}` or null.
#[tauri::command]
fn update_local() -> Value {
    let dir = docs_dir("Updates");
    let Some(latest) = std::fs::read(dir.join("latest.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else {
        return Value::Null;
    };
    let mut out = json!({"version": latest["version"]});
    for (key, os) in [("student-windows", "windows"), ("student-linux", "linux")] {
        let Some(u) = latest["files"][key].as_str() else { continue };
        let name = url_file(u);
        let path = dir.join(&name);
        if let (true, Ok(sig)) = (path.is_file(), std::fs::read_to_string(dir.join(format!("{name}.sig")))) {
            out[os] = json!({"path": path, "name": name, "sig": sig.trim()});
        }
    }
    out
}

// ---------------- support ----------------

/// Network test: tell the students, then send the numbered packets to this room's class groups.
#[tauri::command]
fn nettest(app: AppHandle, st: State<St>, ids: Vec<String>, count: u32, ms: u64) -> Res<String> {
    let ch = st.session.lock().unwrap().as_ref().ok_or_else(|| tr("rs.signInFirst", &[]))?.channel;
    let (count, ms) = (count.clamp(1, 10_000), ms.clamp(1, 1000));
    let id = nettest::new_id();
    send(st, ids, json!({"t": "nettest", "id": id, "count": count, "ms": ms}))?;
    let tid = id.clone();
    std::thread::spawn(move || {
        // give students time to join the groups
        std::thread::sleep(Duration::from_millis(500));
        if let Err(e) = nettest::send(ch, LAN_IP.lock().unwrap().unwrap_or_else(net::primary_ip), &tid, count, ms) {
            logln!("network test: {e}");
            app.emit("toast", tr("rs.nettestFailed", &[("error", &e.to_string())])).ok();
        }
    });
    Ok(id)
}

/// "Export diagnostics": zip with the log, redacted config, versions, network and an anonymous
/// student summary. `os` = OS of each online student (the UI knows them; no names or hosts).
#[tauri::command]
async fn diag_export(app: AppHandle, path: String, os: Vec<String>) -> Res<()> {
    let st = app.state::<St>();
    let mut cfg = diag::redact_config(&st.cfg.lock().unwrap());
    // seat nicknames are student names
    for v in cfg["layout"].as_object_mut().into_iter().flat_map(|l| l.values_mut()) {
        v.as_object_mut().map(|o| o.remove("nick"));
    }
    let versions = format!(
        "LanLab Teacher {}\nOS: {}\nWebView: {}\n",
        labcore::VERSION,
        sys::os_name(),
        tauri::webview_version().unwrap_or_else(|e| format!("unknown ({e})"))
    );
    let channel = st.session.lock().unwrap().as_ref().map(|s| s.channel.to_string()).unwrap_or_else(|| "not signed in".into());
    let mut network = format!("primary address: {}\nchannel: {channel}\ninterfaces:\n", net::primary_ip());
    for (ip, mask) in net::lan_ipv4s() {
        network += &format!("  {ip} / {mask}\n");
    }
    let seen = tauri::async_runtime::spawn_blocking(|| net::listen_beacons(Duration::from_millis(2500))).await.map_err(er)?;
    network += &format!("beacons seen in 2.5 s: {}\n", seen.len());
    for (ip, b) in seen {
        network += &format!("  {ip} channel {} room {:?} kid {} pairing {}\n", b.ch, b.room, b.kid, b.pairing);
    }
    let mut by_os = std::collections::BTreeMap::<String, usize>::new();
    for o in &os {
        *by_os.entry(o.clone()).or_default() += 1;
    }
    let mut students = format!("online: {}\nconnections: {}\nOS:\n", os.len(), st.conns.lock().unwrap().len());
    for (o, n) in by_os {
        students += &format!("  {n} x {o}\n");
    }
    let files = [
        ("teacher.log", diag::log_tail(&cfg_dir().join("teacher.log"), 5 << 20)),
        ("config.json", serde_json::to_vec_pretty(&cfg).map_err(er)?),
        ("versions.txt", versions.into_bytes()),
        ("network.txt", network.into_bytes()),
        ("students.txt", students.into_bytes()),
    ];
    diag::write_zip(Path::new(&path), &files).map_err(er)
}

// ---------------- misc ----------------

#[tauri::command]
fn local_ip() -> String {
    net::primary_ip().to_string()
}

#[tauri::command]
fn wol(macs: Vec<String>) -> Res<()> {
    for m in macs {
        sys::wake_on_lan(&m).map_err(er)?;
    }
    Ok(())
}

#[tauri::command]
fn read_text(path: String) -> Res<String> {
    let p = Path::new(&path);
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("docx")) {
        return sys::docx_text(p).map_err(er);
    }
    std::fs::read(p).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(er)
}

#[tauri::command]
fn write_text(path: String, text: String) -> Res<()> {
    let p = Path::new(&path);
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(er)?;
    }
    std::fs::write(p, text).map_err(er)
}

/// Raw body write (screen recordings); header `path` is percent-encoded.
#[tauri::command]
fn write_blob(request: tauri::ipc::Request) -> Res<()> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("expected raw body".into()) };
    let enc = request.headers().get("path").and_then(|v| v.to_str().ok()).ok_or("missing path")?;
    let mut bytes = vec![];
    let b = enc.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            bytes.push(u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).map_err(er)?, 16).map_err(er)?);
            i += 3;
        } else {
            bytes.push(b[i]);
            i += 1;
        }
    }
    let path = PathBuf::from(String::from_utf8(bytes).map_err(er)?);
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(er)?;
    }
    std::fs::write(path, data).map_err(er)
}

#[tauri::command]
fn list_dir(path: String) -> Res<Vec<Value>> {
    let mut v: Vec<Value> = std::fs::read_dir(&path)
        .map_err(er)?
        .flatten()
        .map(|e| {
            let m = e.metadata().ok();
            json!({"name": e.file_name().to_string_lossy(), "path": e.path(), "dir": m.as_ref().is_some_and(|m| m.is_dir()),
                   "size": m.as_ref().map(|m| m.len()).unwrap_or(0)})
        })
        .collect();
    v.sort_by_key(|x| x["name"].as_str().unwrap_or("").to_lowercase());
    Ok(v)
}

#[tauri::command]
fn open_path(path: String) -> Res<()> {
    sys::open(&path).map_err(er)
}

/// Show a file in its folder (Explorer with it selected) without running it; for files students sent.
#[tauri::command]
fn reveal_path(path: String) -> Res<()> {
    sys::reveal(&path).map_err(er)
}

#[tauri::command]
fn default_dir(kind: String) -> String {
    let d = docs_dir(&sys::safe_name(&kind));
    std::fs::create_dir_all(&d).ok();
    d.to_string_lossy().into()
}

#[tauri::command]
fn set_upload_dir(st: State<St>, kind: String, dir: String) {
    st.upload_dirs.lock().unwrap().insert(sys::safe_name(&kind), PathBuf::from(dir));
}

/// Capture the teacher's screen for the ePointer background (served at lab://localhost/shot).
#[tauri::command]
async fn screenshot(app: AppHandle) -> Res<()> {
    let j = tauri::async_runtime::spawn_blocking(|| labcore::video::screenshot_jpeg(0, 3840, 85)).await.map_err(er)?.map_err(er)?;
    *app.state::<St>().shot.lock().unwrap() = j;
    Ok(())
}

#[tauri::command]
fn monitors() -> usize {
    labcore::video::monitor_count()
}

#[derive(serde::Deserialize)]
struct WinOpts {
    label: String,
    url: String,
    title: String,
    #[serde(default)]
    full: bool,
    #[serde(default)]
    transparent: bool,
    #[serde(default)]
    top: bool,
    #[serde(default = "yes")]
    decorations: bool,
    #[serde(default)]
    width: Option<f64>,
    #[serde(default)]
    height: Option<f64>,
}
fn yes() -> bool {
    true
}

#[tauri::command]
async fn open_window(app: AppHandle, o: WinOpts) -> Res<()> {
    if let Some(w) = app.get_webview_window(&o.label) {
        w.show().ok();
        w.set_focus().ok();
        return Ok(());
    }
    let b = WebviewWindowBuilder::new(&app, &o.label, WebviewUrl::App(o.url.into()))
        .title(o.title)
        .inner_size(o.width.unwrap_or(1200.0), o.height.unwrap_or(800.0))
        .fullscreen(o.full)
        .always_on_top(o.top)
        .decorations(o.decorations)
        .center()
        .transparent(o.transparent);
    b.build().map_err(er)?;
    Ok(())
}

fn main() {
    let cfg_path = cfg_dir().join("teacher.json");
    diag::init_log(&cfg_dir().join("teacher.log"), 5 << 20);
    logln!("LanLab Teacher {} starting", labcore::VERSION);
    let mut cfg: Value = sys::load_json(&cfg_path).unwrap_or_else(default_cfg);
    // stage-1 migration: short pre-encryption keys are replaced (students pair again)
    if cfg["key"].as_str().map_or(true, |k| k.len() < 64) {
        cfg["key"] = json!(auth::new_classroom_key());
    }
    if !cfg["room"].is_string() {
        cfg["room"] = json!("");
    }
    // pushed to every student service on join as its administrator password
    if cfg["studentAdmin"].as_str().map_or(true, str::is_empty) {
        cfg["studentAdmin"] = json!(auth::random_key(12));
    }
    let st = St {
        cfg: Mutex::new(cfg),
        cfg_path,
        session: Mutex::new(None),
        engines: OnceLock::new(),
        conns: Mutex::default(),
        thumbs: Mutex::default(),
        shot: Mutex::default(),
        caster: Mutex::default(),
        shares: Shares::default(),
        upload_dirs: Mutex::default(),
        uploads: Mutex::default(),
        beacon: Arc::new(Mutex::new(json!({}))),
        pairing: Mutex::default(),
        pair_turn: tokio::sync::Mutex::new(()),
        license: Mutex::new(Value::Null),
        max_students: AtomicU32::new(0),
    };
    st.save().ok();
    st.refresh_license();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(st)
        .register_uri_scheme_protocol("lab", |ctx, req| {
            let st = ctx.app_handle().state::<St>();
            let path = req.uri().path().trim_start_matches('/');
            let body = match path.split_once('/') {
                Some(("thumb", id)) => st.thumbs.lock().unwrap().get(id).cloned(),
                _ if path == "shot" => Some(st.shot.lock().unwrap().clone()),
                _ => None,
            };
            let b = tauri::http::Response::builder().header("Cache-Control", "no-store").header("Access-Control-Allow-Origin", "*");
            match body {
                Some(j) if !j.is_empty() => b.header("Content-Type", "image/jpeg").body(j),
                _ => b.status(404).body(vec![]),
            }
            .unwrap()
        })
        .setup(|app| {
            let a = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(3600));
                let v = a.state::<St>().refresh_license();
                a.emit("license", v).ok();
            });
            Ok(())
        })
        .on_window_event(|w, ev| {
            if w.label() == "main" && matches!(ev, tauri::WindowEvent::Destroyed) {
                w.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_lang, cfg_get, cfg_set, accounts_set, login, send, send_files, audio_routes, audio_devices, audio_input, audio_gain,
            audio_level, rec_start, rec_stop, cast_start, cast_stop, push_frame, share, local_ip, wol, read_text,
            write_text, write_blob, list_dir, open_path, reveal_path, default_dir, set_upload_dir, screenshot, monitors, open_window,
            pairing_open, pairing_close, students, nettest, diag_export, license_get, license_load, update_check, update_download,
            update_local
        ])
        .run(tauri::generate_context!())
        .expect("error while running LanLab Teacher");
}

fn cfg_dir() -> PathBuf {
    dirs_config().join("LanLabTeacher")
}

/// Per-user config folder without pulling in a crate.
fn dirs_config() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(unix)]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")));
    base.unwrap_or_else(std::env::temp_dir)
}

#[cfg(test)]
mod tests;
