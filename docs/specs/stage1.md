# Stage 1 spec — secure channel, rooms, pairing, student service, packaging

This is the contract between implementation and tests. Names below are **exact**; tests are written against them.
Anything not named here is free for the implementer to choose.

## 1. `labcore` additions

### 1.1 Classroom key and key id — `labcore::auth`

```rust
pub fn new_classroom_key() -> String;          // 64 lowercase hex chars (32 random bytes)
pub fn key_id(key: &str) -> String;            // first 16 hex chars of SHA-256("lanlab-kid|" + key)
pub fn new_pin() -> String;                    // exactly 6 ASCII digits, uniformly random, may start with 0
```
Existing `proof`, `verify`, `nonce`, `hash_password`, `random_key` keep working unchanged.
Since stage 5 `hash_password(salt, pw)` returns `"scrypt1$" + hex(scrypt(pw, salt, log_n 14, r 8, p 1, 32 bytes))`;
`verify_password(salt, pw, stored) -> bool` accepts that and the old bare-hex SHA-256 format, and
`hash_is_current(stored) -> bool` is false for the old one. Teacher login and the student service re-hash an old-format
hash on the next successful check.

### 1.2 Encrypted control channel — new module `labcore::secure`

After the existing handshake (`hello{nonce}` → `welcome{proof,nonce}` → `auth{proof}`) both sides wrap their
stream halves. Every later frame on the wire is:

```
u32 BE ciphertext_len | ciphertext
ciphertext = ChaCha20-Poly1305(key_dir, nonce = u64 LE counter || 4 zero bytes, plaintext = old frame bytes)
old frame bytes = u32 BE json_len | u32 BE bin_len | json | bin      (exactly what net::write_frame writes)
```
* Keys: HKDF-SHA256, `salt = nonce_s + nonce_t` (the two hex strings concatenated, as bytes), `ikm = the classroom key string as UTF-8 bytes (the 64 hex chars, not decoded)`,
  info `"lanlab/2 t->s"` (teacher→student) and `"lanlab/2 s->t"` (student→teacher), 32 bytes each.
* Counter starts at 0 per direction and increments per frame. A frame that fails to decrypt, arrives out of order,
  or exceeds `8 + net::MAX_JSON + net::MAX_BIN + 16` bytes is an error (the connection must be dropped).

```rust
pub enum Role { Teacher, Student }
pub struct SessionKeys { /* private */ }
impl SessionKeys {
    pub fn derive(classroom_key: &str, nonce_s: &str, nonce_t: &str, role: Role) -> SessionKeys;
}
pub struct SecureReader<R> { /* private */ }
pub struct SecureWriter<W> { /* private */ }
impl SessionKeys {
    pub fn split<R, W>(self, r: R, w: W) -> (SecureReader<R>, SecureWriter<W>);
}
impl<R: tokio::io::AsyncRead + Unpin> SecureReader<R> {
    pub async fn read_frame(&mut self) -> anyhow::Result<crate::net::Frame>;
}
impl<W: tokio::io::AsyncWrite + Unpin> SecureWriter<W> {
    pub async fn write_frame(&mut self, msg: &serde_json::Value, bin: &[u8]) -> anyhow::Result<()>;
}
```
A `SessionKeys` derived with `Role::Teacher` writes with the t->s key and reads with s->t; `Role::Student` the reverse.
`read_frame` applies the same validation as `net::read_frame` (size limits, JSON object with string `t`).

### 1.3 Beacon v2 and rooms — `labcore::net`

Beacon JSON (teacher → UDP broadcast to `DISCOVERY_PORT` once a second):
```json
{"lanlab":2,"ch":7,"room":"Lab 3","teacher":"Ms. Carter","course":"English B1","port":47812,"http":47813,"kid":"<16 hex>","pairing":false}
```
```rust
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Beacon { pub lanlab: u8, pub ch: u8, pub room: String, pub teacher: String, pub course: String,
                    pub port: u16, pub http: u16, pub kid: String, pub pairing: bool }
impl Beacon { pub fn parse(bytes: &[u8]) -> Option<Beacon>; }   // None unless valid JSON with lanlab == 2
/// Listen on DISCOVERY_PORT for `timeout`; every distinct (ip, kid) once, latest beacon wins.
pub fn listen_beacons(timeout: std::time::Duration) -> Vec<(std::net::Ipv4Addr, Beacon)>;
/// Lowest channel in 1..=250 not used by any beacon whose kid != own_kid; `preferred` wins if free.
pub fn pick_free_channel(seen: &[Beacon], own_kid: &str, preferred: Option<u8>) -> u8;
```
Students connect only to a teacher whose beacon `kid == key_id(stored key)` (channel is taken from that beacon).
The old `discover(channel, …)` is removed.

### 1.4 PIN pairing — new module `labcore::pair`

SPAKE2 (crate `spake2`, `Ed25519Group`), password = the 6-digit PIN, identities `b"lanlab-student"` / `b"lanlab-teacher"`.
Runs on the teacher's control port as an alternative first message.

```
S → T  {"t":"pair_hello","spake":"<hex>","info":{"host","user","os","macs","mid","ver"}}
T → S  {"t":"pair_offer","spake":"<hex>","box":"<hex>"}       box = AEAD(k_pair, nonce 0, JSON {"key","room","teacher"})
S → T  {"t":"pair_done","confirm":"<hex>"}                     confirm = HMAC-SHA256(k_confirm, "student-ok")
T → S  {"t":"pair_result","ok":true}   (or ok:false + "error")
```
`k_pair`, `k_confirm` = HKDF-SHA256(ikm = SPAKE2 shared secret, no salt, info "lanlab/pair box" / "lanlab/pair confirm").
Wrong PIN ⇒ the student cannot open `box` and the teacher cannot verify `confirm`.

```rust
pub struct PairResult { pub key: String, pub room: String, pub teacher: String }
/// Student side over an already-connected stream (plain frames). Errors on wrong PIN / timeout (15 s).
pub async fn pair_student<S: AsyncRead + AsyncWrite + Unpin>(stream: S, pin: &str, info: serde_json::Value) -> anyhow::Result<PairResult>;
/// Teacher side, called after reading the first frame `hello` (t == "pair_hello").
/// Returns Ok(info) when the student confirmed, Err on wrong PIN / protocol error.
pub async fn pair_teacher<S: AsyncRead + AsyncWrite + Unpin>(stream: S, hello: serde_json::Value, pin: &str,
        offer: &PairResult) -> anyhow::Result<serde_json::Value>;
```
Teacher policy (in the teacher app, not labcore): pairing only while "Add computers" is open; a new PIN is drawn each time
it opens; after 3 failed attempts the PIN is replaced; each successful pairing is listed in the dialog.

## 2. Student = service + agent

### 2.1 Processes
* **`lanlab-studentd`** (new crate `crates/studentd`, binary name `lanlab-studentd`): runs as a Windows service
  (`LanLabStudent`, auto-start, LocalSystem) or a systemd system service (`lanlab-studentd.service`, root).
  It owns the classroom key, the teacher connection (discovery, handshake, encryption, pairing) and privileged actions.
  CLI: `lanlab-studentd console` (foreground, for dev/tests), `install`, `uninstall`, `run-service` (Windows SCM entry).
* **`lanlab-student`** (existing Tauri app) = the **agent**: UI, screen capture, input injection, audio/video. It never
  talks to the teacher's control port; it connects to the service over local IPC.
* Windows: the service starts the agent in the active console session (`WTSQueryUserToken` + `CreateProcessAsUserW`)
  and restarts it within 5 s if it exits. Ubuntu: agent starts via `/etc/xdg/autostart/lanlab-student.desktop`.

### 2.2 Paths and profiles
* Service config: Windows `%ProgramData%\LanLab\studentd.json` in a directory readable only by SYSTEM and Administrators;
  Linux `/var/lib/lanlab/studentd.json`, dir mode 0700 root. Override with env `LANLAB_STUDENTD_DIR` (dev/tests).
* Env `LANLAB_PROFILE=n` (n = 0..20) shifts the IPC port to `47830 + n` and is passed to the agent.
* Config fields: `key` (classroom key, "" = unpaired), `room`, `teacher`, `name` (display name override), `salt`,
  `admin` (password hash, empty-password hash by default), `allowCommands` (bool, default true).
* Config files (`studentd.json`, `teacher.json`, `license.lic`) are written with `sys::write_atomic` (temp file, fsync,
  rename). A config that exists but does not parse is renamed to `<name>.bad-<unix seconds>` (logged) before defaults are
  used (`sys::load_json`).

### 2.3 IPC (agent ↔ service)
TCP `127.0.0.1:(47830 + profile)`, **plain** `net::write_frame`/`read_frame` frames. One agent at a time (a new agent
connection replaces the old one).

Agent → service, handled by the service (never forwarded):
| t | fields | reply (same `t` + `_r`) |
|---|---|---|
| `svc_hello` | `info:{user, local}` | `svc_hello_r {state}` |
| `svc_state` | – | `svc_state_r {state}` |
| `svc_rooms` | – | `svc_rooms_r {rooms:[{ip, room, teacher, course, kid, pairing}]}` (listens ~3 s) |
| `svc_pair` | `ip, port, pin, admin` | `svc_pair_r {ok, error?}`; `admin` must match when already paired |
| `svc_unpair` | `admin` | `svc_unpair_r {ok, error?}` |
| `svc_cfg_set` | `admin, patch{name?, allowCommands?, newAdmin?}` | `svc_cfg_set_r {ok, error?}` |
| `svc_check_admin` | `password` | `svc_check_admin_r {ok}` |

Admin password checks from the agent (`svc_pair` when paired, `svc_unpair`, `svc_cfg_set`, `svc_check_admin`,
`svc_diag`) run one at a time; a wrong password holds that turn for 1 s before the reply.

`state` = `{"paired":bool,"room":str,"teacherName":str,"connected":bool,"teacher":{name,course,ip,http}|null,"name":str,"host":str,"allowCommands":bool,"version":str}`.
The service pushes `{"t":"svc_state", state}` (no `_r`) to the agent whenever it changes.

Every other agent frame is forwarded to the teacher unchanged (with its binary part). Every teacher frame is forwarded to
the agent unchanged, **except**:
* handled by the service only: `set_admin` (student admin password), `device` (USB/CD policy), `time` (set clock), `power` (shutdown/reboot/logoff),
  `power_timeouts`, `update` (stage 3).
* `command` (remote command): forwarded only if `allowCommands`; otherwise the service answers the teacher
  `{"t":"err","what":"command","error":"disabled on this computer"}`.
* handled by the agent (forwarded like any other frame): `media_key` (§5), among the usual agent commands.
If no agent is connected, teacher frames other than the service-handled ones are dropped.
`hello` to the teacher uses the agent's `user`/`local` when known; when the agent connects later the service sends the
teacher `{"t":"info", ...same fields as hello info}`. The teacher updates the student's info on `info`.

### 2.4 Pairing UX (student agent)
Unpaired: window shows "Join a classroom" with the room list (`svc_rooms`, refresh button) — rooms with `pairing:true`
first — then a 6-digit PIN field. Paired: re-pairing is in the tray menu and requires the admin password.

## 3. Teacher changes
* Config: `key` = `new_classroom_key()` (migrate: if the stored key is shorter than 64 chars, replace it), `room` (string).
* On login: listen to beacons ~2.5 s, choose `pick_free_channel(seen, own kid, last channel)`, persist it.
  The channel field disappears from the login form.
* Beacon v2 with `pairing:true` while "Add computers" is open.
* Encrypted session after `auth` (`labcore::secure`), both directions.
* "Add computers" dialog: big PIN, room name, list of computers paired in this session, Close.
* Settings → Classroom: Room name. Status bar shows `Room · Channel N` (no classroom key).
* Handles `info` from students (updates name/user/ip).

## 4. Packaging & CI
* Identifiers `app.lanlab.teacher` / `app.lanlab.student`; macOS code paths, config and CI jobs are removed.
* Windows: NSIS, per-machine install, `webviewInstallMode: embedBootstrapper`. Student installer copies
  `lanlab-studentd.exe` next to the agent, runs `lanlab-studentd install` (creates + starts the service) and adds
  inbound firewall rules for both programs; uninstall reverses this. Teacher installer adds firewall rules.
* Ubuntu `.deb`: student package installs `/usr/bin/lanlab-studentd`, the systemd unit (enabled + started), the xdg
  autostart entry, sets `WaylandEnable=false` in `/etc/gdm3/custom.conf` (a reboot/re-login makes it effective),
  and `ufw allow` rules if ufw is active. Teacher package adds ufw rules.
* Firewall ports: UDP 47811 (beacon), TCP 47812 (control), TCP 47813 (media HTTP), UDP 47820/47821 (multicast).
* CI (`.github/workflows/ci.yml`, on push + pull_request): ubuntu-22.04 and windows-latest —
  `npm ci && npm test && npm run build` in `frontend`, `cargo test --workspace`, then build both Tauri bundles.
* Release (`release.yml`, on `v*` tags only): same builds, uploads installers to the GitHub release.

## 5. Authenticated class audio/video (multicast)

The channel is public (beacon), so every multicast packet carries a tag; receivers drop packets that don't verify
**before** any per-sender state (audio peer, video assembler) is touched, and drop everything while they have no key.

* Key: 32 random bytes, `labcore::net::MediaKey::random()`, generated by the teacher once per app run (first login).
* Distribution, teacher → student over the encrypted control channel, right after `auth` (and again whenever the
  student sends `info`, i.e. its agent (re)connected to the service; and on any future key change):
  `{"t":"media_key","key":"<64 lowercase hex>"}`. The service forwards it to the agent; the agent hands it to its audio
  and video engines (one shared key) and does not show it in the UI. A key that is not 64 hex chars is ignored
  (agent replies `err` with `what:"media_key"`). Students that send media (voice, demo/screen cast) use the same key.
* Packets (tag = first 8 bytes of HMAC-SHA256(key, all bytes before the tag)):
```
audio  UDP 239.77.ch.group:47820  'L' 'A' ch group | sender u32 LE | seq u32 LE | pcm i16 LE ... | tag[8]
video  UDP 239.78.ch.group:47821  'L' 'V' ch group | frame u32 LE | idx u16 LE | count u16 LE | jpeg part | tag[8]
```
* Audio: per sender, a packet whose `seq` is not ahead of the last accepted one (mod 2^32, less than 2^31 ahead) is
  dropped (no duplicates/replays while the sender is live).
* Video: frames are reassembled per (source IP, group); `video::Assembler::push` takes the packet **without** its tag.
* No key ⇒ the engines send nothing.
* Compatibility: wire-incompatible with builds before this change (old receivers would see 8 extra bytes, new ones drop
  old packets); teacher and students must run the same version (students update from the teacher, stage 3).
* `labcore::net`: `pub const MEDIA_TAG: usize = 8;` `MediaKey { random(), hex(), set_hex(&str) -> bool,
  seal(&mut Vec<u8>) -> bool, open(&[u8]) -> Option<&[u8]> }`; `Audio::new(ch, iface, key)`,
  `VideoTx::new(ch, iface, key)`, `VideoRx::new(ch, iface, key, on_frame)`.
* Limit: the key is shared by all authenticated students, so it stops outsiders (not paired with this classroom),
  not a paired student who extracts the key from its own agent.

## 6. Acceptance (tests must show)
1. Secure channel round-trips frames both ways; tampered/reordered/oversized frames fail; wrong key cannot decrypt.
2. Pairing succeeds with the right PIN and yields the teacher's key/room; wrong PIN fails on both sides.
3. `key_id`, `new_pin`, `new_classroom_key`, `Beacon::parse`, `pick_free_channel` behave as specified.
4. `lanlab-studentd console` with a temp `LANLAB_STUDENTD_DIR` and a fake teacher (built from labcore public API):
   rooms list, pairing via `svc_pair`, encrypted session, forwarding both ways, service-only types not forwarded,
   `command` blocked when `allowCommands` is false, admin password required for unpair.
