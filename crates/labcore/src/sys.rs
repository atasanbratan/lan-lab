//! Student-side operating-system controls. Each function does the closest
//! thing the host OS allows; many need the student to run as admin/root.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::Duration;

fn command(prog: &str, args: &[&str]) -> Command {
    let mut c = Command::new(prog);
    c.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

/// Run and wait; error includes stderr.
pub fn run(prog: &str, args: &[&str]) -> Result<()> {
    let o = command(prog, args).output().with_context(|| format!("cannot run {prog}"))?;
    if !o.status.success() {
        bail!("{prog} failed: {}", String::from_utf8_lossy(&o.stderr).trim());
    }
    Ok(())
}

// ---------- identity ----------

pub fn hostname() -> String {
    sysinfo::System::host_name().unwrap_or_else(|| "unknown".into())
}

pub fn username() -> String {
    std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default()
}

pub fn macs() -> Vec<String> {
    mac_address::get_mac_address().ok().flatten().map(|m| vec![m.to_string()]).unwrap_or_default()
}

/// Stable per-machine id (survives restarts) so the teacher can keep seats/nicknames.
pub fn machine_id() -> String {
    crate::auth::hash_password(&hostname(), &macs().join(","))[..16].to_string()
}

pub fn os_name() -> String {
    format!("{} {}", sysinfo::System::name().unwrap_or_default(), sysinfo::System::os_version().unwrap_or_default())
}

// ---------- open / run ----------

/// Open a URL, file or folder with the default handler (no shell: names may hold `&`, `|`, `^`...).
pub fn open(target: &str) -> Result<()> {
    #[cfg(windows)]
    return shell_execute(target, None);
    #[cfg(unix)]
    command("xdg-open", &[target]).spawn().map(|_| ()).map_err(|e| anyhow!("open {target}: {e}"))
}

/// Show a file in its folder: Explorer with the file selected; Linux opens the parent folder.
pub fn reveal(path: &str) -> Result<()> {
    #[cfg(windows)]
    return shell_execute("explorer.exe", Some(&format!("/select,\"{}\"", path.replace('"', ""))));
    #[cfg(unix)]
    {
        let dir = Path::new(path).parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
        command("xdg-open", &[dir.to_string_lossy().as_ref()]).spawn().map(|_| ()).map_err(|e| anyhow!("open {}: {e}", dir.display()))
    }
}

#[cfg(windows)]
fn shell_execute(file: &str, params: Option<&str>) -> Result<()> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let w = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (verb, f, p) = (w("open"), w(file), params.map(w));
    let r = unsafe {
        ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), f.as_ptr(), p.as_ref().map_or(std::ptr::null(), |p| p.as_ptr()), std::ptr::null(), SW_SHOWNORMAL)
    };
    if r as isize <= 32 {
        bail!("open {file}: error {}", r as isize);
    }
    Ok(())
}

/// Remote command: start a program with arguments, not waiting for it.
pub fn spawn_program(path: &str, args: &str) -> Result<()> {
    let args: Vec<&str> = args.split_whitespace().collect();
    let mut c = Command::new(path);
    c.args(&args);
    c.spawn().map(|_| ()).or_else(|_| open(path))
}

// ---------- power ----------

pub fn power(action: &str, force: bool) -> Result<()> {
    #[cfg(windows)]
    {
        let f = if force { "/f" } else { "" };
        let a: Vec<&str> = match action {
            "shutdown" => vec!["/s", "/t", "0", f],
            "reboot" => vec!["/r", "/t", "0", f],
            "logoff" => vec!["/l", f],
            _ => bail!("unknown power action"),
        };
        run("shutdown", &a.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>())
    }
    #[cfg(unix)]
    {
        let _ = force;
        match action {
            "shutdown" => run("systemctl", &["poweroff"]),
            "reboot" => run("systemctl", &["reboot"]),
            "logoff" => run("loginctl", &["terminate-user", &username()]),
            _ => bail!("unknown power action"),
        }
    }
}

/// Wake-on-LAN magic packet to `mac` ("aa:bb:cc:dd:ee:ff" or with dashes).
pub fn wake_on_lan(mac: &str) -> Result<()> {
    let bytes: Vec<u8> = mac
        .split([':', '-'])
        .map(|h| u8::from_str_radix(h, 16))
        .collect::<Result<_, _>>()
        .map_err(|_| anyhow!("bad MAC {mac}"))?;
    if bytes.len() != 6 {
        bail!("bad MAC {mac}");
    }
    let mut pkt = vec![0xffu8; 6];
    for _ in 0..16 {
        pkt.extend(&bytes);
    }
    for (ip, bc) in crate::net::lan_ipv4s() {
        if let Ok(s) = std::net::UdpSocket::bind((ip, 0)) {
            s.set_broadcast(true).ok();
            s.send_to(&pkt, (bc, 9)).ok();
            s.send_to(&pkt, ("255.255.255.255", 9)).ok();
        }
    }
    Ok(())
}

// ---------- settings ----------

pub fn set_time(epoch_ms: i64) -> Result<()> {
    #[cfg(windows)]
    return run(
        "powershell",
        &["-NoProfile", "-Command", &format!("Set-Date -Date ([DateTimeOffset]::FromUnixTimeMilliseconds({epoch_ms}).LocalDateTime)")],
    );
    #[cfg(unix)]
    return run("date", &["-s", &format!("@{}", epoch_ms / 1000)]);
}

/// System output volume 0-100.
pub fn set_volume(percent: u8) -> Result<()> {
    let p = percent.min(100);
    #[cfg(windows)]
    {
        // shortcut: no COM audio API; step the media volume keys (2% per press). Use IAudioEndpointVolume for exact levels.
        use enigo::{Direction, Enigo, Key, Keyboard, Settings};
        let mut e = Enigo::new(&Settings::default())?;
        for _ in 0..50 {
            e.key(Key::VolumeDown, Direction::Click)?;
        }
        for _ in 0..p / 2 {
            e.key(Key::VolumeUp, Direction::Click)?;
        }
        Ok(())
    }
    // pactl is missing on some PipeWire installs; amixer (alsa-utils) is always there
    #[cfg(unix)]
    return run("pactl", &["set-sink-volume", "@DEFAULT_SINK@", &format!("{p}%")])
        .or_else(|_| run("amixer", &["-q", "-D", "pulse", "sset", "Master", &format!("{p}%"), "unmute"]))
        .or_else(|_| run("amixer", &["-q", "sset", "Master", &format!("{p}%"), "unmute"]));
}

/// Minutes until monitor off / standby (0 = never).
pub fn set_power_timeouts(monitor_min: u32, standby_min: u32) -> Result<()> {
    #[cfg(windows)]
    {
        for (k, v) in [("monitor-timeout", monitor_min), ("standby-timeout", standby_min)] {
            run("powercfg", &["/change", &format!("{k}-ac"), &v.to_string()])?;
            run("powercfg", &["/change", &format!("{k}-dc"), &v.to_string()]).ok();
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        for (schema, key, val) in power_timeout_settings(monitor_min, standby_min) {
            run("gsettings", &["set", schema, key, &val])?;
        }
        Ok(())
    }
}

/// GNOME (`gsettings set schema key value`) equivalents of monitor-off / standby minutes.
pub fn power_timeout_settings(monitor_min: u32, standby_min: u32) -> Vec<(&'static str, &'static str, String)> {
    let power = "org.gnome.settings-daemon.plugins.power";
    let mut v = vec![("org.gnome.desktop.session", "idle-delay", monitor_min.saturating_mul(60).to_string())];
    v.push((power, "sleep-inactive-ac-type", if standby_min == 0 { "nothing" } else { "suspend" }.to_string()));
    if standby_min > 0 {
        v.push((power, "sleep-inactive-ac-timeout", standby_min.saturating_mul(60).to_string()));
    }
    v
}

pub fn set_resolution(w: u32, h: u32) -> Result<()> {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Graphics::Gdi::*;
        let mut dm: DEVMODEW = std::mem::zeroed();
        dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        if EnumDisplaySettingsW(std::ptr::null(), ENUM_CURRENT_SETTINGS, &mut dm) == 0 {
            bail!("cannot read display mode");
        }
        dm.dmPelsWidth = w;
        dm.dmPelsHeight = h;
        dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT;
        if ChangeDisplaySettingsW(&dm, CDS_UPDATEREGISTRY) != DISP_CHANGE_SUCCESSFUL {
            bail!("display does not support {w}x{h}");
        }
        Ok(())
    }
    #[cfg(unix)]
    return run("xrandr", &["-s", &format!("{w}x{h}")]);
}

/// USB storage: "allow" | "readonly" | "forbid"; `no_exec` blocks running programs from removable disks.
pub fn device_policy(usb: &str, no_exec: bool, cdrom: bool) -> Result<()> {
    #[cfg(windows)]
    {
        let reg = |key: &str, name: &str, val: u32| {
            run("reg", &["add", key, "/v", name, "/t", "REG_DWORD", "/d", &val.to_string(), "/f"])
        };
        let svc = r"HKLM\SYSTEM\CurrentControlSet\Services";
        reg(&format!(r"{svc}\USBSTOR"), "Start", if usb == "forbid" { 4 } else { 3 })?;
        reg(r"HKLM\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies", "WriteProtect", (usb == "readonly") as u32)?;
        let rsd = r"HKLM\SOFTWARE\Policies\Microsoft\Windows\RemovableStorageDevices\{53f5630d-b6bf-11d0-94f2-00a0c91efb8b}";
        reg(rsd, "Deny_Execute", no_exec as u32)?;
        reg(&format!(r"{svc}\cdrom"), "Start", if cdrom { 1 } else { 4 })?;
        Ok(())
    }
    #[cfg(unix)]
    {
        let mut conf = String::new();
        if usb == "forbid" {
            // uas (USB 3 disks) sits on top of usb_storage: unload it first
            conf += "blacklist uas\ninstall uas /bin/false\nblacklist usb_storage\ninstall usb_storage /bin/false\n";
            run("modprobe", &["-r", "uas"]).ok();
            run("modprobe", &["-r", "usb_storage"]).ok();
        }
        if !cdrom {
            conf += "blacklist sr_mod\ninstall sr_mod /bin/false\n";
            run("modprobe", &["-r", "sr_mod"]).ok();
        }
        std::fs::write("/etc/modprobe.d/lanlab.conf", conf).context("need root")?;
        if usb == "readonly" || no_exec {
            bail!("read-only / no-exec USB is not supported on Linux; mount options are distro-specific");
        }
        Ok(())
    }
}

// ---------- remote input ----------

static INPUT: OnceLock<Mutex<mpsc::Sender<Value>>> = OnceLock::new();

/// Inject a remote-control event: `{k:"move",x,y}` (0..1 normalized), `{k:"down"|"up",b}`,
/// `{k:"wheel",dy}`, `{k:"key",key,down}`, `{k:"text",s}`.
pub fn inject(ev: Value) {
    let tx = INPUT.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Value>();
        std::thread::spawn(move || {
            use enigo::{Axis, Button, Coordinate, Direction, Enigo, Keyboard, Mouse, Settings};
            let Ok(mut e) = Enigo::new(&Settings::default()) else { return };
            let (w, h) = crate::video::capture(0).map(|i| (i.width(), i.height())).unwrap_or((1920, 1080));
            for ev in rx {
                let dir = |d: bool| if d { Direction::Press } else { Direction::Release };
                let btn = match ev["b"].as_str() {
                    Some("right") => Button::Right,
                    Some("middle") => Button::Middle,
                    _ => Button::Left,
                };
                let r = match ev["k"].as_str().unwrap_or("") {
                    "move" => e.move_mouse(
                        (ev["x"].as_f64().unwrap_or(0.0) * w as f64) as i32,
                        (ev["y"].as_f64().unwrap_or(0.0) * h as f64) as i32,
                        Coordinate::Abs,
                    ),
                    "down" => e.button(btn, Direction::Press),
                    "up" => e.button(btn, Direction::Release),
                    "wheel" => e.scroll(ev["dy"].as_f64().unwrap_or(0.0).signum() as i32, Axis::Vertical),
                    "text" => e.text(ev["s"].as_str().unwrap_or("")),
                    "key" => match map_key(ev["key"].as_str().unwrap_or("")) {
                        Some(k) => e.key(k, dir(ev["down"].as_bool().unwrap_or(true))),
                        None => Ok(()),
                    },
                    _ => Ok(()),
                };
                if let Err(err) = r {
                    eprintln!("inject: {err}");
                }
            }
        });
        Mutex::new(tx)
    });
    tx.lock().unwrap().send(ev).ok();
}

/// Map a browser `KeyboardEvent.key` to an enigo key.
fn map_key(k: &str) -> Option<enigo::Key> {
    use enigo::Key::*;
    Some(match k {
        "Enter" => Return,
        "Backspace" => Backspace,
        "Tab" => Tab,
        "Escape" => Escape,
        "Delete" => Delete,
        "ArrowUp" => UpArrow,
        "ArrowDown" => DownArrow,
        "ArrowLeft" => LeftArrow,
        "ArrowRight" => RightArrow,
        "Home" => Home,
        "End" => End,
        "PageUp" => PageUp,
        "PageDown" => PageDown,
        "Shift" => Shift,
        "Control" => Control,
        "Alt" => Alt,
        "Meta" => Meta,
        "CapsLock" => CapsLock,
        " " => Space,
        "F1" => F1,
        "F2" => F2,
        "F3" => F3,
        "F4" => F4,
        "F5" => F5,
        "F6" => F6,
        "F7" => F7,
        "F8" => F8,
        "F9" => F9,
        "F10" => F10,
        "F11" => F11,
        "F12" => F12,
        s if s.chars().count() == 1 => Unicode(s.chars().next()?),
        _ => return std::option::Option::None,
    })
}

static LOCK_KB: AtomicBool = AtomicBool::new(false);
static LOCK_MOUSE: AtomicBool = AtomicBool::new(false);

/// Swallow local keyboard and/or mouse input (Windows: global hook; Linux: X11 grabs held by a thread).
pub fn lock_input(kb: bool, mouse: bool) -> Result<()> {
    LOCK_KB.store(kb, Ordering::Relaxed);
    LOCK_MOUSE.store(mouse, Ordering::Relaxed);
    #[cfg(windows)]
    {
        static HOOK: OnceLock<()> = OnceLock::new();
        HOOK.get_or_init(|| {
            std::thread::spawn(|| {
                let r = rdev::grab(|ev| {
                    use rdev::EventType::*;
                    let block = match ev.event_type {
                        KeyPress(_) | KeyRelease(_) => LOCK_KB.load(Ordering::Relaxed),
                        _ => LOCK_MOUSE.load(Ordering::Relaxed),
                    };
                    (!block).then_some(ev)
                });
                if let Err(e) = r {
                    eprintln!("input hook: {e:?}");
                }
            });
        });
        Ok(())
    }
    #[cfg(unix)]
    {
        static GRAB: OnceLock<Result<(), String>> = OnceLock::new();
        if !(kb || mouse) && GRAB.get().is_none() {
            return Ok(());
        }
        let started = GRAB.get_or_init(|| {
            let (tx, rx) = mpsc::channel();
            std::thread::spawn(move || x11_grab_loop(tx));
            rx.recv().unwrap_or_else(|_| Err("input lock thread failed".into()))
        });
        started.clone().map_err(|e| anyhow!(e))
    }
}

/// Keeps keyboard/pointer grabs on the root window in line with LOCK_KB / LOCK_MOUSE.
/// The X server drops the grabs by itself when the agent exits (its connection closes).
#[cfg(unix)]
fn x11_grab_loop(ready: mpsc::Sender<std::result::Result<(), String>>) {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{ConnectionExt, EventMask, GrabMode, GrabStatus};
    use x11rb::{CURRENT_TIME, NONE};
    let (conn, screen) = match x11rb::connect(None) {
        Ok(c) => c,
        Err(e) => {
            ready.send(Err(format!("keyboard/mouse lock needs an Xorg session: {e}"))).ok();
            return;
        }
    };
    ready.send(Ok(())).ok();
    let root = conn.setup().roots[screen].root;
    let (mut kb, mut mouse) = (false, false);
    let r = (|| -> Result<()> {
        loop {
            let (want_kb, want_mouse) = (LOCK_KB.load(Ordering::Relaxed), LOCK_MOUSE.load(Ordering::Relaxed));
            // a refused grab (another client holds one, e.g. an open menu) is retried on the next tick
            if want_kb && !kb {
                kb = conn.grab_keyboard(false, root, CURRENT_TIME, GrabMode::ASYNC, GrabMode::ASYNC)?.reply()?.status == GrabStatus::SUCCESS;
            } else if !want_kb && kb {
                conn.ungrab_keyboard(CURRENT_TIME)?;
                kb = false;
            }
            if want_mouse && !mouse {
                let mask = EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE | EventMask::POINTER_MOTION;
                mouse = conn.grab_pointer(false, root, mask, GrabMode::ASYNC, GrabMode::ASYNC, NONE, NONE, CURRENT_TIME)?.reply()?.status
                    == GrabStatus::SUCCESS;
            } else if !want_mouse && mouse {
                conn.ungrab_pointer(CURRENT_TIME)?;
                mouse = false;
            }
            conn.flush()?;
            // grabbed input arrives here as events: drop it
            while conn.poll_for_event()?.is_some() {}
            std::thread::sleep(Duration::from_millis(100));
        }
    })();
    if let Err(e) = r {
        eprintln!("input lock: {e}");
    }
}

// ---------- internet / program filter ----------

#[derive(Clone, Default, PartialEq)]
pub struct Filter {
    /// "allow" | "forbid" | "black" | "white"
    pub mode: String,
    pub list: Vec<String>,
}

impl Filter {
    pub fn from_json(v: &Value) -> Self {
        Filter {
            mode: v["mode"].as_str().unwrap_or("allow").into(),
            list: v["list"]
                .as_array()
                .map(|a| a.iter().filter_map(|s| s.as_str()).map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect())
                .unwrap_or_default(),
        }
    }

    /// For hosts: an entry matches the host itself or any subdomain; a full URL entry matches by prefix.
    pub fn allows_host(&self, host: &str) -> bool {
        // "youtube.com." is the same host as "youtube.com"; don't let the root dot dodge the list
        let host = host.to_lowercase().trim_end_matches('.').to_string();
        let hit = || {
            self.list.iter().any(|e| {
                let e = e.trim_start_matches("http://").trim_start_matches("https://").trim_start_matches("www.");
                let e = e.split('/').next().unwrap_or(e);
                host == e || host.ends_with(&format!(".{e}"))
            })
        };
        match self.mode.as_str() {
            "forbid" => false,
            "black" => !hit(),
            "white" => hit(),
            _ => true,
        }
    }

    pub fn allows_process(&self, name: &str) -> bool {
        let n = name.to_lowercase();
        let n = n.trim_end_matches(".exe");
        let hit = || self.list.iter().any(|e| e.trim_end_matches(".exe") == n);
        match self.mode.as_str() {
            "forbid" => false,
            "black" => !hit(),
            "white" => hit(),
            _ => true,
        }
    }
}

/// Below the service IPC ports (47830 + profile).
const PROXY_PORT: u16 = 47829;
static URL_FILTER: Mutex<Option<Arc<Mutex<Filter>>>> = Mutex::new(None);

/// Apply a web filter: starts a local filtering proxy and points the system proxy at it.
/// Err if the proxy port is taken (e.g. by a student's own program posing as the filter).
pub fn set_url_filter(f: Filter) -> Result<()> {
    let enable = f.mode != "allow";
    let mut g = URL_FILTER.lock().unwrap();
    if g.is_none() && enable {
        let l = TcpListener::bind(("127.0.0.1", PROXY_PORT)).with_context(|| format!("web filter: local port {PROXY_PORT} is in use"))?;
        let s = Arc::new(Mutex::new(Filter::default()));
        let (s2, s3) = (s.clone(), s.clone());
        std::thread::spawn(move || proxy_server(l, s2));
        // the student can switch the system proxy off: put it back while the filter is on
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(5));
            if s3.lock().unwrap().mode != "allow" {
                set_system_proxy(true).ok();
            }
        });
        *g = Some(s);
    }
    if let Some(s) = g.as_ref() {
        *s.lock().unwrap() = f;
    }
    set_system_proxy(enable)
}

fn proxy_server(l: TcpListener, filter: Arc<Mutex<Filter>>) {
    for c in l.incoming().flatten() {
        let f = filter.clone();
        std::thread::spawn(move || {
            proxy_conn(c, f).ok();
        });
    }
}

fn proxy_conn(mut c: TcpStream, filter: Arc<Mutex<Filter>>) -> Result<()> {
    c.set_read_timeout(Some(Duration::from_secs(30)))?;
    let mut head = Vec::new();
    let mut b = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") && head.len() < 16384 {
        if c.read(&mut b)? == 0 {
            return Ok(());
        }
        head.push(b[0]);
    }
    let text = String::from_utf8_lossy(&head).to_string();
    let mut parts = text.split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let (host, port, connect) = if method.eq_ignore_ascii_case("CONNECT") {
        let (h, p) = target.rsplit_once(':').unwrap_or((target, "443"));
        (h.to_string(), p.parse().unwrap_or(443), true)
    } else {
        let rest = target.strip_prefix("http://").unwrap_or(target);
        let hp = rest.split('/').next().unwrap_or("");
        let (h, p) = hp.rsplit_once(':').map(|(h, p)| (h, p.parse().unwrap_or(80))).unwrap_or((hp, 80));
        (h.to_string(), p, false)
    };
    if host.is_empty() || !filter.lock().unwrap().allows_host(&host) {
        let body = "<h2>Blocked by your teacher</h2>";
        write!(c, "HTTP/1.1 403 Forbidden\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())?;
        return Ok(());
    }
    let mut up = TcpStream::connect((host.as_str(), port))?;
    if connect {
        c.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")?;
    } else {
        up.write_all(&head)?;
    }
    c.set_read_timeout(None)?;
    let (mut c2, mut up2) = (c.try_clone()?, up.try_clone()?);
    let t = std::thread::spawn(move || {
        std::io::copy(&mut up2, &mut c2).ok();
        c2.shutdown(std::net::Shutdown::Both).ok();
    });
    std::io::copy(&mut c, &mut up).ok();
    up.shutdown(std::net::Shutdown::Both).ok();
    t.join().ok();
    Ok(())
}

/// Turn the system proxy to the local filter, or put back what the student had before.
/// Never touches a proxy that is not ours: the teacher sends "allow" to every student that joins.
fn set_system_proxy(on: bool) -> Result<()> {
    let addr = format!("127.0.0.1:{PROXY_PORT}");
    #[cfg(windows)]
    {
        const INET: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
        const SAVED: &str = r"HKCU\Software\LanLab\SavedProxy";
        const NAMES: [&str; 3] = ["ProxyEnable", "ProxyServer", "ProxyOverride"];
        let set = |k: &str, name: &str, v: &str| {
            let (ty, v) = if name == "ProxyEnable" { ("REG_DWORD", v.to_string()) } else { ("REG_SZ", v.to_string()) };
            run("reg", &["add", k, "/v", name, "/t", ty, "/d", &v, "/f"])
        };
        let ours = reg_get(INET, "ProxyServer").as_deref() == Some(addr.as_str());
        if on {
            // save once: the filter's own 5 s re-apply must not overwrite the student's settings with ours
            if !ours && reg_get(SAVED, "saved").is_none() {
                for n in NAMES {
                    set(SAVED, n, &reg_get(INET, n).map(|v| dword(&v).unwrap_or(v)).unwrap_or_default())?;
                }
                run("reg", &["add", SAVED, "/v", "saved", "/t", "REG_SZ", "/d", "1", "/f"])?;
            }
            set(INET, "ProxyEnable", "1")?;
            set(INET, "ProxyServer", &addr)?;
            set(INET, "ProxyOverride", "<local>")?;
        } else if ours {
            if reg_get(SAVED, "saved").is_some() {
                for n in NAMES {
                    match reg_get(SAVED, n).filter(|v| !v.is_empty()) {
                        Some(v) => set(INET, n, &v)?,
                        None if n == "ProxyEnable" => set(INET, n, "0")?,
                        None => run("reg", &["delete", INET, "/v", n, "/f"]).unwrap_or(()),
                    }
                }
                run("reg", &["delete", SAVED, "/f"])?;
            } else {
                set(INET, "ProxyEnable", "0")?;
            }
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        let g = |a: &[&str]| run("gsettings", a);
        if on {
            for p in ["http", "https"] {
                g(&["set", &format!("org.gnome.system.proxy.{p}"), "host", "127.0.0.1"])?;
                g(&["set", &format!("org.gnome.system.proxy.{p}"), "port", &PROXY_PORT.to_string()])?;
            }
            g(&["set", "org.gnome.system.proxy", "mode", "manual"])
        } else {
            // shortcut: Linux does not save the student's own proxy, only leaves a foreign one alone; save it like Windows if schools need it
            let port = command("gsettings", &["get", "org.gnome.system.proxy.http", "port"]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
            if port == PROXY_PORT.to_string() {
                g(&["set", "org.gnome.system.proxy", "mode", "none"])?;
            }
            let _ = &addr;
            Ok(())
        }
    }
}

/// Undo a web filter left on by a student app that was closed or crashed while filtering.
pub fn reset_url_filter() {
    if URL_FILTER.lock().unwrap().is_none() {
        set_system_proxy(false).ok();
    }
}

/// One value from `reg query` ("    Name    REG_SZ    value"); None when the key or value is missing.
#[cfg(windows)]
fn reg_get(key: &str, name: &str) -> Option<String> {
    let o = command("reg", &["query", key, "/v", name]).output().ok().filter(|o| o.status.success())?;
    reg_value(&String::from_utf8_lossy(&o.stdout), name)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn reg_value(out: &str, name: &str) -> Option<String> {
    out.lines().find_map(|l| {
        let mut p = l.trim().splitn(3, "    ");
        (p.next()? == name).then_some(())?;
        p.next()?;
        Some(p.next().unwrap_or("").trim().to_string())
    })
}

/// "0x1" from `reg query` as the decimal `reg add` takes.
#[cfg_attr(not(windows), allow(dead_code))]
fn dword(v: &str) -> Option<String> {
    v.strip_prefix("0x").and_then(|h| u32::from_str_radix(h, 16).ok()).map(|n| n.to_string())
}

static PROC_FILTER: OnceLock<Arc<Mutex<Filter>>> = OnceLock::new();

/// Processes of the desktop session that a "forbid all"/white list must never kill.
const KEEP: &[&str] = &[
    "explorer", "msedgewebview2", "conhost", "dwm", "sihost", "taskhostw", "ctfmon", "runtimebroker", "searchhost",
    "startmenuexperiencehost", "shellexperiencehost", "textinputhost", "applicationframehost", "dllhost", "svchost",
    "lockapp", "systemsettings", "securityhealthsystray", "finder", "dock", "systemuiserver", "loginwindow",
    "windowserver", "controlcenter", "gnome-shell", "xorg", "xwayland", "systemd", "dbus-daemon", "pipewire",
    "wireplumber", "pulseaudio", "gnome-session-binary", "plasmashell", "kwin_x11", "kwin_wayland", "webkitwebprocess",
    "webkitnetworkprocess", "gdm-x-session", "(sd-pam)", "goa-daemon", "goa-identity-service",
];
/// Linux session services (GNOME daemons, portals, input method, audio, keyring).
const KEEP_PREFIX: &[&str] = &[
    "gsd-", "gnome-shell", "gnome-session", "gnome-keyring", "ibus", "xdg-", "gvfs", "at-spi", "dconf", "pipewire", "evolution-",
    "tracker-", "gjs",
];

/// Kill programs the filter forbids, checking every 2 s. Only touches this user's processes.
pub fn set_process_filter(f: Filter) {
    let shared = PROC_FILTER.get_or_init(|| {
        let s = Arc::new(Mutex::new(Filter::default()));
        let s2 = s.clone();
        std::thread::spawn(move || {
            let mut sys = sysinfo::System::new();
            let me = sysinfo::get_current_pid().ok();
            let own_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
            loop {
                std::thread::sleep(Duration::from_secs(2));
                let f = s2.lock().unwrap().clone();
                if f.mode == "allow" {
                    continue;
                }
                sys.refresh_processes();
                let my_uid = me.and_then(|p| sys.process(p)).and_then(|p| p.user_id().cloned());
                for (pid, p) in sys.processes() {
                    let mut name = p.name().to_lowercase();
                    // Linux cuts process names at 15 chars; the executable has the full one
                    if name.len() == 15 {
                        if let Some(f) = p.exe().and_then(|e| e.file_name()) {
                            name = f.to_string_lossy().to_lowercase();
                        }
                    }
                    let base = name.trim_end_matches(".exe");
                    // names are only trusted for programs a student cannot have put there
                    let exe = p.exe();
                    let system = exe.is_some_and(in_system_dir);
                    let ours = exe.and_then(Path::parent).is_some_and(|d| own_dir.as_deref() == Some(d));
                    if Some(*pid) == me
                        || p.parent() == me
                        || (system && (KEEP.contains(&base) || KEEP_PREFIX.iter().any(|k| base.starts_with(k))))
                        || (ours && base.starts_with("lanlab"))
                    {
                        continue;
                    }
                    if my_uid.is_some() && p.user_id() != my_uid.as_ref() {
                        continue;
                    }
                    if !f.allows_process(&name) {
                        p.kill();
                    }
                }
            }
        });
        s
    });
    *shared.lock().unwrap() = f;
}

/// Is `exe` inside an admin-only system directory? Windows: the Windows and Program Files folders (the
/// WebView2 runtime lives in the latter), from the shell rather than env vars a user can override.
#[cfg(windows)]
fn in_system_dir(exe: &Path) -> bool {
    use windows_sys::Win32::UI::Shell::{SHGetKnownFolderPath, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, FOLDERID_Windows};
    static DIRS: OnceLock<Vec<String>> = OnceLock::new();
    let dirs = DIRS.get_or_init(|| {
        [FOLDERID_Windows, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86]
            .iter()
            .filter_map(|id| {
                let mut p: windows_sys::core::PWSTR = std::ptr::null_mut();
                // SAFETY: valid GUID pointer and out pointer; on success `p` is a NUL-terminated string
                // (deliberately never freed: three strings, once per process).
                if unsafe { SHGetKnownFolderPath(id, 0, std::ptr::null_mut(), &mut p) } != 0 || p.is_null() {
                    return None;
                }
                let n = (0..).take_while(|&i| unsafe { *p.add(i) } != 0).count();
                let d = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, n) });
                Some(format!("{}\\", d.trim_end_matches('\\').to_lowercase()))
            })
            .collect()
    });
    let e = exe.to_string_lossy().to_lowercase();
    dirs.iter().any(|d| e.starts_with(d.as_str()))
}

#[cfg(unix)]
fn in_system_dir(exe: &Path) -> bool {
    ["/usr", "/bin", "/sbin", "/lib", "/lib64"].iter().any(|d| exe.starts_with(d))
}

// ---------- files ----------

/// Plain text of a .docx (paragraphs separated by newlines).
pub fn docx_text(path: &Path) -> Result<String> {
    let mut z = zip::ZipArchive::new(std::fs::File::open(path)?)?;
    let mut xml = String::new();
    z.by_name("word/document.xml")?.read_to_string(&mut xml)?;
    let xml = xml.replace("</w:p>", "\n").replace("<w:tab/>", "\t").replace("<w:br/>", "\n");
    let mut out = String::with_capacity(xml.len() / 4);
    let mut in_tag = false;
    for ch in xml.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    Ok(out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&"))
}

/// HTTP download with progress (done, total).
pub fn download(url: &str, dest: &Path, mut progress: impl FnMut(u64, u64)) -> Result<()> {
    let resp = ureq::get(url).call()?;
    let total = resp.header("Content-Length").and_then(|s| s.parse().ok()).unwrap_or(0);
    if let Some(d) = dest.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = dest.with_extension("part");
    let mut f = std::fs::File::create(&tmp)?;
    let mut r = resp.into_reader();
    let mut buf = vec![0u8; 1 << 16];
    let mut done = 0u64;
    loop {
        let n = r.read(&mut buf)?;
        if n == 0 {
            break;
        }
        f.write_all(&buf[..n])?;
        done += n as u64;
        progress(done, total);
    }
    drop(f);
    std::fs::rename(tmp, dest)?;
    Ok(())
}

/// Replace `path` via `<path>.tmp` + fsync + rename: a crash leaves the old or the new file, never a torn one.
pub fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    let mut f = std::fs::File::create(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, path)?;
    #[cfg(unix)]
    if let Some(d) = path.parent() {
        std::fs::File::open(d).and_then(|d| d.sync_all()).ok();
    }
    Ok(())
}

/// Parse a JSON config file. Missing → None. A file that does not parse is kept as `<name>.bad-<unix secs>`
/// (and logged) so the caller's defaults never silently overwrite it.
pub fn load_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let bytes = std::fs::read(path).ok()?;
    match serde_json::from_slice(&bytes) {
        Ok(v) => Some(v),
        Err(e) => {
            let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let mut bad = path.as_os_str().to_owned();
            bad.push(format!(".bad-{secs}"));
            let moved = std::fs::rename(path, &bad);
            crate::diag::log(&format!("{} is damaged ({e}); moved to {} ({moved:?}), starting with defaults", path.display(), Path::new(&bad).display()));
            None
        }
    }
}

/// Keep only a plain file name (drops directories, `..`, drive letters).
pub fn safe_name(name: &str) -> String {
    let n = name.rsplit(['/', '\\']).next().unwrap_or("").replace(':', "_");
    if n.is_empty() || n == "." || n == ".." {
        "file".into()
    } else {
        n
    }
}

/// Join a relative path from the network under `base`, refusing to escape it.
pub fn safe_join(base: &Path, rel: &str) -> std::path::PathBuf {
    let mut p = base.to_path_buf();
    for part in rel.split(['/', '\\']) {
        if !part.is_empty() && part != "." && part != ".." && !part.contains(':') {
            p.push(part);
        }
    }
    p
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters() {
        let f = Filter { mode: "black".into(), list: vec!["youtube.com".into()] };
        assert!(!f.allows_host("www.youtube.com"));
        assert!(!f.allows_host("YouTube.com"));
        assert!(f.allows_host("notyoutube.com"));
        let w = Filter { mode: "white".into(), list: vec!["https://www.wikipedia.org/".into()] };
        assert!(w.allows_host("en.wikipedia.org"));
        assert!(!w.allows_host("google.com"));
        let p = Filter { mode: "black".into(), list: vec!["notepad.exe".into()] };
        assert!(!p.allows_process("Notepad.exe"));
        assert!(p.allows_process("calc.exe"));
    }
    #[test]
    fn atomic_config_files() {
        let d = std::env::temp_dir().join(format!("lanlab-cfg-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("c.json");
        write_atomic(&p, b"{\"a\":1}").unwrap();
        write_atomic(&p, b"{\"a\":2}").unwrap();
        assert_eq!(load_json::<Value>(&p).unwrap()["a"], 2);
        assert!(load_json::<Value>(&d.join("missing.json")).is_none());
        std::fs::write(&p, b"{torn").unwrap();
        assert!(load_json::<Value>(&p).is_none() && !p.exists(), "damaged file must be moved aside");
        let bad: Vec<_> = std::fs::read_dir(&d).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("c.json.bad-")).collect();
        assert_eq!(bad.len(), 1);
        assert_eq!(std::fs::read(bad[0].path()).unwrap(), b"{torn");
        std::fs::remove_dir_all(&d).ok();
    }
    #[test]
    fn paths_cannot_escape() {
        let b = Path::new("/base");
        assert_eq!(safe_join(b, "../../etc/passwd"), Path::new("/base/etc/passwd"));
        assert_eq!(safe_join(b, "C:\\x\\y.txt"), Path::new("/base/x/y.txt"));
        assert_eq!(safe_name("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(safe_name(".."), "file");
    }
    /// `reg query "HKCU\...\Internet Settings" /v <name>` output as Windows prints it (CRLF, 4-space columns).
    const REG_OUT: &str = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ProxyEnableX    REG_DWORD    0x7\r\n    ProxyEnable    REG_DWORD    0x1\r\n    MigrateProxy    REG_DWORD    0x0\r\n    ProxyServer    REG_SZ    127.0.0.1:47829\r\n    ProxyOverride    REG_SZ    *.corp;<local>\r\n    AutoConfigURL    REG_SZ    \r\n    Comment    REG_SZ    my school proxy  (room 4)\r\n\r\n";

    #[test]
    fn reg_value_parses_reg_query_output() {
        assert_eq!(reg_value(REG_OUT, "ProxyEnable").as_deref(), Some("0x1"), "exact name, not the ProxyEnableX line before it");
        assert_eq!(reg_value(REG_OUT, "ProxyEnableX").as_deref(), Some("0x7"));
        assert_eq!(reg_value(REG_OUT, "MigrateProxy").as_deref(), Some("0x0"));
        assert_eq!(reg_value(REG_OUT, "ProxyServer").as_deref(), Some("127.0.0.1:47829"));
        assert_eq!(reg_value(REG_OUT, "ProxyOverride").as_deref(), Some("*.corp;<local>"));
        assert_eq!(reg_value(REG_OUT, "Comment").as_deref(), Some("my school proxy  (room 4)"), "inner spaces kept");
        assert_eq!(reg_value(REG_OUT, "AutoConfigURL").as_deref(), Some(""), "empty REG_SZ is Some(\"\")");
        assert_eq!(reg_value("    AutoConfigURL    REG_SZ", "AutoConfigURL").as_deref(), Some(""), "empty REG_SZ without trailing spaces");
        assert_eq!(reg_value(REG_OUT, "Proxy"), None, "a prefix of a name is not that name");
        assert_eq!(reg_value(REG_OUT, "ProxyEnableXY"), None);
        assert_eq!(reg_value(REG_OUT, "AutoDetect"), None, "missing name");
        assert_eq!(reg_value("ERROR: The system was unable to find the specified registry key or value.\r\n", "ProxyEnable"), None);
        assert_eq!(reg_value("", "ProxyEnable"), None);
    }

    #[test]
    fn dword_hex_to_decimal() {
        assert_eq!(dword("0x0").as_deref(), Some("0"));
        assert_eq!(dword("0x1").as_deref(), Some("1"));
        assert_eq!(dword("0x10").as_deref(), Some("16"), "hex, not decimal");
        assert_eq!(dword("0xffffffff").as_deref(), Some("4294967295"));
        assert_eq!(dword("1"), None, "reg query always prints 0x");
        assert_eq!(dword("0x"), None);
        assert_eq!(dword("0xzz"), None);
        assert_eq!(dword(""), None);
    }
}
