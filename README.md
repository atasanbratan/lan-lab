# LanLab — digital language lab

A Windows 10/11 and Ubuntu 22.04/24.04 (Xorg) rewrite of a classroom language-lab system in Rust + Tauri, laid out like ArtCraft: a Cargo workspace in `crates/`, one React frontend in `frontend/`, dev launchers in `script/`, and release builds in `.github/workflows/`.

| Part | What it is |
|---|---|
| `crates/labcore` | Shared engine: LAN discovery, framed TCP control, classroom-key auth, multicast audio (mic → groups, mixing, WAV recording), screen/camera video, and OS controls (input lock and injection, power, Wake-on-LAN, URL/process filters, USB/CD-ROM policy, time, volume, resolution). |
| `crates/teacher` | **LanLab Teacher**: the console. It holds the class, serves media over HTTP and routes audio and video. |
| `crates/student` | **LanLab Student**: tray client. It joins the teacher on the same channel and carries out commands. |
| `frontend/` | Four pages: `teacher.html`, `student.html`, `editor.html` (exam editor), `whiteboard.html` (ePointer). |

## Teacher console layout

The layout follows the original program, with a modern look:

- **Top toolbar** (blue): Voice Demo, Broadcast, Oral training ▾, Group chat, Group teaching ▾, Multi Broadcast, Simultaneous translation, Role playing, Video, Camera broadcast, Screen Broadcast, Exam, Oral Exam, Class exercise, Self-learning, Communication ▾, Internet access control, Device Control, Web Demo, Tools ▾, Stop. You can choose which tools appear (Management ▾ → Customize toolbar), and non-admin accounts only see the tools they are allowed to use.
- **Student area**: students as icons, a list, or live screen thumbnails. Drag icons to match the room. Select with a rubber band or Ctrl/Shift-click. Double-click to rename, right-click for the full context menu (intercom, student demo, remote control, lock, class model save/load …).
- **Right panel**: view mode ▾, management ▾ and settings in the header. Below that is the function grid (Screen Monitoring, Remote Control, Remote Command, ePointer, Roll Call, Transfer Files, Start & Shutdown, Show/Hide Panel), or the panel of the activity that is running. At the bottom is the audio dock: Broadcast, Record, Play, Devices, speaker and mic sliders, and a level meter.
- **Status bar**: total / online / logged-in / selected counts, plus your IP, channel and **classroom key**.

## Getting started (development)

Requirements: Rust (stable), Node 22+, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS
(on Ubuntu also the packages from the "Linux packages" step of `.github/workflows/ci.yml`).

```powershell
.\script\dev.ps1 -Students 2      # Linux: ./script/dev.sh 2
```

This starts the Vite dev server, the teacher, and for each test student a `lanlab-studentd console` service plus the
student agent. `LANLAB_PROFILE=n` gives each student its own IPC port and settings; `LANLAB_STUDENTD_DIR` (a per-profile
temp folder) keeps its service config. In the teacher, sign in as `admin` with an empty password.

Checks:

```powershell
cargo test --workspace
cd frontend; npm ci; npm test; npm run build
```

`cargo run -p labcore --example fake_teacher -- 1 <KEY>` is a headless fake teacher. It checks discovery, the key handshake, commands and screen thumbnails against a real running student.

## Building installers

Targets: Windows NSIS `Setup.exe` (per-machine) and Ubuntu `.deb`, for both apps. After the checks above (frontend built):

```bash
# the student installer ships the service as a Tauri sidecar named after the target triple
cargo build --release -p lanlab-studentd
triple=$(rustc -vV | sed -n 's/^host: //p'); ext=; [ "$OS" = Windows_NT ] && ext=.exe
cp target/release/lanlab-studentd$ext crates/student/binaries/lanlab-studentd-$triple$ext
(cd crates/teacher && ../../frontend/node_modules/.bin/tauri build)
(cd crates/student && ../../frontend/node_modules/.bin/tauri build --config installer/sidecar.conf.json)
```

Output: `target/release/bundle/nsis/*.exe` and `target/release/bundle/deb/*.deb`. CI (`ci.yml`) runs exactly this on
every push and PR and keeps the installers as run artifacts for 7 days. Pushing a tag `v*` runs `release.yml`, which
publishes the four installers as a GitHub release (unsigned until stage 3). Installer scripts live in `crates/*/installer/`.

## Install

- **Windows** (10 22H2 / 11 x64): run `LanLab Teacher_…_x64-setup.exe` or `LanLab Student_…_x64-setup.exe` as administrator.
  The student installer registers and starts the `LanLabStudent` service (it launches the student window in the
  signed-in session). Both add inbound Windows Firewall rules for their programs; uninstalling removes service and rules.
- **Ubuntu** (22.04 / 24.04): `sudo apt install ./LanLab*_amd64.deb`. The student package enables
  `lanlab-studentd.service`, starts the student window at login (`/etc/xdg/autostart`), and turns off Wayland in GDM
  (`/etc/gdm3/custom.conf`), so log out and back in once. Both packages open the ports below in ufw if ufw is active.

## Network

| Port | Use |
|---|---|
| UDP 47811 | Teacher beacon (broadcast) |
| TCP 47812 | Control channel (students connect to the teacher) |
| TCP 47813 | Teacher media server (students stream files from it) |
| UDP 47820 / 47821 | Audio / video multicast `239.77.<channel>.<group>` / `239.78.…` |

The installers open these ports (Windows Firewall program rules, ufw on Ubuntu). Both sides prove they know the classroom key (HMAC challenge/response) before any command is accepted. Students on a different channel or with a wrong key are refused.

## Known limits

- Device control (USB/CD-ROM), setting the clock and power settings are done by the student service (`lanlab-studentd`, administrator/root). On Ubuntu, read-only and no-exec USB modes are not supported (only allow/forbid).
- Ctrl+Alt+Del cannot be blocked. On Ubuntu, screen features and keyboard/mouse locking need the Xorg session (the student package turns Wayland off in GDM).
- Audio is raw 16 kHz PCM, about 256 kbit/s per speaker. That is fine on a wired LAN, but large classes on Wi-Fi would want Opus.
- Media plays in the system webview, so the formats are what the webview supports: MP4/H.264, WebM, MP3, WAV, OGG. On Linux, WebKitGTK needs the GStreamer plugins.
- "Remote logon" shows a sign-in prompt in LanLab; it does not log into the operating system.
- Exam picture options and editor attachments preview only from Documents, Downloads or app-data folders.
