# Stage 2 spec — every feature working on Windows + Ubuntu, network test, diagnostics, test suites

## 1. Linux (Ubuntu 22.04/24.04, Xorg)
* The whole workspace builds and `cargo test --workspace` passes on ubuntu-22.04 CI.
* **Input lock** (`sys::lock_input(kb, mouse)`) works on Linux/X11 via `XGrabKeyboard`/`XGrabPointer` on the root
  window from the agent (user session), released by `lock_input(false,false)` and when the agent exits.
* Screen capture, thumbnails, broadcast receive, remote control input injection, audio capture/playback work on X11.
* Service-side Linux actions (`device`, `time`, `power`, `power_timeouts`) work as root.
* URL filter (system proxy via gsettings for the logged-in user) and process filter work from the agent.
  `sys::set_url_filter` binds the proxy port (127.0.0.1:47829) itself and returns Err if it is in use (the teacher gets
  `err`); while a filter is on, the system proxy setting is re-applied every 5 s. The process filter's built-in session
  exemptions (explorer, gnome-shell, ...) apply only to executables under the Windows / Program Files folders (Windows)
  or `/usr`, `/bin`, `/sbin`, `/lib`, `/lib64` (Linux); `lanlab*` only to executables in the agent's own install folder.
* If the session is Wayland, the agent shows a one-time notice "Screen features need the Xorg session — log out and
  pick 'Ubuntu on Xorg'" and reports `{"t":"warn","what":"wayland"}` to the teacher (teacher shows a badge on the tile).

## 2. Network test
Teacher tool **Network test** (Tools menu). Teacher sends `{"t":"nettest","id":"<uuid>","count":200,"ms":10}` to the
selected/all students, then sends 200 UDP packets to the audio group `mcast_addr(77, ch, CLASS)` and 200 to the video
group `mcast_addr(78, ch, CLASS)`, each payload `LLNT` + id + u32 seq. Students count distinct seqs per kind for 5 s
after the last expected packet and reply `{"t":"nettest_r","id","audio":n,"video":n}`.
Dialog: table per student with audio %, video %, verdict (≥ 98 % OK, ≥ 90 % "weak", else "fails — check IGMP / cable").
Pure helper (frontend/src/teacher/nettest.ts): `export function verdict(received: number, sent: number): "ok"|"weak"|"fail"`.
*Implementation:* packets go to UDP ports `AUDIO_PORT` / `VIDEO_PORT`, starting ~0.5 s after the `nettest` message,
one audio + one video packet every `ms`; seq is 0-based. Students count on separate sockets (the normal receivers
ignore `LLNT`). Shared code: `labcore::nettest::{new_id, packet, parse, send, receive}`; teacher command
`nettest(ids, count, ms) -> id`.

## 3. Diagnostics export
Teacher: Settings → About → **Export diagnostics…** → save dialog → zip with: `teacher.log` (last 5 MB),
`config.json` (with `key`, `salt`, account `hash` fields removed), `versions.txt` (app, OS, WebView2), `network.txt`
(interfaces, beacons seen), `students.txt` (count online, OS list — **no names, hosts or users**).
Student tray (admin) **Export diagnostics** → zip with `studentd.log`, `agent.log`, `config.json` without `key`/`salt`/`admin`.
Rust helper in labcore: `pub fn redact_config(v: &serde_json::Value) -> serde_json::Value` (module `labcore::diag`)
removing keys `key`, `salt`, `admin`, `hash`, `password` at any depth.

*Addition (implementation):* the agent gets the service's part over a new IPC request (stage 1 §2.3 table):
| t | fields | reply |
|---|---|---|
| `svc_diag` | `admin` | `svc_diag_r {ok, error?, log, config}` — `log` = last 2 MB of `studentd.log` (incl. `studentd.log.1`) as a string, `config` = `redact_config(service config)`; wrong `admin` ⇒ `ok:false`, no `log`/`config` |

Logs: teacher `teacher.log` (rotated to `teacher.log.1` at 5 MB) next to `teacher.json`; agent `agent.log`
(`agent-<n>.log` for `LANLAB_PROFILE=n`, rotated at 1 MB) in `%APPDATA%\LanLabStudent` / `~/.config/LanLabStudent`;
service `studentd.log` as in stage 1. Shared helpers in `labcore::diag`: `init_log(path, max)`, `log(line)`,
`log_tail(path, max) -> Vec<u8>`, `write_zip(path, &[(name, bytes)])`. The teacher's `config.json` also drops seat
nicknames (`layout.*.nick`).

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

## 6. Pure, testable teacher logic (moved out of React/Tauri modules)
Plain `.ts` files under `frontend/src/teacher/logic/`, importing only other `logic/` or `shared/exam.ts` files with
explicit `.ts` extensions (loadable by `node --experimental-strip-types`). UI code imports from here.

```ts
// logic/routes.ts
export const G = { CLASS: 0, TEACHER_ONLY: 1, PRIVATE: 2, FIRST_GROUP: 10 };
export type Voice = /* same union as today in state.ts */;
export type Route = { listen: number[]; talk: number[] };
export function routesFor(v: Voice, ids: string[]): { teacher: Route; students: Record<string, Route> };
```
Rules: result has an entry for every id in `ids` and **only** those (a student named by the voice mode but not in
`ids` gets no route). none → all empty. broadcast → teacher talks CLASS; students listen CLASS. demo → teacher listens
CLASS; everyone listens CLASS; demo ids also talk CLASS. intercom → teacher + that student listen/talk PRIVATE; with
listenIn the others listen PRIVATE. groups → group i members listen/talk FIRST_GROUP+i; `join` j → teacher
listens/talks FIRST_GROUP+j; `listen` j → teacher listens FIRST_GROUP+j only. monitor → teacher listens PRIVATE,
that student talks PRIVATE. interpret → teacher talks CLASS (if teacherSource) and listens TEACHER_ONLY; translator
listens CLASS and talks TEACHER_ONLY; others listen TEACHER_ONLY. interpret with `comment` (teacher comments) → teacher talks CLASS, everyone listens CLASS. roleplay → actors talk and listen CLASS, others listen CLASS, teacher listens CLASS.

```ts
// logic/groups.ts
export type How = "row" | "column" | "fixed" | "random";
export function makeGroups(how: How, size: number, ids: string[],
  layout: Record<string, { x: number; y: number }>, fixed: { members: string[] }[], rand?: () => number): string[][];
```
Rules: every id appears in exactly one group; no empty groups; ids not in `ids` never appear. row/column: ids whose
`y` (row) / `x` (column) differ by < 60 px from the group's first member share a group, groups ordered by position;
ids without a layout entry count as position 0. fixed: saved groups filtered to `ids`, then all remaining `ids` form one
extra group at the end. random (size ≥ 2): groups of `size`, except a final group of 1 is merged into the previous one.

```ts
// logic/examStats.ts
export type Sub = { slot: number; answers: Record<string, unknown>; graded: { score: number; max: number; per: Record<string, number | null> } };
export function scoreBands(subs: Sub[]): { label: string; n: number }[];  // "< 60","60-69","70-79","80-89","90-100" by score/max %, max 0 → 0 %
export function questionStats(exam: Exam, subs: Sub[]): { n: number; q: Question; options: number[]; right: number; total: number }[];
```
`options[k]` = number of subs whose answer to q contains option k; `right` = subs with full marks (q.score > 0);
`total` = subs.length (callers pass only subs of the right slot).

```ts
// logic/nettest.ts
export function verdict(received: number, sent: number): "ok" | "weak" | "fail"; // ≥98 % ok, ≥90 % weak, else fail; sent 0 → "fail"
```

## 7. Fixes carried over from stage 1 tests
* Video receiver: a late fragment of an **older** frame id must not reset the frame being assembled (only newer ids do).
  Reassembly becomes a pure public type `video::Assembler` with `push(&mut self, pkt: &[u8]) -> Option<Vec<u8>>`
  (returns a complete JPEG frame) so it can be tested without sockets; packet format stays as today.
* `parseText`: an answer letter beyond the last option is ignored (not stored).
* `lanlab-studentd install` sets service recovery: restart after 5 s on failure (all failures).
* Teacher context menu "Change student channel…" is removed (rooms are key-based).
* Uninstalling one deb must not remove ufw rules still needed by the other package.
* `ci.yml` runs on `pull_request` and on push to `main` only (no duplicate runs for PR branches).
