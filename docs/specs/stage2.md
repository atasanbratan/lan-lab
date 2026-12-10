# Stage 2 spec — every feature working on Windows + Ubuntu, network test, diagnostics, test suites

## 1. Linux (Ubuntu 22.04/24.04, Xorg)
* The whole workspace builds and `cargo test --workspace` passes on ubuntu-22.04 CI.
* **Input lock** (`sys::lock_input(kb, mouse)`) works on Linux/X11 via `XGrabKeyboard`/`XGrabPointer` on the root
  window from the agent (user session), released by `lock_input(false,false)` and when the agent exits.
* Screen capture, thumbnails, broadcast receive, remote control input injection, audio capture/playback work on X11.
* Service-side Linux actions (`device`, `time`, `power`, `power_timeouts`) work as root.
* URL filter (system proxy via gsettings for the logged-in user) and process filter work from the agent.
* If the session is Wayland, the agent shows a one-time notice "Screen features need the Xorg session — log out and
  pick 'Ubuntu on Xorg'" and reports `{"t":"warn","what":"wayland"}` to the teacher (teacher shows a badge on the tile).

## 2. Network test
Teacher tool **Network test** (Tools menu). Teacher sends `{"t":"nettest","id":"<uuid>","count":200,"ms":10}` to the
selected/all students, then sends 200 UDP packets to the audio group `mcast_addr(77, ch, CLASS)` and 200 to the video
group `mcast_addr(78, ch, CLASS)`, each payload `LLNT` + id + u32 seq. Students count distinct seqs per kind for 5 s
after the last expected packet and reply `{"t":"nettest_r","id","audio":n,"video":n}`.
Dialog: table per student with audio %, video %, verdict (≥ 98 % OK, ≥ 90 % "weak", else "fails — check IGMP / cable").
Pure helper (frontend/src/teacher/nettest.ts): `export function verdict(received: number, sent: number): "ok"|"weak"|"fail"`.

## 3. Diagnostics export
Teacher: Settings → About → **Export diagnostics…** → save dialog → zip with: `teacher.log` (last 5 MB),
`config.json` (with `key`, `salt`, account `hash` fields removed), `versions.txt` (app, OS, WebView2), `network.txt`
(interfaces, beacons seen), `students.txt` (count online, OS list — **no names, hosts or users**).
Student tray (admin) **Export diagnostics** → zip with `studentd.log`, `agent.log`, `config.json` without `key`/`salt`/`admin`.
Rust helper in labcore: `pub fn redact_config(v: &serde_json::Value) -> serde_json::Value` (module `labcore::diag`)
removing keys `key`, `salt`, `admin`, `hash`, `password` at any depth.

## 4. Feature completeness
Every toolbar tool, right-panel function, context-menu item, dialog and student view from stage 0 must work end to end
(teacher UI → message → student handler → visible effect). Any gap found is fixed. A matrix of features vs
Windows/Ubuntu goes to `docs/FEATURES.md` with status `auto-tested`, `manual`, or `not on Linux (reason)`.

## 5. Test suites (written by test-only agents)
* `cargo test --workspace` (unit + integration, Windows and Ubuntu CI).
* `npm test` in `frontend`: node test runner tests for pure logic (`routesFor`, `makeGroups`, exam `grade`/`parseText`,
  `scoreBands`/`questionStats`, `verdict`, filters).
* **UI smoke suite** `frontend/e2e/` (node, no new heavy deps): starts the vite dev server, drives Chromium/Edge over
  CDP with a mocked Tauri backend (`window.__TAURI_INTERNALS__` stub + event emitter), simulated students, and asserts:
  no uncaught page errors, every toolbar tool and right-panel function opens its UI, every dialog renders and closes,
  every student `view` message renders, toolbar labels don't overlap at 1280×800 and 1440×900. Runs in CI on both OSes
  (`npm run e2e`). Saves screenshots as CI artifacts.
