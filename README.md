# LanLab — digital language lab

A cross-platform (Windows, macOS, Linux) rewrite of a classroom language-lab system in Rust + Tauri, laid out like ArtCraft: a Cargo workspace in `crates/`, one React frontend in `frontend/`, dev launchers in `script/`, and release builds in `.github/workflows/`.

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

Requirements: Rust (stable), Node 22+, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```powershell
.\script\dev.ps1 -Students 2
```

This starts the Vite dev server, the teacher, and two test students on one PC. `LANLAB_PROFILE` gives each test student its own settings. In the teacher, sign in as `admin` with an empty password. In each student, enter the channel and the classroom key shown in the teacher's status bar.

Checks:

```powershell
cargo test -p labcore
```

```powershell
cd frontend; npm test; npm run build
```

`cargo run -p labcore --example fake_teacher -- 1 <KEY>` is a headless fake teacher. It checks discovery, the key handshake, commands and screen thumbnails against a real running student.

## Releases

Push a tag `v*`, or run the **release** workflow by hand. It builds MSI/NSIS on Windows, DMG on macOS, and DEB/RPM/AppImage on Linux for both apps.

## Network

| Port | Use |
|---|---|
| UDP 47811 | Teacher beacon (broadcast) |
| TCP 47812 | Control channel (students connect to the teacher) |
| TCP 47813 | Teacher media server (students stream files from it) |
| UDP 47820 / 47821 | Audio / video multicast `239.77.<channel>.<group>` / `239.78.…` |

Allow these through the firewall on the teacher PC. Both sides prove they know the classroom key (HMAC challenge/response) before any command is accepted. Students on a different channel or with a wrong key are refused.

## Known limits

- Device control (USB/CD-ROM), setting the clock and power settings need the student to run as **administrator/root**. Device control is not available on macOS.
- Locking keyboard and mouse is Windows/macOS only; on Linux the screen lock still covers the screen. Ctrl+Alt+Del cannot be blocked.
- Audio is raw 16 kHz PCM, about 256 kbit/s per speaker. That is fine on a wired LAN, but large classes on Wi-Fi would want Opus.
- Media plays in the system webview, so the formats are what the webview supports: MP4/H.264, WebM, MP3, WAV, OGG. On Linux, WebKitGTK needs the GStreamer plugins.
- "Remote logon" shows a sign-in prompt in LanLab; it does not log into the operating system.
- Exam picture options and editor attachments preview only from Documents, Downloads or app-data folders.
