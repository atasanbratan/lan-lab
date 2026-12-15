//! End-to-end tests for signed student updates (spec stage3 §4, §6, §7): `lanlab-studentd console`
//! (debug build) with `LANLAB_VENDOR_PUB` = a test key and `LANLAB_UPDATE_DRYRUN=1`, a fake teacher,
//! and a tiny HTTP server serving a dummy installer.
//!
//! Harness copied from tests/studentd.rs (same serialization and timing conventions). IPC profiles 18-20
//! (studentd caps LANLAB_PROFILE at 20), never colliding with that file's 10-17.
#![allow(dead_code)]

use anyhow::{anyhow, ensure, Context, Result};
use labcore::auth;
use labcore::license::{generate_keypair, sign_file};
use labcore::net::{self, Beacon, Frame};
use labcore::pair::{self, PairResult};
use labcore::secure::{Role, SessionKeys};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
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
    fn start(profile: u8, envs: &[(&str, &str)]) -> Result<Service> {
        let bin = service_bin();
        let dir = std::env::temp_dir().join(format!("lanlab-e2e-upd-{}-{profile}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir)?;
        let mut child = Command::new(&bin)
            .arg("console")
            .env("LANLAB_STUDENTD_DIR", &dir)
            .env("LANLAB_PROFILE", profile.to_string())
            .envs(envs.iter().copied())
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
        assert_eq!(svc.ipc, 47830 + profile as u16, "Â§2.2: IPC port = 47830 + LANLAB_PROFILE");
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
async fn paired_session(profile: u8, hello_first: bool, envs: &[(&str, &str)]) -> Result<(Service, Teacher, Agent, Session)> {
    let svc = Service::start(profile, envs)?;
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
    let budget = secs(120);
    match timeout(budget, f).await {
        Ok(r) => r.unwrap(),
        Err(_) => panic!("test exceeded {budget:?}"),
    }
}

// ---------------- update scenarios ----------------

const NAME: &str = "x-setup.exe";

fn installer() -> Vec<u8> {
    let mut b = b"MZ-lanlab-e2e-dummy-installer\n".to_vec();
    b.extend((0..200_000u32).map(|i| (i * 31 % 253) as u8));
    b
}

/// Minimal HTTP/1.0-style server: `GET /<NAME>` -> 200 with `body`, anything else -> 404.
async fn serve(body: Vec<u8>) -> Result<u16> {
    let l = TcpListener::bind("127.0.0.1:0").await?;
    let port = l.local_addr()?.port();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            let body = body.clone();
            tokio::spawn(async move {
                let mut req = Vec::new();
                let mut buf = [0u8; 1024];
                while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => req.extend_from_slice(&buf[..n]),
                    }
                }
                let line = String::from_utf8_lossy(&req).lines().next().unwrap_or("").to_string();
                eprintln!("[http] {line}");
                let ok = line.split(' ').nth(1) == Some(&format!("/{NAME}"));
                let (status, body) = if ok { ("200 OK", body) } else { ("404 Not Found", b"not found".to_vec()) };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = s.write_all(head.as_bytes()).await;
                let _ = s.write_all(&body).await;
                let _ = s.shutdown().await;
            });
        }
    });
    Ok(port)
}

struct Setup {
    _svc: Service,
    _t: Teacher,
    agent: Agent,
    sess: Session,
    sk: String,
    url: String,
    body: Vec<u8>,
}

async fn setup(profile: u8) -> Result<Setup> {
    let (sk, pk) = generate_keypair();
    let body = installer();
    let port = serve(body.clone()).await?;
    let envs = [("LANLAB_VENDOR_PUB", pk.as_str()), ("LANLAB_UPDATE_DRYRUN", "1")];
    let (svc, t, agent, sess) = paired_session(profile, true, &envs).await?;
    Ok(Setup { _svc: svc, _t: t, agent, sess, sk, url: format!("http://127.0.0.1:{port}/{NAME}"), body })
}

impl Setup {
    /// Send `update` and wait for `update_r`; also checks it never reached the agent.
    async fn update(&mut self, version: &str, sig: &str) -> Result<Value> {
        let msg = json!({"t": "update", "version": version, "url": self.url, "sig": sig, "name": NAME});
        self.sess.send(msg, &[]);
        let r = recv_t(&mut self.sess.rx, "update_r", secs(30)).await?.msg;
        // marker proves forwarding is live, so the absence of `update` is meaningful
        self.sess.send(json!({"t": "chat", "text": "marker"}), &[]);
        let ts = types(&collect(&mut self.agent.rx, secs(2)).await);
        ensure!(ts.contains(&"chat".to_string()), "marker chat not forwarded: {ts:?}");
        ensure!(!ts.contains(&"update".to_string()), "§2.3/§4: 'update' was forwarded to the agent: {ts:?}");
        Ok(r)
    }

    fn good_sig(&self) -> String {
        sign_file(&self.body, "99.0.0", &self.sk).unwrap()
    }
}

fn assert_refused(r: &Value, why: &str) {
    assert_eq!(r["ok"], false, "{why} must be refused: {r}");
    assert!(r["error"].is_string(), "§4 refused update_r should carry error: {r}");
}

/// §4 + §7: good signature from the (test) vendor key and newer version -> ok, dryRun.
#[tokio::test]
async fn signed_newer_update_accepted_in_dry_run() {
    run(async {
        let mut s = setup(20).await?;
        let r = s.update("99.0.0", &s.good_sig()).await?;
        assert_eq!(r["ok"], true, "good update refused: {r}");
        assert_eq!(r["dryRun"], true, "§7 LANLAB_UPDATE_DRYRUN=1 must report dryRun:true: {r}");
        Ok(())
    })
    .await
}

/// §4: a bad signature is refused and reported; a good one afterwards still works.
#[tokio::test]
async fn bad_signature_refused() {
    run(async {
        let mut s = setup(18).await?;
        let (other_sk, _) = generate_keypair();
        let wrong_key = sign_file(&s.body, "99.0.0", &other_sk).unwrap();
        assert_refused(&s.update("99.0.0", &wrong_key).await?, "signature by another key");

        let mut other = s.body.clone();
        other[0] ^= 1;
        let wrong_bytes = sign_file(&other, "99.0.0", &s.sk).unwrap();
        assert_refused(&s.update("99.0.0", &wrong_bytes).await?, "signature over other bytes");

        assert_refused(&s.update("99.0.0", "00").await?, "junk signature");
        assert_refused(&s.update("99.0.0", "").await?, "empty signature");

        let r = s.update("99.0.0", &s.good_sig()).await?;
        assert_eq!(r["ok"], true, "good update after refusals: {r}");
        Ok(())
    })
    .await
}

/// §4: version must be newer than the service's own.
#[tokio::test]
async fn not_newer_version_refused() {
    run(async {
        let mut s = setup(19).await?;
        let sig = s.good_sig();
        assert_refused(&s.update("0.0.1", &sig).await?, "older version 0.0.1");
        let own = s.agent.state().await?["version"].as_str().unwrap_or("").to_string();
        ensure!(!own.is_empty(), "svc_state.version missing");
        assert_refused(&s.update(&own, &sig).await?, "same version as the service");
        let r = s.update("99.0.0", &sig).await?;
        assert_eq!(r["ok"], true, "newer version with same sig: {r}");
        Ok(())
    })
    .await
}
