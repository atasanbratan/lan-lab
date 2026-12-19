//! LanLab student service: owns the classroom key and the (encrypted) teacher connection,
//! runs privileged commands, and relays everything else to the per-user agent over local IPC.

use anyhow::{anyhow, bail, ensure, Result};
use labcore::{auth, license, net, pair, secure, sys, CONTROL_PORT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::task::AbortHandle;

pub const SERVICE_NAME: &str = "LanLabStudent";
const IPC_BASE_PORT: u16 = 47830;

// ---------------- logging ----------------

const LOG_MAX: u64 = 1 << 20;
/// Bytes of the log returned to the agent for a diagnostics export.
const DIAG_LOG_BYTES: usize = 2 << 20;

/// stderr + `studentd.log` in the config dir (rotated to `studentd.log.1` at 1 MB).
pub fn log(line: &str) {
    labcore::diag::log(line)
}
macro_rules! logln { ($($a:tt)*) => { $crate::log(&format!($($a)*)) } }

#[cfg(windows)]
mod win;
#[cfg(test)]
mod tests;

// ---------------- config ----------------

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Cfg {
    key: String,
    room: String,
    teacher: String,
    name: String,
    salt: String,
    admin: String,
    allow_commands: bool,
    /// UI language of this PC ("en" / "ru"); empty = follow the OS
    lang: String,
}

impl Default for Cfg {
    fn default() -> Self {
        let salt = auth::random_key(16);
        Cfg {
            key: String::new(),
            room: String::new(),
            teacher: String::new(),
            name: String::new(),
            admin: auth::hash_password(&salt, ""),
            salt,
            allow_commands: true,
            lang: String::new(),
        }
    }
}

fn config_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("LANLAB_STUDENTD_DIR") {
        return PathBuf::from(d);
    }
    #[cfg(windows)]
    return PathBuf::from(std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into())).join("LanLab");
    #[cfg(unix)]
    return PathBuf::from("/var/lib/lanlab");
}

/// Create the config dir; the default (non-override) dir is locked down to admins/root.
fn prepare_dir(dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    if std::env::var_os("LANLAB_STUDENTD_DIR").is_none() {
        #[cfg(windows)]
        win::restrict_dir(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

pub fn profile() -> u16 {
    std::env::var("LANLAB_PROFILE").ok().and_then(|p| p.trim().parse().ok()).filter(|n| *n <= 20).unwrap_or(0)
}

// ---------------- service state ----------------

type Out = (Value, Vec<u8>);

struct Agent {
    gen: u64,
    tx: mpsc::Sender<Out>,
    task: AbortHandle,
}

pub struct Svc {
    cfg_path: PathBuf,
    cfg: Mutex<Cfg>,
    /// `{name, course, ip, http, ch}` of the connected teacher, or null.
    teacher: Mutex<Value>,
    to_teacher: Mutex<Option<mpsc::Sender<Out>>>,
    agent: Mutex<Option<Agent>>,
    /// `{user, local}` from the agent's `svc_hello`.
    agent_info: Mutex<Value>,
    /// Local address of the current teacher connection (fallback for `local`).
    local: Mutex<String>,
    /// Bumped to drop the current teacher session (pair / unpair).
    kick: watch::Sender<u64>,
}

impl Svc {
    fn save(&self) -> Result<()> {
        let data = serde_json::to_vec_pretty(&*self.cfg.lock().unwrap())?;
        Ok(sys::write_atomic(&self.cfg_path, &data)?)
    }
    /// Use `check_admin` for passwords from the agent (throttled); this one is the bare check.
    /// A correct password stored in the old hash format is re-hashed.
    fn admin_ok(&self, pw: &str) -> bool {
        {
            let mut c = self.cfg.lock().unwrap();
            if !auth::verify_password(&c.salt, pw, &c.admin) {
                return false;
            }
            if auth::hash_is_current(&c.admin) {
                return true;
            }
            c.admin = auth::hash_password(&c.salt, pw);
        }
        self.save().map_err(|e| logln!("saving re-hashed admin password: {e:#}")).ok();
        true
    }
    fn name(&self) -> String {
        let n = self.cfg.lock().unwrap().name.trim().to_string();
        if n.is_empty() {
            sys::hostname()
        } else {
            n
        }
    }
    fn agent_user(&self) -> String {
        self.agent_info.lock().unwrap()["user"].as_str().unwrap_or("").to_string()
    }
    fn state(&self) -> Value {
        let c = self.cfg.lock().unwrap().clone();
        let t = self.teacher.lock().unwrap().clone();
        json!({"paired": !c.key.is_empty(), "room": c.room, "teacherName": c.teacher, "connected": !t.is_null(),
               "teacher": t, "name": self.name(), "host": sys::hostname(), "allowCommands": c.allow_commands,
               "lang": c.lang, "version": labcore::VERSION})
    }
    /// Fields of `hello` / `info` describing this computer.
    fn info(&self) -> Value {
        let a = self.agent_info.lock().unwrap().clone();
        let local = a["local"].as_str().filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| self.local.lock().unwrap().clone());
        json!({"mid": sys::machine_id(), "name": self.name(), "host": sys::hostname(), "user": self.agent_user(),
               "os": sys::os_name(), "macs": sys::macs(), "ver": labcore::VERSION, "local": local})
    }
    fn agent_tx(&self) -> Option<mpsc::Sender<Out>> {
        self.agent.lock().unwrap().as_ref().map(|a| a.tx.clone())
    }
    fn teacher_tx(&self) -> Option<mpsc::Sender<Out>> {
        self.to_teacher.lock().unwrap().clone()
    }
    fn push_state(&self) {
        if let Some(tx) = self.agent_tx() {
            tx.try_send((json!({"t": "svc_state", "state": self.state()}), vec![])).ok();
        }
    }
    fn send_teacher(&self, msg: Value) {
        if let Some(tx) = self.teacher_tx() {
            tx.try_send((msg, vec![])).ok();
        }
    }
    fn send_info(&self) {
        let mut i = self.info();
        i["t"] = json!("info");
        self.send_teacher(i);
    }
    fn unpair(&self) -> Result<()> {
        {
            let mut c = self.cfg.lock().unwrap();
            c.key.clear();
            c.room.clear();
            c.teacher.clear();
        }
        self.save()?;
        self.kick.send_modify(|n| *n += 1);
        self.push_state();
        Ok(())
    }
}

// ---------------- device control ----------------

/// Device restrictions hold only while a teacher runs the class (the teacher sends them again on join). The marker
/// says this service set them, so a reset never undoes a policy the PC's own admin set.
fn device_marker() -> PathBuf {
    config_dir().join("device-policy")
}

fn set_devices(usb: &str, no_exec: bool, cdrom: bool) -> Result<()> {
    let restricted = usb != "allow" || no_exec || !cdrom;
    if restricted {
        // marked first: a policy applied halfway is still undone later
        std::fs::write(device_marker(), b"")?;
    }
    sys::device_policy(usb, no_exec, cdrom)?;
    if !restricted {
        std::fs::remove_file(device_marker()).ok();
    }
    Ok(())
}

/// Lift the restrictions this service set: when the class ends, at service start, on uninstall.
fn reset_devices() {
    if !device_marker().exists() {
        return;
    }
    match set_devices("allow", false, true) {
        Ok(()) => logln!("device restrictions lifted"),
        Err(e) => logln!("lifting device restrictions: {e:#}"),
    }
}

// ---------------- teacher connection ----------------

async fn teacher_loop(svc: Arc<Svc>) {
    let mut kick = svc.kick.subscribe();
    // anyone can repeat our teacher's kid in a beacon: try every match, the last good address first
    let mut last_ip: Option<Ipv4Addr> = None;
    loop {
        let key = svc.cfg.lock().unwrap().key.clone();
        if key.is_empty() {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                _ = kick.changed() => {}
            }
            continue;
        }
        let kid = auth::key_id(&key);
        let seen = tokio::task::spawn_blocking(|| net::listen_beacons(Duration::from_secs(3))).await.unwrap_or_default();
        let mut cands: Vec<_> = seen.into_iter().filter(|(_, b)| b.kid == kid).collect();
        cands.sort_by_key(|(ip, _)| Some(*ip) != last_ip);
        kick.borrow_and_update();
        for (ip, b) in cands {
            match session(&svc, ip, &b, &key, &mut kick).await {
                Ok(()) => logln!("teacher session closed"),
                Err(e) => logln!("teacher session {ip}: {e:#}"),
            }
            tokio::task::spawn_blocking(reset_devices).await.ok();
            // set only once the teacher proved the classroom key
            let authed = svc.to_teacher.lock().unwrap().take().is_some();
            *svc.teacher.lock().unwrap() = Value::Null;
            svc.push_state();
            if authed {
                last_ip = Some(ip);
                break;
            }
            if kick.has_changed().unwrap_or(true) {
                break;
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(2)) => {}
            _ = kick.changed() => {}
        }
    }
}

async fn session(svc: &Arc<Svc>, ip: Ipv4Addr, b: &net::Beacon, key: &str, kick: &mut watch::Receiver<u64>) -> Result<()> {
    let port = if b.port == 0 { CONTROL_PORT } else { b.port };
    let s = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect((ip, port))).await??;
    s.set_nodelay(true)?;
    *svc.local.lock().unwrap() = s.local_addr()?.ip().to_string();
    let (mut r, mut w) = s.into_split();
    let ns = auth::nonce();
    let mut hello = svc.info();
    hello["t"] = json!("hello");
    hello["ch"] = json!(b.ch);
    hello["nonce"] = json!(ns);
    net::write_frame(&mut w, &hello, &[]).await?;
    let wel = tokio::time::timeout(Duration::from_secs(10), net::read_frame(&mut r)).await??.msg;
    ensure!(
        wel["t"] == "welcome" && auth::verify(key, "T", &ns, wel["proof"].as_str().unwrap_or("")),
        "teacher rejected: wrong classroom key?"
    );
    let nt = wel["nonce"].as_str().unwrap_or("").to_string();
    net::write_frame(&mut w, &json!({"t": "auth", "proof": auth::proof(key, "S", &nt)}), &[]).await?;

    let (mut sr, mut sw) = secure::SessionKeys::derive(key, &ns, &nt, secure::Role::Student).split(r, w);
    let (tx, mut rx) = mpsc::channel::<Out>(256);
    let writer = tokio::spawn(async move {
        while let Some((m, bin)) = rx.recv().await {
            if sw.write_frame(&m, &bin).await.is_err() {
                break;
            }
        }
    });
    *svc.to_teacher.lock().unwrap() = Some(tx);
    *svc.teacher.lock().unwrap() = json!({"name": wel["teacher"], "course": wel["course"], "ip": ip.to_string(), "http": wel["http"], "ch": b.ch});
    svc.push_state();
    logln!("connected to teacher {ip}:{port} (room {:?}, channel {})", b.room, b.ch);
    let res = loop {
        tokio::select! {
            _ = kick.changed() => break Ok(()),
            f = tokio::time::timeout(Duration::from_secs(20), sr.read_frame()) => match f {
                Ok(Ok(f)) => on_teacher(svc, f).await,
                Ok(Err(e)) => break Err(e),
                Err(_) => break Err(anyhow!("teacher stopped responding")),
            }
        }
    };
    writer.abort();
    res
}

/// Frames from the teacher: privileged types run here, the rest goes to the agent.
async fn on_teacher(svc: &Arc<Svc>, f: net::Frame) {
    let m = &f.msg;
    let t = m["t"].as_str().unwrap_or("").to_string();
    let s = |k: &str| m[k].as_str().unwrap_or("").to_string();
    let r: Result<bool> = (|| {
        Ok(match t.as_str() {
            "ping" => {
                svc.send_teacher(json!({"t": "pong"}));
                false
            }
            "device" => {
                set_devices(&s("usb"), m["noexec"] == true, m["cdrom"] != false)?;
                false
            }
            "time" => {
                // never fall back to epoch 0 on a malformed message
                let ms = m["ms"].as_i64().filter(|ms| *ms > 1_577_836_800_000).ok_or_else(|| anyhow!("bad time"))?;
                sys::set_time(ms)?;
                false
            }
            "power" => {
                let (a, force, delay, user) = (s("action"), m["force"] == true, m["delay"].as_u64().unwrap_or(0), svc.agent_user());
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(delay));
                    if let Err(e) = power(&a, force, &user) {
                        logln!("power {a}: {e:#}");
                    }
                });
                false
            }
            "power_timeouts" => {
                power_timeouts(svc, m["monitorOff"].as_u64().unwrap_or(0) as u32, m["standby"].as_u64().unwrap_or(0) as u32)?;
                false
            }
            "update" => {
                tokio::spawn(update(svc.clone(), m.clone()));
                false
            }
            "command" | "run" if !svc.cfg.lock().unwrap().allow_commands => bail!("disabled on this computer"),
            "set_admin" => {
                // the teacher sends it on every join: only write the config when it changes
                let changed = {
                    let mut c = svc.cfg.lock().unwrap();
                    let pw = s("password");
                    let same = auth::hash_is_current(&c.admin) && auth::verify_password(&c.salt, &pw, &c.admin);
                    if !same {
                        c.admin = auth::hash_password(&c.salt, &pw);
                    }
                    !same
                };
                if changed {
                    svc.save()?;
                }
                false // carries the password in clear: never hand it to the agent (runs as the student)
            }
            _ => true,
        })
    })();
    // the remote-settings dialog bundles power timeouts with user-level settings
    if t == "settings" {
        if let (Some(a), Some(b)) = (m["monitorOff"].as_u64(), m["standby"].as_u64()) {
            if let Err(e) = power_timeouts(svc, a as u32, b as u32) {
                svc.send_teacher(json!({"t": "err", "what": t, "error": e.to_string()}));
            }
        }
    }
    match r {
        Ok(true) => {
            if let Some(tx) = svc.agent_tx() {
                tx.send((f.msg.clone(), f.bin)).await.ok();
            }
        }
        Ok(false) => {}
        Err(e) => svc.send_teacher(json!({"t": "err", "what": t, "error": e.to_string()})),
    }
    if t == "uninstall" {
        logln!("teacher removed this computer from the classroom");
        svc.unpair().map_err(|e| logln!("unpair: {e:#}")).ok();
    }
}

// ---------------- signed updates ----------------

/// "x.y.z" (leading v, -pre / +build ignored) as comparable numbers.
fn version(v: &str) -> Vec<u64> {
    let core = v.trim().trim_start_matches('v').split(['-', '+']).next().unwrap_or("");
    let mut p: Vec<u64> = core.split('.').map(|x| x.parse().unwrap_or(0)).collect();
    p.resize(p.len().max(3), 0);
    p
}

/// `update` from the teacher: download the package from the teacher's media server, check the vendor
/// signature and that it is newer, then install it detached. Replies `update_r`.
async fn update(svc: Arc<Svc>, m: Value) {
    // one update at a time: they share the download dir and file
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _turn = TURN.lock().await;
    let teacher = svc.teacher.lock().unwrap().clone();
    let dir = svc.cfg_path.with_file_name("updates");
    let r = tokio::task::spawn_blocking(move || do_update(&teacher, &m, &dir)).await.unwrap_or_else(|e| Err(anyhow!("{e}")));
    let reply = match r {
        Ok(true) => json!({"t": "update_r", "ok": true, "dryRun": true}),
        Ok(false) => json!({"t": "update_r", "ok": true}),
        Err(e) => {
            logln!("update refused: {e:#}");
            json!({"t": "update_r", "ok": false, "error": e.to_string()})
        }
    };
    svc.send_teacher(reply);
}

/// Ok(true) = dry run (verified only).
fn do_update(teacher: &Value, m: &Value, dir: &Path) -> Result<bool> {
    let ver = m["version"].as_str().unwrap_or("");
    ensure!(version(ver) > version(labcore::VERSION), "version {ver} is not newer than the installed {}", labcore::VERSION);
    let name = sys::safe_name(m["name"].as_str().unwrap_or(""));
    let url = m["url"].as_str().unwrap_or("");
    let url = if url.starts_with("http://") || url.starts_with("https://") {
        url.to_string()
    } else {
        ensure!(url.starts_with('/') && teacher["ip"].is_string(), "no teacher download address");
        format!("http://{}:{}{url}", teacher["ip"].as_str().unwrap_or(""), teacher["http"].as_u64().unwrap_or(labcore::HTTP_PORT as u64))
    };
    // inside the service's admin-only config dir, so nobody can swap the file between check and install
    std::fs::remove_dir_all(dir).ok();
    std::fs::create_dir_all(dir)?;
    let path = dir.join(&name);
    sys::download(&url, &path, |_, _| {})?;
    // the signature covers the version too, so an old package can't be relabelled as newer
    if !license::verify_file(&std::fs::read(&path)?, ver, m["sig"].as_str().unwrap_or("").trim(), license::vendor_public_key()) {
        std::fs::remove_file(&path).ok();
        bail!("bad signature: {name} is not signed by the LanLab vendor");
    }
    if std::env::var("LANLAB_UPDATE_DRYRUN").as_deref() == Ok("1") {
        logln!("update {ver} verified (dry run, not installed)");
        std::fs::remove_file(&path).ok();
        return Ok(true);
    }
    logln!("installing update {ver} from {name}");
    install(&path)?;
    Ok(false)
}

/// Start the installer so that it outlives this service (the installer stops and restarts it).
fn install(path: &Path) -> Result<()> {
    use std::process::{Command, Stdio};
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x8;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        let run = |flags| Command::new(path).arg("/S").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(flags).spawn();
        // breakaway is refused inside a job that forbids it: then start it plainly
        run(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB)
            .or_else(|_| run(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP))
            .map_err(|e| anyhow!("cannot start the installer: {e}"))?;
    }
    #[cfg(unix)]
    {
        let script = r#"DEBIAN_FRONTEND=noninteractive apt-get install -y "$1" || dpkg -i "$1""#;
        let p = path.to_string_lossy().to_string();
        if Path::new("/run/systemd/system").exists() {
            // own transient unit: stopping lanlab-studentd.service during the upgrade kills its whole cgroup
            let unit = format!("lanlab-update-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs());
            sys::run("systemd-run", &["--collect", "--unit", &unit, "sh", "-c", script, "sh", &p])?;
        } else {
            Command::new("setsid")
                .args(["sh", "-c", script, "sh", &p])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| anyhow!("cannot start the installer: {e}"))?;
        }
    }
    Ok(())
}

fn power(action: &str, force: bool, user: &str) -> Result<()> {
    // the service's own session/user is not the student's: log off the console user
    if action == "logoff" {
        #[cfg(windows)]
        return win::logoff_console();
        #[cfg(unix)]
        {
            ensure!(!user.is_empty(), "no student is logged in");
            return sys::run("loginctl", &["terminate-user", user]);
        }
    }
    let _ = user;
    sys::power(action, force)
}

/// On Linux these are GNOME settings of the logged-in student, so gsettings runs as that user on their session bus.
fn power_timeouts(svc: &Svc, monitor_min: u32, standby_min: u32) -> Result<()> {
    #[cfg(unix)]
    {
        let user = svc.agent_user();
        ensure!(!user.is_empty(), "no student is logged in");
        let script = r#"DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus" exec gsettings set "$1" "$2" "$3""#;
        for (schema, key, val) in sys::power_timeout_settings(monitor_min, standby_min) {
            sys::run("runuser", &["-u", &user, "--", "sh", "-c", script, "sh", schema, key, &val])?;
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let _ = svc;
        sys::set_power_timeouts(monitor_min, standby_min)
    }
}

// ---------------- IPC with the agent ----------------

async fn ipc_server(svc: Arc<Svc>, port: u16) -> Result<()> {
    let l = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.map_err(|e| anyhow!("IPC port {port}: {e}"))?;
    println!("IPC listening on 127.0.0.1:{port}");
    logln!("IPC listening on 127.0.0.1:{port}");
    let gens = AtomicU64::new(1);
    loop {
        let s = match l.accept().await {
            Ok((s, _)) => s,
            Err(e) => {
                logln!("IPC accept: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        s.set_nodelay(true).ok();
        let gen = gens.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel::<Out>(256);
        let task = tokio::spawn(agent_conn(svc.clone(), s, gen, tx.clone(), rx));
        // one agent at a time: the newest connection wins
        if let Some(old) = svc.agent.lock().unwrap().replace(Agent { gen, tx, task: task.abort_handle() }) {
            old.task.abort();
        }
    }
}

async fn agent_conn(svc: Arc<Svc>, s: tokio::net::TcpStream, gen: u64, tx: mpsc::Sender<Out>, mut rx: mpsc::Receiver<Out>) {
    let (mut r, mut w) = s.into_split();
    let writer = tokio::spawn(async move {
        while let Some((m, b)) = rx.recv().await {
            if net::write_frame(&mut w, &m, &b).await.is_err() {
                break;
            }
        }
    });
    while let Ok(f) = net::read_frame(&mut r).await {
        let t = f.msg["t"].as_str().unwrap_or("");
        if t.starts_with("svc_") {
            tokio::spawn(svc_request(svc.clone(), f.msg, tx.clone()));
        } else if let Some(ttx) = svc.teacher_tx() {
            ttx.send((f.msg, f.bin)).await.ok();
        }
    }
    writer.abort();
    let mut a = svc.agent.lock().unwrap();
    if a.as_ref().is_some_and(|a| a.gen == gen) {
        *a = None;
    }
}

async fn svc_request(svc: Arc<Svc>, m: Value, tx: mpsc::Sender<Out>) {
    let t = m["t"].as_str().unwrap_or("").to_string();
    let s = |k: &str| m[k].as_str().unwrap_or("").to_string();
    let status = |r: Result<()>| match r {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    };
    let mut reply = match t.as_str() {
        "svc_hello" => {
            let i = &m["info"];
            *svc.agent_info.lock().unwrap() = json!({"user": i["user"].as_str().unwrap_or(""), "local": i["local"].as_str().unwrap_or("")});
            svc.send_info();
            json!({"state": svc.state()})
        }
        "svc_state" => json!({"state": svc.state()}),
        "svc_rooms" => json!({"rooms": rooms().await}),
        "svc_pair" => status(do_pair(&svc, &m).await),
        "svc_unpair" => status(if check_admin(&svc, &s("admin")).await { svc.unpair() } else { Err(anyhow!("wrong administrator password")) }),
        "svc_cfg_set" => status(if check_admin(&svc, &s("admin")).await { cfg_set(&svc, &m["patch"]) } else { Err(anyhow!("wrong administrator password")) }),
        "svc_check_admin" => json!({"ok": check_admin(&svc, &s("password")).await}),
        "svc_diag" if check_admin(&svc, &s("admin")).await => {
            let log = labcore::diag::log_tail(&svc.cfg_path.with_file_name("studentd.log"), DIAG_LOG_BYTES);
            let cfg = serde_json::to_value(&*svc.cfg.lock().unwrap()).unwrap_or_default();
            json!({"ok": true, "log": String::from_utf8_lossy(&log), "config": labcore::diag::redact_config(&cfg)})
        }
        "svc_diag" => json!({"ok": false, "error": "wrong administrator password"}),
        _ => json!({"ok": false, "error": "unknown request"}),
    };
    reply["t"] = json!(format!("{t}_r"));
    tx.send((reply, vec![])).await.ok();
}

/// Admin password check for requests from the agent (any local user can talk to the IPC port):
/// checks run one at a time and a wrong guess holds the turn for 1 s, so guessing is slow.
async fn check_admin(svc: &Svc, pw: &str) -> bool {
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _turn = TURN.lock().await;
    let ok = svc.admin_ok(pw);
    if !ok {
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    ok
}

async fn rooms() -> Vec<Value> {
    let mut seen = tokio::task::spawn_blocking(|| net::listen_beacons(Duration::from_secs(3))).await.unwrap_or_default();
    seen.sort_by_key(|(_, b)| !b.pairing);
    net::one_per_kid(&mut seen);
    seen.into_iter()
        .map(|(ip, b)| json!({"ip": ip.to_string(), "port": b.port, "room": b.room, "teacher": b.teacher, "course": b.course, "kid": b.kid, "pairing": b.pairing}))
        .collect()
}

async fn do_pair(svc: &Arc<Svc>, m: &Value) -> Result<()> {
    let paired = !svc.cfg.lock().unwrap().key.is_empty();
    if paired && !check_admin(svc, m["admin"].as_str().unwrap_or("")).await {
        bail!("wrong administrator password");
    }
    let pin = m["pin"].as_str().unwrap_or("").trim();
    ensure!(pin.len() == 6 && pin.bytes().all(|b| b.is_ascii_digit()), "the PIN has 6 digits");
    let ip: IpAddr = m["ip"].as_str().unwrap_or("").parse().map_err(|_| anyhow!("bad teacher address"))?;
    let port = m["port"].as_u64().and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0).unwrap_or(CONTROL_PORT);
    let s = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect((ip, port)))
        .await
        .map_err(|_| anyhow!("teacher not reachable"))??;
    s.set_nodelay(true).ok();
    let info = json!({"host": sys::hostname(), "user": svc.agent_user(), "os": sys::os_name(), "macs": sys::macs(),
                      "mid": sys::machine_id(), "ver": labcore::VERSION});
    let res = pair::pair_student(s, pin, info).await?;
    ensure!(!res.key.is_empty(), "teacher sent no classroom key");
    {
        let mut c = svc.cfg.lock().unwrap();
        c.key = res.key;
        c.room = res.room;
        c.teacher = res.teacher;
    }
    svc.save()?;
    logln!("paired with {ip}:{port}");
    svc.kick.send_modify(|n| *n += 1);
    svc.push_state();
    Ok(())
}

/// Caller checked the admin password.
fn cfg_set(svc: &Svc, patch: &Value) -> Result<()> {
    {
        let mut c = svc.cfg.lock().unwrap();
        if let Some(n) = patch["name"].as_str() {
            c.name = n.trim().to_string();
        }
        if let Some(b) = patch["allowCommands"].as_bool() {
            c.allow_commands = b;
        }
        if let Some(l) = patch["lang"].as_str().filter(|l| ["", "en", "ru"].contains(l)) {
            c.lang = l.to_string();
        }
        if let Some(pw) = patch["newAdmin"].as_str() {
            c.admin = auth::hash_password(&c.salt, pw);
        }
    }
    svc.save()?;
    if patch["name"].is_string() {
        svc.send_info();
    }
    svc.push_state();
    Ok(())
}

// ---------------- entry ----------------

/// Run the service until `stop` resolves. `service` = started by the OS (Windows: also launches the agent).
pub fn serve(service: bool, stop: impl std::future::Future<Output = ()> + Send + 'static) -> Result<()> {
    let dir = config_dir();
    prepare_dir(&dir)?;
    labcore::diag::init_log(&dir.join("studentd.log"), LOG_MAX);
    let cfg_path = dir.join("studentd.json");
    let cfg: Cfg = sys::load_json(&cfg_path).unwrap_or_default();
    let svc = Arc::new(Svc {
        cfg_path,
        cfg: Mutex::new(cfg),
        teacher: Mutex::new(Value::Null),
        to_teacher: Mutex::default(),
        agent: Mutex::default(),
        agent_info: Mutex::new(json!({})),
        local: Mutex::default(),
        kick: watch::channel(0).0,
    });
    svc.save()?;
    logln!("lanlab-studentd {} starting (config {}, service={service})", labcore::VERSION, dir.display());
    // left on by a crash or power loss mid-class
    reset_devices();

    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(async {
        tokio::spawn(teacher_loop(svc.clone()));
        #[cfg(windows)]
        let watcher = service.then(|| {
            let s = svc.clone();
            win::spawn_agent_watcher(move || s.agent.lock().unwrap().is_some())
        });
        let res = tokio::select! {
            r = ipc_server(svc.clone(), IPC_BASE_PORT + profile()) => r,
            _ = stop => Ok(()),
        };
        #[cfg(windows)]
        if let Some(w) = watcher {
            w.stop();
        }
        res
    })?;
    logln!("lanlab-studentd stopped");
    rt.shutdown_timeout(Duration::from_secs(2));
    Ok(())
}

fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_default();
    let r = match cmd.as_str() {
        "console" => serve(false, async {
            tokio::signal::ctrl_c().await.ok();
        }),
        #[cfg(windows)]
        "install" => win::install(),
        #[cfg(windows)]
        "uninstall" => {
            reset_devices();
            win::uninstall()
        }
        #[cfg(windows)]
        "run-service" => win::run_service(),
        // systemd runs the service in the foreground
        #[cfg(unix)]
        "run-service" => serve(true, std::future::pending()),
        #[cfg(unix)]
        "install" | "uninstall" => Err(anyhow!("on Linux the service is managed by systemd (lanlab-studentd.service)")),
        _ => {
            eprintln!("usage: lanlab-studentd console | install | uninstall | run-service");
            std::process::exit(2);
        }
    };
    if let Err(e) = r {
        logln!("error: {e:#}");
        std::process::exit(1);
    }
}
