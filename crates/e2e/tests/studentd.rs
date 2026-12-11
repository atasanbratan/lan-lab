//! End-to-end tests for `lanlab-studentd console` (spec stage1 §2.3, §5.4).
//! Fake teacher and fake agent are built from labcore's public API only.
//!
//! All tests share UDP DISCOVERY_PORT (unicast beacons on 127.0.0.1 reach only one of several
//! SO_REUSEADDR listeners on Windows), so they run one at a time behind `SERIAL`.
//! `run` takes the lock and builds the binary before starting a test's time budget.

use anyhow::{anyhow, bail, ensure, Context, Result};
use labcore::auth;
use labcore::net::{self, Beacon, Frame};
use labcore::pair::{self, PairResult};
use labcore::secure::{Role, SessionKeys};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::time::timeout;

static SERIAL: Mutex<()> = Mutex::new(());
const ROOM: &str = "E2E Room";
const TEACHER: &str = "Ms. Test";
const COURSE: &str = "E2E Course";
/// CI runners (env `CI`) are much slower; every wait is scaled by this.
fn slow() -> u32 {
    if std::env::var_os("CI").is_some() { 3 } else { 1 }
}

fn secs(n: u64) -> Duration {
    Duration::from_secs(n) * slow()
}

// ---------------- service process ----------------

fn workspace() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn service_bin() -> PathBuf {
    static BUILT: OnceLock<()> = OnceLock::new();
    BUILT.get_or_init(|| {
        let ok = Command::new(env!("CARGO"))
            .args(["build", "-p", "lanlab-studentd"])
            .current_dir(workspace())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(ok, "cargo build -p lanlab-studentd failed");
    });
    workspace().join("target/debug").join(format!("lanlab-studentd{}", std::env::consts::EXE_SUFFIX))
}

struct Service {
    child: Child,
    dir: PathBuf,
    ipc: u16,
}

impl Service {
    fn start(profile: u8) -> Result<Service> {
        let bin = service_bin();
        let dir = std::env::temp_dir().join(format!("lanlab-e2e-{}-{profile}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir)?;
        let mut child = Command::new(&bin)
            .arg("console")
            .env("LANLAB_STUDENTD_DIR", &dir)
            .env("LANLAB_PROFILE", profile.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("spawn {}", bin.display()))?;
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        for pipe in [
            Box::new(child.stdout.take().unwrap()) as Box<dyn std::io::Read + Send>,
            Box::new(child.stderr.take().unwrap()),
        ] {
            let tx = tx.clone();
            // keep draining for the whole run so the child never blocks on a full pipe
            std::thread::spawn(move || {
                for line in BufReader::new(pipe).lines().map_while(Result::ok) {
                    eprintln!("[studentd {profile}] {line}");
                    let _ = tx.send(line);
                }
            });
        }
        let mut svc = Service { child, dir, ipc: 0 };
        let deadline = Instant::now() + secs(20);
        while svc.ipc == 0 {
            let left = deadline.checked_duration_since(Instant::now()).ok_or_else(|| anyhow!("no 'IPC listening' line in 20 s"))?;
            let line = rx.recv_timeout(left).map_err(|_| anyhow!("service exited or no 'IPC listening' line"))?;
            if let Some(rest) = line.split("IPC listening on 127.0.0.1:").nth(1) {
                svc.ipc = rest.trim().split(|c: char| !c.is_ascii_digit()).next().unwrap_or("").parse()?;
            }
        }
        assert_eq!(svc.ipc, 47830 + profile as u16, "§2.2: IPC port = 47830 + LANLAB_PROFILE");
        Ok(svc)
    }

    fn config(&self) -> Value {
        let text = std::fs::read_to_string(self.dir.join("studentd.json")).unwrap_or_default();
        serde_json::from_str(&text).unwrap_or(Value::Null)
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

// ---------------- frame helpers ----------------

/// Next frame with `t == want` within `d`, skipping others (pings, state pushes...).
async fn recv_t(rx: &mut UnboundedReceiver<Frame>, want: &str, d: Duration) -> Result<Frame> {
    let deadline = tokio::time::Instant::now() + d;
    loop {
        let f = tokio::time::timeout_at(deadline, rx.recv())
            .await
            .map_err(|_| anyhow!("no '{want}' frame within {d:?}"))?
            .ok_or_else(|| anyhow!("connection closed while waiting for '{want}'"))?;
        if f.msg["t"] == want {
            return Ok(f);
        }
    }
}

/// Everything received during `d` (stops early if the connection closes).
async fn collect(rx: &mut UnboundedReceiver<Frame>, d: Duration) -> Vec<Frame> {
    let deadline = tokio::time::Instant::now() + d;
    let mut out = vec![];
    while let Ok(Some(f)) = tokio::time::timeout_at(deadline, rx.recv()).await {
        out.push(f);
    }
    out
}

fn types(fs: &[Frame]) -> Vec<String> {
    fs.iter().map(|f| f.msg["t"].as_str().unwrap_or("").to_string()).collect()
}

// ---------------- fake agent ----------------

struct Agent {
    w: tokio::net::tcp::OwnedWriteHalf,
    rx: UnboundedReceiver<Frame>,
}

impl Agent {
    async fn connect(svc: &Service) -> Result<Agent> {
        let s = TcpStream::connect(("127.0.0.1", svc.ipc)).await?;
        let (mut r, w) = s.into_split();
        let (tx, rx) = unbounded_channel();
        tokio::spawn(async move {
            while let Ok(f) = net::read_frame(&mut r).await {
                if tx.send(f).is_err() {
                    break;
                }
            }
        });
        Ok(Agent { w, rx })
    }

    async fn send(&mut self, msg: Value, bin: &[u8]) -> Result<()> {
        net::write_frame(&mut self.w, &msg, bin).await
    }

    /// Send a `svc_*` request and return its `_r` reply.
    async fn call(&mut self, msg: Value) -> Result<Value> {
        let want = format!("{}_r", msg["t"].as_str().unwrap());
        self.send(msg, &[]).await?;
        Ok(recv_t(&mut self.rx, &want, secs(10)).await?.msg)
    }

    async fn state(&mut self) -> Result<Value> {
        Ok(self.call(json!({"t": "svc_state"})).await?["state"].clone())
    }

    async fn hello(&mut self, user: &str) -> Result<Value> {
        self.call(json!({"t": "svc_hello", "info": {"user": user, "local": "127.0.0.1"}})).await
    }
}

// ---------------- fake teacher ----------------

struct Session {
    hello: Value,
    rx: UnboundedReceiver<Frame>,
    tx: UnboundedSender<(Value, Vec<u8>)>,
}

impl Session {
    fn send(&self, msg: Value, bin: &[u8]) {
        self.tx.send((msg, bin.to_vec())).expect("teacher session writer gone");
    }
}

struct Teacher {
    key: String,
    pin: String,
    port: u16,
    sessions: UnboundedReceiver<Session>,
    pairs: UnboundedReceiver<std::result::Result<Value, String>>,
}

impl Teacher {
    async fn start() -> Result<Teacher> {
        let key = auth::new_classroom_key();
        let pin = auth::new_pin();
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let beacon = Beacon {
            lanlab: 2,
            ch: 7,
            room: ROOM.into(),
            teacher: TEACHER.into(),
            course: COURSE.into(),
            port,
            http: 47813,
            kid: auth::key_id(&key),
            pairing: true,
        };
        let data = serde_json::to_vec(&beacon)?;
        let udp = UdpSocket::bind("127.0.0.1:0").await?;
        tokio::spawn(async move {
            loop {
                let _ = udp.send_to(&data, ("127.0.0.1", labcore::DISCOVERY_PORT)).await;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let (stx, sessions) = unbounded_channel();
        let (ptx, pairs) = unbounded_channel();
        let (k, p) = (key.clone(), pin.clone());
        tokio::spawn(async move {
            while let Ok((s, _)) = listener.accept().await {
                let (k, p, stx, ptx) = (k.clone(), p.clone(), stx.clone(), ptx.clone());
                tokio::spawn(async move {
                    if let Err(e) = handle_conn(s, &k, &p, stx, ptx).await {
                        eprintln!("[fake teacher] connection ended: {e:#}");
                    }
                });
            }
        });
        Ok(Teacher { key, pin, port, sessions, pairs })
    }

    async fn session(&mut self) -> Result<Session> {
        let wait = secs(25);
        timeout(wait, self.sessions.recv())
            .await
            .map_err(|_| anyhow!("service did not open an authenticated session within {wait:?}"))?
            .ok_or_else(|| anyhow!("teacher listener gone"))
    }

    fn wrong_pin(&self) -> String {
        let mut b = self.pin.clone().into_bytes();
        b[5] = b'0' + (b[5] - b'0' + 1) % 10;
        String::from_utf8(b).unwrap()
    }
}

async fn handle_conn(
    mut s: TcpStream,
    key: &str,
    pin: &str,
    sessions: UnboundedSender<Session>,
    pairs: UnboundedSender<std::result::Result<Value, String>>,
) -> Result<()> {
    s.set_nodelay(true)?;
    let first = timeout(secs(10), net::read_frame(&mut s)).await??.msg;
    if first["t"] == "pair_hello" {
        let offer = PairResult { key: key.into(), room: ROOM.into(), teacher: TEACHER.into() };
        let res = pair::pair_teacher(s, first, pin, &offer).await;
        let _ = pairs.send(res.as_ref().map(Value::clone).map_err(|e| format!("{e:#}")));
        return res.map(|_| ());
    }
    ensure!(first["t"] == "hello", "unexpected first frame {first}");
    let ns = first["nonce"].as_str().unwrap_or("").to_string();
    let nt = auth::nonce();
    let welcome = json!({"t": "welcome", "proof": auth::proof(key, "T", &ns), "nonce": nt,
        "teacher": TEACHER, "course": COURSE, "http": 47813});
    net::write_frame(&mut s, &welcome, &[]).await?;
    let a = timeout(secs(10), net::read_frame(&mut s)).await??.msg;
    ensure!(a["t"] == "auth" && auth::verify(key, "S", &nt, a["proof"].as_str().unwrap_or("")), "bad auth {a}");

    let (r, w) = s.into_split();
    let (mut sr, mut sw) = SessionKeys::derive(key, &ns, &nt, Role::Teacher).split(r, w);
    let (ftx, rx) = unbounded_channel();
    let (tx, mut wrx) = unbounded_channel::<(Value, Vec<u8>)>();
    tokio::spawn(async move {
        loop {
            match sr.read_frame().await {
                Ok(f) => {
                    if ftx.send(f).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    eprintln!("[fake teacher] session read ended: {e:#}");
                    break;
                }
            }
        }
    });
    tokio::spawn(async move {
        while let Some((m, b)) = wrx.recv().await {
            if sw.write_frame(&m, &b).await.is_err() {
                break;
            }
        }
    });
    let ping = tx.clone();
    tokio::spawn(async move {
        while ping.send((json!({"t": "ping"}), vec![])).is_ok() {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    let _ = sessions.send(Session { hello: first, rx, tx });
    Ok(())
}

// ---------------- scenario helpers ----------------

async fn pair_ok(agent: &mut Agent, t: &Teacher, admin: &str) -> Result<Value> {
    let r = agent
        .call(json!({"t": "svc_pair", "ip": "127.0.0.1", "port": t.port, "pin": t.pin, "admin": admin}))
        .await?;
    ensure!(r["ok"] == true, "svc_pair with right PIN failed: {r}");
    Ok(r)
}

/// Fresh service + fake teacher + agent (optionally said svc_hello as "alice"), paired, session open.
async fn paired_session(profile: u8, hello_first: bool) -> Result<(Service, Teacher, Agent, Session)> {
    let svc = Service::start(profile)?;
    let mut t = Teacher::start().await?;
    let mut agent = Agent::connect(&svc).await?;
    if hello_first {
        agent.hello("alice").await?;
    }
    pair_ok(&mut agent, &t, "").await?;
    let sess = t.session().await?;
    Ok((svc, t, agent, sess))
}

fn field<'a>(msg: &'a Value, name: &str) -> &'a Value {
    // hello/info fields may be flat (as in the stage-0 hello) or nested under "info"
    if msg[name].is_null() {
        &msg["info"][name]
    } else {
        &msg[name]
    }
}

async fn run(f: impl std::future::Future<Output = Result<()>>) {
    // serialize and build outside the time budget, so queueing/compiling never counts against a test
    let _serial: MutexGuard<'static, ()> = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    service_bin();
    let budget = secs(60);
    match timeout(budget, f).await {
        Ok(r) => r.unwrap(),
        Err(_) => panic!("test exceeded {budget:?}"),
    }
}

// ---------------- scenarios ----------------

/// §2.3 svc_state / svc_rooms on a fresh install: unpaired, room with pairing:true listed.
#[tokio::test]
async fn fresh_service_is_unpaired_and_lists_rooms() {
    run(async {
        let svc = Service::start(10)?;
        let t = Teacher::start().await?;
        let mut agent = Agent::connect(&svc).await?;
        let st = agent.state().await?;
        assert_eq!(st["paired"], false, "fresh state: {st}");
        assert_eq!(st["allowCommands"], true, "§2.2 allowCommands defaults to true: {st}");
        for k in ["room", "teacherName", "name", "host", "version"] {
            assert!(st[k].is_string(), "state.{k} must be a string: {st}");
        }
        assert!(st["connected"].is_boolean(), "state.connected must be bool: {st}");

        let kid = auth::key_id(&t.key);
        let deadline = Instant::now() + secs(15);
        loop {
            let r = agent.call(json!({"t": "svc_rooms"})).await?;
            let rooms = r["rooms"].as_array().ok_or_else(|| anyhow!("svc_rooms_r without rooms array: {r}"))?;
            if let Some(room) = rooms.iter().find(|x| x["kid"] == kid.as_str()) {
                assert_eq!(room["ip"], "127.0.0.1", "{room}");
                assert_eq!(room["room"], ROOM, "{room}");
                assert_eq!(room["teacher"], TEACHER, "{room}");
                assert_eq!(room["course"], COURSE, "{room}");
                assert_eq!(room["pairing"], true, "{room}");
                return Ok(());
            }
            if Instant::now() > deadline {
                bail!("fake teacher's room never listed; last reply {r}");
            }
        }
    })
    .await
}

/// §2.3 svc_pair + §1.4: wrong PIN fails and leaves the service unpaired; right PIN stores the key.
#[tokio::test]
async fn pairing_with_wrong_then_right_pin() {
    run(async {
        let svc = Service::start(11)?;
        let mut t = Teacher::start().await?;
        let mut agent = Agent::connect(&svc).await?;

        let r = agent
            .call(json!({"t": "svc_pair", "ip": "127.0.0.1", "port": t.port, "pin": t.wrong_pin(), "admin": ""}))
            .await?;
        assert_eq!(r["ok"], false, "wrong PIN must fail: {r}");
        assert!(r["error"].is_string(), "failed svc_pair_r should carry error: {r}");
        let teacher_side = timeout(secs(20), t.pairs.recv()).await?.unwrap();
        assert!(teacher_side.is_err(), "teacher must not accept a wrong PIN: {teacher_side:?}");
        assert_eq!(agent.state().await?["paired"], false);
        assert_ne!(svc.config()["key"], t.key.as_str(), "key stored after a wrong PIN");

        pair_ok(&mut agent, &t, "").await?;
        let teacher_side = timeout(secs(5), t.pairs.recv()).await?.unwrap();
        assert!(teacher_side.is_ok(), "teacher side of pairing: {teacher_side:?}");
        let st = agent.state().await?;
        assert_eq!(st["paired"], true, "{st}");
        assert_eq!(st["room"], ROOM, "{st}");
        assert_eq!(svc.config()["key"], t.key.as_str(), "config file must hold the classroom key");
        Ok(())
    })
    .await
}

/// §1.2 + §2.3: after pairing the service opens an encrypted session; the agent's user reaches
/// the teacher in `hello` or in a later `info`.
#[tokio::test]
async fn paired_service_opens_encrypted_session_and_reports_agent_user() {
    run(async {
        let (_svc, _t, mut agent, mut sess) = paired_session(12, false).await?;
        assert_eq!(sess.hello["t"], "hello");
        assert!(field(&sess.hello, "host").is_string(), "hello lacks machine info: {}", sess.hello);

        if field(&sess.hello, "user") != "alice" {
            agent.hello("alice").await?;
            let deadline = Instant::now() + secs(10);
            loop {
                let f = recv_t(&mut sess.rx, "info", deadline.saturating_duration_since(Instant::now())).await?;
                if field(&f.msg, "user") == "alice" {
                    break;
                }
            }
        }

        // state reflects the teacher connection
        let deadline = Instant::now() + secs(10);
        loop {
            let st = agent.state().await?;
            if st["connected"] == true {
                assert_eq!(st["teacher"]["name"], TEACHER, "{st}");
                assert_eq!(st["teacher"]["course"], COURSE, "{st}");
                break;
            }
            ensure!(Instant::now() < deadline, "state.connected never became true: {st}");
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        Ok(())
    })
    .await
}

/// §2.3: other frames are forwarded unchanged in both directions, binary part included.
#[tokio::test]
async fn frames_forwarded_both_ways() {
    run(async {
        let (_svc, _t, mut agent, mut sess) = paired_session(13, true).await?;
        let bin: Vec<u8> = (0..=255u8).cycle().take(70_000).collect();
        let chat = json!({"t": "chat", "text": "hi"});
        sess.send(chat.clone(), &bin);
        let f = recv_t(&mut agent.rx, "chat", secs(10)).await?;
        assert_eq!(f.msg, chat);
        assert!(f.bin == bin, "binary part changed ({} bytes vs {})", f.bin.len(), bin.len());

        let hand = json!({"t": "hand", "on": true});
        agent.send(hand.clone(), b"xyz").await?;
        let f = recv_t(&mut sess.rx, "hand", secs(10)).await?;
        assert_eq!(f.msg, hand);
        assert_eq!(f.bin, b"xyz");
        Ok(())
    })
    .await
}

fn elevated() -> bool {
    if cfg!(windows) {
        Command::new("net").arg("session").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
    } else {
        Command::new("id").arg("-u").output().is_ok_and(|o| o.stdout.starts_with(b"0"))
    }
}

/// §2.3: service-handled types are never forwarded to the agent. Only harmless ones are sent:
/// `update` always; `time` (with invalid fields) only when not elevated, so it can't set the clock.
#[tokio::test]
async fn service_only_types_are_not_forwarded() {
    run(async {
        let (_svc, _t, mut agent, sess) = paired_session(14, true).await?;
        sess.send(json!({"t": "update", "url": "http://127.0.0.1:9/none", "version": "0.0.0-e2e"}), &[]);
        let mut sent = vec!["update"];
        if !elevated() {
            sess.send(json!({"t": "time", "ms": "not-a-time", "iso": "not-a-time"}), &[]);
            sent.push("time");
        }
        // marker proves forwarding is live, so absence of the others is meaningful
        sess.send(json!({"t": "chat", "text": "marker"}), &[]);
        let got = collect(&mut agent.rx, secs(3)).await;
        let ts = types(&got);
        assert!(ts.contains(&"chat".to_string()), "marker chat not forwarded: {ts:?}");
        for t in sent {
            assert!(!ts.contains(&t.to_string()), "'{t}' was forwarded to the agent: {ts:?}");
        }
        Ok(())
    })
    .await
}

/// §2.3 `command`: blocked with an `err` to the teacher when allowCommands=false, forwarded when true.
#[tokio::test]
async fn command_respects_allow_commands() {
    run(async {
        let (_svc, _t, mut agent, mut sess) = paired_session(15, true).await?;
        let r = agent.call(json!({"t": "svc_cfg_set", "admin": "", "patch": {"allowCommands": false}})).await?;
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(agent.state().await?["allowCommands"], false);

        let cmd = json!({"t": "command", "id": 1, "cmd": "echo lanlab-e2e"});
        sess.send(cmd.clone(), &[]);
        let e = recv_t(&mut sess.rx, "err", secs(10)).await?.msg;
        assert_eq!(e["what"], "command", "{e}");
        assert!(e["error"].is_string(), "{e}");
        let ts = types(&collect(&mut agent.rx, secs(2)).await);
        assert!(!ts.contains(&"command".to_string()), "blocked command reached the agent: {ts:?}");

        let r = agent.call(json!({"t": "svc_cfg_set", "admin": "", "patch": {"allowCommands": true}})).await?;
        assert_eq!(r["ok"], true, "{r}");
        sess.send(cmd.clone(), &[]);
        let f = recv_t(&mut agent.rx, "command", secs(10)).await?;
        assert_eq!(f.msg, cmd);
        Ok(())
    })
    .await
}

/// §2.3 svc_unpair / svc_cfg_set newAdmin / svc_check_admin: admin password gates unpairing.
#[tokio::test]
async fn unpair_requires_admin_password() {
    run(async {
        let svc = Service::start(16)?;
        let t = Teacher::start().await?;
        let mut agent = Agent::connect(&svc).await?;
        pair_ok(&mut agent, &t, "").await?;

        let r = agent.call(json!({"t": "svc_unpair", "admin": "wrong"})).await?;
        assert_eq!(r["ok"], false, "{r}");
        assert_eq!(agent.state().await?["paired"], true);

        let r = agent.call(json!({"t": "svc_cfg_set", "admin": "wrong", "patch": {"newAdmin": "x"}})).await?;
        assert_eq!(r["ok"], false, "cfg_set with wrong admin must fail: {r}");
        let r = agent.call(json!({"t": "svc_cfg_set", "admin": "", "patch": {"newAdmin": "s3cret"}})).await?;
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(agent.call(json!({"t": "svc_check_admin", "password": "s3cret"})).await?["ok"], true);
        assert_eq!(agent.call(json!({"t": "svc_check_admin", "password": ""})).await?["ok"], false);

        let r = agent.call(json!({"t": "svc_unpair", "admin": ""})).await?;
        assert_eq!(r["ok"], false, "old (empty) admin password must no longer work: {r}");
        assert_eq!(agent.state().await?["paired"], true);

        let r = agent.call(json!({"t": "svc_unpair", "admin": "s3cret"})).await?;
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(agent.state().await?["paired"], false);
        assert_ne!(svc.config()["key"], t.key.as_str(), "key still stored after unpair");
        Ok(())
    })
    .await
}

/// §2.3 "One agent at a time": a new agent connection replaces the old one.
#[tokio::test]
async fn second_agent_replaces_first() {
    run(async {
        let (svc, _t, mut first, sess) = paired_session(17, true).await?;
        let mut second = Agent::connect(&svc).await?;
        second.hello("bob").await?;
        sess.send(json!({"t": "chat", "text": "to-current"}), &[]);
        let f = recv_t(&mut second.rx, "chat", secs(10)).await?;
        assert_eq!(f.msg["text"], "to-current");
        let ts = types(&collect(&mut first.rx, secs(2)).await);
        assert!(!ts.contains(&"chat".to_string()), "replaced agent still receives teacher frames: {ts:?}");
        Ok(())
    })
    .await
}

// ---------------- hostile LAN / local peers (security audit) ----------------
// Profiles 7-9 (10-17 above, 18-20 in update.rs; 0 is the installed service's IPC port).

/// Beacons repeating our teacher's kid from other addresses (a dead one and a hostile one that answers
/// with a bad proof), sent every 10 ms so they are heard before the real beacon in nearly every listen
/// window. The service must still reach and authenticate the real teacher.
#[tokio::test]
async fn spoofed_beacons_with_our_kid_do_not_block_the_real_teacher() {
    run(async {
        // other loopback addresses so (ip, kid) differs from the real teacher's 127.0.0.1
        let (Ok(udp), Ok(hostile)) = (UdpSocket::bind("127.0.0.2:0").await, TcpListener::bind("127.0.0.2:0").await) else {
            eprintln!("SKIP: cannot bind 127.0.0.2 on this platform");
            return Ok(());
        };
        let dead_port = std::net::TcpListener::bind("127.0.0.3:0")?.local_addr()?.port(); // dropped: refuses
        let udp3 = UdpSocket::bind("127.0.0.3:0").await?;

        let svc = Service::start(7)?;
        let mut t = Teacher::start().await?;
        let kid = auth::key_id(&t.key);
        let spoof = |port: u16| {
            serde_json::to_vec(&Beacon {
                lanlab: 2,
                ch: 9,
                room: ROOM.into(),
                teacher: "Impostor".into(),
                course: COURSE.into(),
                port,
                http: 47813,
                kid: kid.clone(),
                pairing: true,
            })
            .unwrap()
        };
        let hostile_port = hostile.local_addr()?.port();
        let (d2, d3) = (spoof(hostile_port), spoof(dead_port));
        tokio::spawn(async move {
            loop {
                let _ = udp.send_to(&d2, ("127.0.0.1", labcore::DISCOVERY_PORT)).await;
                let _ = udp3.send_to(&d3, ("127.0.0.1", labcore::DISCOVERY_PORT)).await;
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        });
        let contacted = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let c = contacted.clone();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = hostile.accept().await {
                c.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                tokio::spawn(async move {
                    if let Ok(Ok(f)) = timeout(Duration::from_secs(5), net::read_frame(&mut s)).await {
                        let ns = f.msg["nonce"].as_str().unwrap_or("").to_string();
                        // proof made with the wrong key: the impostor does not know the classroom key
                        let bad = auth::proof(&auth::new_classroom_key(), "T", &ns);
                        let _ = net::write_frame(&mut s, &json!({"t": "welcome", "proof": bad, "nonce": auth::nonce(),
                            "teacher": "Impostor", "course": COURSE, "http": 47813}), &[]).await;
                    }
                });
            }
        });

        let mut agent = Agent::connect(&svc).await?;
        agent.hello("alice").await?;
        pair_ok(&mut agent, &t, "").await?;
        let sess = t.session().await?;
        assert_eq!(sess.hello["t"], "hello");
        eprintln!("hostile spoof contacted {} time(s)", contacted.load(std::sync::atomic::Ordering::SeqCst));

        let deadline = Instant::now() + secs(10);
        loop {
            let st = agent.state().await?;
            if st["connected"] == true {
                assert_eq!(st["teacher"]["name"], TEACHER, "connected to the impostor: {st}");
                assert_eq!(st["teacher"]["ip"], "127.0.0.1", "{st}");
                break;
            }
            ensure!(Instant::now() < deadline, "state.connected never became true: {st}");
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        Ok(())
    })
    .await
}

/// IPC accept loop: clients that connect and reset at once (RST via zero linger), or send half a
/// header / an over-limit header and reset, must not stop the service from serving the next agent.
#[tokio::test]
async fn ipc_survives_clients_that_reset_abruptly() {
    run(async {
        let mut svc = Service::start(8)?;
        for i in 0..40 {
            let mut s = TcpStream::connect(("127.0.0.1", svc.ipc)).await?;
            match i % 3 {
                1 => s.write_all(&[0, 0, 0]).await?,
                2 => s.write_all(&[0xff; 8]).await?,
                _ => {}
            }
            #[allow(deprecated)]
            s.set_linger(Some(Duration::ZERO))?;
            drop(s);
        }
        // burst of connects reset before the service gets to accept them
        let mut burst = vec![];
        for _ in 0..20 {
            burst.push(TcpStream::connect(("127.0.0.1", svc.ipc)).await?);
        }
        for s in burst {
            #[allow(deprecated)]
            s.set_linger(Some(Duration::ZERO))?;
            drop(s);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(svc.child.try_wait()?.is_none(), "service exited after abrupt IPC resets");
        let mut agent = Agent::connect(&svc).await?;
        let st = timeout(secs(10), agent.state()).await.map_err(|_| anyhow!("svc_state unanswered after resets"))??;
        assert_eq!(st["paired"], false, "{st}");
        Ok(())
    })
    .await
}

/// Teacher `set_admin` sets the admin password checked by svc_check_admin (and persists it).
#[tokio::test]
async fn teacher_set_admin_changes_admin_password() {
    run(async {
        let (svc, _t, mut agent, sess) = paired_session(9, true).await?;
        assert_eq!(agent.call(json!({"t": "svc_check_admin", "password": ""})).await?["ok"], true, "default admin is empty");
        let before = svc.config()["admin"].clone();

        sess.send(json!({"t": "set_admin", "password": "p"}), &[]);
        let deadline = Instant::now() + secs(10);
        while agent.call(json!({"t": "svc_check_admin", "password": "p"})).await?["ok"] != true {
            ensure!(Instant::now() < deadline, "set_admin from the teacher never took effect");
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert_eq!(agent.call(json!({"t": "svc_check_admin", "password": ""})).await?["ok"], false, "old empty password still accepted");
        // saved right after the in-memory change: allow a moment for the file write
        let deadline = Instant::now() + secs(5);
        while svc.config()["admin"] == before {
            ensure!(Instant::now() < deadline, "new admin hash not saved to studentd.json (still {before})");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        // the teacher re-sends it on every join: same password again must keep working
        sess.send(json!({"t": "set_admin", "password": "p"}), &[]);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(agent.call(json!({"t": "svc_check_admin", "password": "p"})).await?["ok"], true);
        let r = agent.call(json!({"t": "svc_unpair", "admin": ""})).await?;
        assert_eq!(r["ok"], false, "unpair with the old password: {r}");
        Ok(())
    })
    .await
}

/// The admin password the teacher sets must stay inside the service.
#[tokio::test]
async fn set_admin_password_is_not_forwarded_to_agent() {
    run(async {
        let (_svc, _t, mut agent, sess) = paired_session(6, true).await?;
        sess.send(json!({"t": "set_admin", "password": "p"}), &[]);
        // marker proves forwarding is live, so absence of set_admin is meaningful
        sess.send(json!({"t": "chat", "text": "marker"}), &[]);
        let got = collect(&mut agent.rx, secs(3)).await;
        let ts = types(&got);
        assert!(ts.contains(&"chat".to_string()), "marker chat not forwarded: {ts:?}");
        // set_admin carries the admin password in clear; the agent runs as the student, so it must stay in the service.
        let leaked: Vec<&Frame> = got.iter().filter(|f| f.msg["t"] == "set_admin").collect();
        assert!(leaked.is_empty(), "set_admin (with password {:?}) was forwarded to the agent", leaked[0].msg["password"]);
        Ok(())
    })
    .await
}
