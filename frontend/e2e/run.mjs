// UI smoke suite (docs/specs/stage2.md §5): vite dev server + headless Chromium/Edge over CDP + mocked Tauri backend.
// Usage: npm run e2e [-- <case-name-filter>]      Env: BROWSER=<path to chrome/edge>, E2E_KEEP=1 keeps the browser profile.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONT = join(HERE, "..");
const OUT = join(HERE, "out");
const BASE = "http://localhost:1420";
const MOCK = readFileSync(join(HERE, "mock.js"), "utf8");
const FILTER = process.argv[2] ?? "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POLLING = new Set(["audio_level", "rec_level", "plugin:event|listen", "plugin:event|unlisten"]);

// ---------------- processes ----------------

const kids = [];
let profile = "";

function findBrowser() {
  if (process.env.BROWSER) return process.env.BROWSER;
  if (process.platform === "win32") {
    const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    for (const rel of ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"])
      for (const r of roots) if (existsSync(join(r, rel))) return join(r, rel);
  } else {
    const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"];
    const dirs = (process.env.PATH ?? "").split(delimiter);
    if (process.platform === "darwin") dirs.push("/Applications/Google Chrome.app/Contents/MacOS");
    for (const n of [...names, "Google Chrome"]) for (const d of dirs) if (existsSync(join(d, n))) return join(d, n);
  }
  throw new Error("No Chromium-family browser found; set BROWSER=/path/to/chrome");
}

async function up(url) {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

async function startVite() {
  if (await up(`${BASE}/teacher.html`)) {
    console.log("vite: reusing the dev server already on :1420");
    return;
  }
  const vite = spawn(process.execPath, [join(FRONT, "node_modules/vite/bin/vite.js"), "--port", "1420", "--strictPort"], { cwd: FRONT, stdio: ["ignore", "pipe", "pipe"] });
  kids.push(vite);
  let log = "";
  vite.stdout.on("data", (d) => (log += d));
  vite.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    if (await up(`${BASE}/teacher.html`)) return;
    if (vite.exitCode != null) break;
    await sleep(250);
  }
  throw new Error("vite did not start:\n" + log);
}

async function startBrowser() {
  const exe = findBrowser();
  profile = mkdtempSync(join(tmpdir(), "lanlab-e2e-"));
  const args = [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--window-size=1440,900", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--auto-accept-this-tab-capture",
    "--autoplay-policy=no-user-gesture-required", "--mute-audio", "--disable-extensions", "--disable-sync", "--disable-features=Translate",
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  console.log(`browser: ${exe}`);
  const b = spawn(exe, args, { stdio: "ignore" });
  kids.push(b);
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(200);
  const port = readFileSync(portFile, "utf8").split(/\r?\n/)[0];
  const http = `http://127.0.0.1:${port}`;
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    page = (await (await fetch(`${http}/json/list`)).json()).find((t) => t.type === "page");
    if (!page) await sleep(200);
  }
  const browserWs = (await (await fetch(`${http}/json/version`)).json()).webSocketDebuggerUrl;
  return { pageWs: page.webSocketDebuggerUrl, browserWs };
}

async function cleanup(browserWs) {
  if (browserWs) {
    try {
      const b = await CDP.connect(browserWs);
      await Promise.race([b.send("Browser.close"), sleep(2000)]);
    } catch {}
  }
  for (const k of kids) if (k.exitCode == null) k.kill();
  await sleep(300);
  if (profile && !process.env.E2E_KEEP) try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
}
process.on("exit", () => kids.forEach((k) => k.exitCode == null && k.kill()));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

// ---------------- CDP ----------------

class CDP {
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
    return new CDP(ws);
  }
  constructor(ws) {
    this.ws = ws;
    this.n = 0;
    this.pending = new Map();
    this.handlers = {};
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? p?.rej(new Error(`${p.method}: ${m.error.message}`)) : p?.res(m.result);
      } else (this.handlers[m.method] ?? []).forEach((f) => f(m.params));
    };
  }
  send(method, params = {}) {
    const id = ++this.n;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej, method });
      setTimeout(() => this.pending.has(id) && (this.pending.delete(id), rej(new Error(`${method}: CDP timeout`))), 30000);
    });
  }
  on(method, f) {
    (this.handlers[method] ??= []).push(f);
  }
}

// ---------------- page driver ----------------

const SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#1e3a8a"/><text x="160" y="105" fill="#fff" font-size="22" text-anchor="middle" font-family="sans-serif">mock screen</text></svg>`).toString("base64");

let cdp, scriptId, navs = 0;
const errors = []; // uncaught exceptions / unhandled rejections
const consoleErrors = [];

async function initPage(ws) {
  cdp = await CDP.connect(ws);
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails: d }) => {
    const where = d.url ? ` (${d.url.replace(BASE, "")}:${d.lineNumber + 1})` : "";
    errors.push((d.exception?.description ?? d.text).split("\n")[0] + where);
  });
  cdp.on("Runtime.consoleAPICalled", (p) => p.type === "error" && consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)));
  cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
    const img = /\/\/lab\.localhost\/(thumb|frame)\//.test(request.url) || /\.(png|jpe?g|gif|svg|webp)(\?|$)/i.test(request.url);
    cdp.send("Fetch.fulfillRequest", img
      ? { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "image/svg+xml" }], body: SVG }
      : { requestId, responseCode: 404, responseHeaders: [{ name: "Content-Type", value: "text/plain" }], body: "" }).catch(() => {});
  });
  // a JS dialog (alert/confirm from injected markup) would block the page and every later CDP call: dismiss and record it
  cdp.on("Page.javascriptDialogOpening", ({ type, message }) => {
    errors.push(`unexpected ${type}() dialog: ${String(message).slice(0, 100)}`);
    cdp.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
  });
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Fetch.enable", { patterns: ["http://lab.localhost/*", "http://asset.localhost/*", "http://127.0.0.1:47813/*", "http://192.168.1.10:47813/*"].map((urlPattern) => ({ urlPattern })) });
  // the app picks http://lab.localhost (Windows) vs lab://localhost by user agent: use the Windows path everywhere
  const ua = (await cdp.send("Browser.getVersion")).userAgent.replace(/\([^)]*\)/, "(Windows NT 10.0; Win64; x64)").replace("HeadlessChrome", "Chrome");
  await cdp.send("Emulation.setUserAgentOverride", { userAgent: ua });
}

async function viewport(width, height) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
}

async function evaluate(expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n  in: ${expression.slice(0, 200)}`);
  return r.result.value;
}

async function waitFor(expr, what = expr, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await evaluate(`(() => { try { return !!(${expr}); } catch { return false; } })()`)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(60);
  }
}

const TOAST_WATCH = `addEventListener("DOMContentLoaded", () => new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => n.classList?.contains("toast") && window.__toasts.push((n.classList.contains("err") ? "(error) " : "") + n.textContent)))).observe(document.body, { childList: true, subtree: true }));`;

/** Load a page with a fresh mocked backend (`scenario` → window.__E2E). */
async function goto(path, scenario = {}) {
  const nav = ++navs;
  if (scriptId) await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: scriptId });
  // the UI language persists in localStorage; every load starts from the scenario's navigator.language instead
  await cdp.send("Storage.clearDataForOrigin", { origin: BASE, storageTypes: "local_storage" }).catch(() => {});
  scriptId = (await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__E2E = ${JSON.stringify({ ...scenario, nav })}; window.__toasts = [];\n${MOCK}\n${TOAST_WATCH}` })).identifier;
  await cdp.send("Page.navigate", { url: BASE + path });
  await waitFor(`window.__E2E?.nav === ${nav} && document.readyState === "complete"`, `${path} to load`, 20000);
  await waitFor(`document.getElementById("root")?.children.length > 0 || document.querySelector("vite-error-overlay")`, `${path} to render`);
  if (await evaluate(`!!document.querySelector("vite-error-overlay")`)) throw new Error(`vite error overlay on ${path}: ${await evaluate(`document.querySelector("vite-error-overlay").shadowRoot.textContent.slice(0, 400)`)}`);
}

const q = (sel, i = 0) => `document.querySelectorAll(${JSON.stringify(sel)})[${i}]`;
const count = (sel) => evaluate(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const emit = (event, payload) => evaluate(`window.__emit(${JSON.stringify(event)}, ${JSON.stringify(payload)})`);

async function click(elExpr, button = "left") {
  const p = await evaluate(`(() => { const e = ${elExpr}; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!p) throw new Error(`nothing to click: ${elExpr}`);
  // toasts sit on top of the bottom-right dock for a few seconds: wait them out like a user would
  const covered = `(() => { const e = ${elExpr}, h = document.elementFromPoint(${p.x}, ${p.y}); return !!h && !e.contains(h) && !!h.closest(".toasts"); })()`;
  for (let i = 0; i < 80 && (await evaluate(covered)); i++) await sleep(100);
  await clickAt(p.x, p.y, button);
}

async function clickAt(x, y, button = "left") {
  const base = { x, y, button, clickCount: 1 };
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { ...base, type: "mousePressed", buttons: button === "left" ? 1 : 2 });
  await cdp.send("Input.dispatchMouseEvent", { ...base, type: "mouseReleased", buttons: 0 });
}

async function key(k, code = k, vk = 0) {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
}

async function shot(name) {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, name.replace(/[^\w.-]+/g, "_").slice(0, 120) + ".png");
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

// What the user can see, minus toasts (they expire on their own and are tracked separately).
const STATE = `(() => {
  const b = document.body.cloneNode(true);
  b.querySelectorAll(".toasts").forEach((t) => t.remove());
  const h = b.innerHTML;
  let x = 0;
  for (let i = 0; i < h.length; i++) x = (x * 31 + h.charCodeAt(i)) | 0;
  return {
    sig: h.length + ":" + x,
    dialogs: document.querySelectorAll('[role=dialog], .rc, .s-pop').length,
    menus: document.querySelectorAll(".menu").length,
    on: [...document.querySelectorAll(".tool.on, .fbtn.on, .dock .live, .dock .on")].map((e) => e.textContent).join(","),
    panel: document.querySelector(".side-head .title")?.textContent ?? "",
    toasts: window.__toasts.length,
    calls: window.__calls.length,
  };
})()`;
const state = () => evaluate(STATE);

/** Describe what an action changed since `before`; null = nothing visible and no backend call. */
async function changes(before) {
  const a = await state();
  const c = [];
  if (a.dialogs > before.dialogs) c.push("dialog: " + (await evaluate(`[...document.querySelectorAll('[role=dialog], .rc, .s-pop')].map((d) => d.getAttribute("aria-label") || d.querySelector("header, .bar")?.textContent || "").pop()`)));
  if (a.menus > before.menus) c.push(`menu (${await count(".menu button")} items)`);
  if (a.on !== before.on) c.push(`toggled [${a.on}]`);
  if (a.panel !== before.panel) c.push(`panel "${a.panel}"`);
  if (a.toasts > before.toasts) c.push("toast: " + (await evaluate(`window.__toasts.slice(${before.toasts}).join(" / ")`)).slice(0, 140));
  if (!c.length && a.sig !== before.sig) c.push("ui changed");
  const calls = (await evaluate(`window.__calls.slice(${before.calls}).map((c) => c.cmd)`)).filter((x) => !POLLING.has(x));
  if (calls.length) c.push("backend: " + [...new Set(calls)].join(","));
  return c.length ? c.join("; ") : null;
}

/** Wait for the effects of an action (some start asynchronously, e.g. camera) — up to 1.5 s. */
async function settle(before) {
  await sleep(300);
  let ch = await changes(before);
  for (let t = 300; !ch && t < 4000; t += 150) // fake camera start can take >1.5 s on CI runners
    await sleep(150), (ch = await changes(before));
  return ch;
}

/** Close whatever dialog/menu is open (Escape, then a Close/Cancel/× button). Returns an error text if it stays open. */
async function closeAll() {
  for (let attempt = 0; attempt < 4; attempt++) {
    const s = await state();
    if (!s.dialogs && !s.menus) return null;
    if (attempt === 0) await key("Escape", "Escape", 27);
    else {
      const btn = `(() => { const d = [...document.querySelectorAll('[role=dialog], .rc, .s-pop')].pop() ?? document.querySelector(".menu");
        return d && ([...d.querySelectorAll('[aria-label=Close], .x')][0] ?? [...d.querySelectorAll("button")].find((b) => /^(Close|Cancel|OK|Done)$/.test(b.textContent.trim()))); })()`;
      if (await evaluate(`!!${btn}`)) await click(btn);
      else if ((await state()).menus) await click(`document.querySelector(".status") ?? document.body`);
    }
    await sleep(250);
  }
  const s = await state();
  return s.dialogs || s.menus ? `still open after Escape and close button (${s.dialogs} dialog(s), ${s.menus} menu(s))` : null;
}

// ---------------- results ----------------

const results = [];
let cur;

function item(name, ok, detail = "", file = "") {
  cur.items.push({ name, ok, detail, file });
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}${file ? `  [${file}]` : ""}`);
}

/** Run `act`; assert no uncaught exception and some visible change (or backend call). */
async function check(name, act, { needChange = true } = {}) {
  const e0 = errors.length;
  const before = await state();
  try {
    await act();
  } catch (e) {
    item(name, false, e.message, await shot(`${cur.name}--${name}`));
    return false;
  }
  const ch = await settle(before);
  const ex = errors.slice(e0);
  if (ex.length) return item(name, false, "uncaught: " + [...new Set(ex)].join(" || "), await shot(`${cur.name}--${name}`)), false;
  if (needChange && !ch) return item(name, false, "nothing happened (no dialog/menu/toggle/toast/UI change, no backend call)", await shot(`${cur.name}--${name}`)), false;
  item(name, true, ch ?? "");
  return true;
}

async function runCase(name, f) {
  if (FILTER && !name.toLowerCase().includes(FILTER.toLowerCase())) return;
  cur = { name, items: [] };
  results.push(cur);
  console.log(`\n=== ${name}`);
  const c0 = consoleErrors.length;
  try {
    await f();
    cur.shot = await shot(name);
  } catch (e) {
    item("(case aborted)", false, e.stack?.split("\n").slice(0, 3).join(" ") ?? String(e), await shot(name).catch(() => ""));
  }
  const ce = [...new Set(consoleErrors.slice(c0))];
  if (ce.length) console.log(`  note: console.error x${ce.length}: ${ce.slice(0, 3).join(" || ")}`);
  cur.ok = cur.items.every((i) => i.ok);
  console.log(`${cur.ok ? "PASS" : "FAIL"} ${name}`);
}

// ---------------- teacher ----------------

const STUDENTS = Array.from({ length: 16 }, (_, i) => {
  const n = String(i + 1).padStart(2, "0");
  return { id: `s${n}`, info: { name: `Student ${n}`, host: `PC-${n}`, user: `user${n}`, os: "Windows 11 Pro", ip: `192.168.1.${100 + i + 1}`, macs: [`00:11:22:33:44:${n}`], ver: "0.2.0" } };
});

/** Fresh teacher console: login, 16 students (2 left, 2 hands up), first student selected. */
async function teacher(size = [1440, 900], scenario = {}) {
  await viewport(...size);
  await goto("/teacher.html", scenario);
  await waitFor(`${q(".login form button")}`, "login form");
  await click(q(".login form button"));
  await waitFor(`document.querySelector(".app .toolbar") && window.__listening("student") > 0`, "main shell");
  for (const s of STUDENTS) await emit("student", { ev: "join", ...s });
  await waitFor(`document.querySelectorAll(".tile").length === 16`, "16 student tiles");
  await emit("student", { ev: "leave", id: "s15" });
  await emit("student", { ev: "leave", id: "s16" });
  await emit("msg", { id: "s01", msg: { t: "hand", on: true } });
  await emit("msg", { id: "s02", msg: { t: "hand", on: true } });
  await waitFor(`document.querySelectorAll(".badge.hand").length === 2 && document.querySelectorAll(".tile.off").length === 2`, "hands and offline tiles");
  await click(q(".tile", 2)); // select one online student without a raised hand
  await waitFor(`document.querySelectorAll(".tile.sel").length === 1`, "selection");
  await sleep(150);
  return state();
}

/** After an action: close dialogs (asserting they close), then restore the base console if anything is left over. */
async function restore(name, base) {
  const err = await closeAll();
  if (err) item(`${name} › close`, false, err, await shot(`${cur.name}--${name}--close`));
  const s = await state();
  if (err || s.sig !== base.sig || s.on !== base.on) return teacher();
  return base;
}

/** Click every entry of a menu opened by `open`, one at a time. */
async function eachMenuItem(label, open, base) {
  await open();
  await sleep(300);
  const items = await evaluate(`[...document.querySelectorAll(".menu button")].map((b) => b.textContent.trim())`);
  await closeAll();
  if (!items.length) return item(`${label} › menu`, false, "menu did not open", await shot(`${cur.name}--${label}`)), base;
  for (let i = 0; i < items.length; i++) {
    const before = await state();
    await open();
    await waitFor(`document.querySelectorAll(".menu button").length > ${i}`, `${label} menu`);
    await sleep(150); // menus arm their click-outside handler in a setTimeout; a human never clicks within that tick
    // compare against the state before the menu opened: the click closes the menu again
    const e0 = errors.length;
    await click(q(".menu button", i));
    const ch = await settle(before);
    const ex = errors.slice(e0);
    const name = `${label} › ${items[i]}`;
    if (ex.length) item(name, false, "uncaught: " + [...new Set(ex)].join(" || "), await shot(`${cur.name}--${name}`));
    else if (!ch && items[i].startsWith("✓")) item(name, true, "already active (no-op)");
    else if (!ch) item(name, false, "nothing happened (no dialog/menu/toggle/toast/UI change, no backend call)", await shot(`${cur.name}--${name}`));
    else item(name, true, ch);
    base = await restore(name, base);
  }
  return base;
}

// ---------------- student ----------------

const PAPER = {
  title: "Unit 3 test",
  attach: [{ name: "intro.png", url: "/f/t/intro.png" }],
  questions: [
    { id: "q1", n: 1, type: "choice", text: "Pick one", options: ["red", "green", "blue"], multi: false, blanks: 0, left: [], right: [], score: 2, attach: [] },
    { id: "q2", n: 2, type: "choice", text: "Pick all", options: ["a", "b", "c", "d"], multi: true, blanks: 0, left: [], right: [], score: 2, attach: [{ name: "q.mp3", url: "/f/t/q.mp3" }] },
    { id: "q3", n: 3, type: "wrong", text: "Wrong one", options: ["x", "y"], multi: false, blanks: 0, left: [], right: [], score: 1, attach: [] },
    { id: "q4", n: 4, type: "picture", text: "Which picture", options: ["/f/t/a.png", "/f/t/b.png"], multi: false, blanks: 0, left: [], right: [], score: 1, attach: [] },
    { id: "q5", n: 5, type: "fill", text: "Fill ___ and ___", options: [], multi: false, blanks: 2, left: [], right: [], score: 2, attach: [] },
    { id: "q6", n: 6, type: "match", text: "Match", options: [], multi: false, blanks: 0, left: ["cat", "dog"], right: ["Katze", "Hund"], score: 2, attach: [] },
    { id: "q7", n: 7, type: "essay", text: "Write an essay", options: [], multi: false, blanks: 0, left: [], right: [], score: 5, attach: [], group: { title: "Reading", text: "Read the text.", attach: [] } },
    { id: "q8", n: 8, type: "subjective", text: "Explain", options: [], multi: false, blanks: 0, left: [], right: [], score: 3, attach: [] },
    { id: "q9", n: 9, type: "oral", text: "Say it", options: [], multi: false, blanks: 0, left: [], right: [], score: 3, attach: [{ name: "clip.mp4", url: "/f/t/clip.mp4" }] },
  ],
};
const FILES = [{ name: "listening.mp3", url: "/f/t/listening.mp3" }, { name: "worksheet.pdf", url: "/f/t/worksheet.pdf" }];

// [label, cmd, selector that must appear, follow-up cmds/events]
const VIEWS = [
  ["screen", { t: "view", v: "screen", g: 0, full: false, title: "Teacher's screen" }, ".s-screen", [["frame", 0]]],
  ["screen (full)", { t: "view", v: "screen", g: 0, full: true }, ".s-screen", [["frame", 0]]],
  ["lock", { t: "view", v: "lock", text: "Eyes on the teacher, please.", image: "" }, ".s-lock"],
  ["lock (image)", { t: "view", v: "lock", text: "Look up", image: "/f/t/lock.png" }, ".s-lock img"],
  ["media (video)", { t: "view", v: "media", url: "/f/t/film.mp4", title: "Film", video: true, autoplay: true, allowOriginal: true, banner: "Watch closely" }, ".s-media video", [["cmd", { t: "media", pos: 3, playing: true, muted: false, rate: 1 }]]],
  ["media (audio, full, locked)", { t: "view", v: "media", url: "/f/t/talk.mp3", title: "Talk", full: true, lock: true, muted: true }, ".s-media .s-audio"],
  ["repeat", { t: "view", v: "repeat", url: "/f/t/lesson.mp3", name: "lesson.mp3" }, ".s-practice"],
  ["repeat (sound practice)", { t: "view", v: "repeat", url: "/f/t/lesson.mp3", name: "lesson.mp3", sound: true }, ".s-practice"],
  ["compare", { t: "view", v: "compare", url: "/f/t/lesson.mp3", name: "lesson.mp3" }, ".s-practice"],
  ["topic", { t: "view", v: "topic", n: 2, title: "Talk about your weekend", files: FILES, voice: true, maxChars: 200 }, ".s-topic", [["cmd", { t: "topic_msg", who: "Student 03", text: "I went hiking" }]]],
  ["study", { t: "view", v: "study", items: FILES }, ".s-study"],
  ["oral", { t: "view", v: "oral", tip: "Read the sentence aloud.", sentence: "The quick brown fox.", secs: 30 }, ".s-oral"],
  ["oral (mic test)", { t: "view", v: "oral", tip: "Test your microphone.", test: true }, ".s-oral"],
  ["exam", { t: "view", v: "exam", paper: PAPER, title: "Unit 3", slot: "A", endsAt: Date.now() + 600000, minSubmitAt: 0 }, ".s-exam .paper .q", [["cmd", { t: "exam_media", url: "/f/t/q.mp3" }], ["cmd", { t: "exam_suspend", note: "fire drill" }]]],
  ["exam (review)", { t: "view", v: "exam", paper: { ...PAPER, questions: PAPER.questions.map((x) => ({ ...x, answerText: "A" })) }, review: true, answers: { q1: [0], q5: ["x", "y"] }, graded: { score: 7, max: 21, per: { q1: 2, q5: 0 } } }, ".s-exam .answer"],
  ["exam (stopped)", { t: "view", v: "exam", paper: PAPER }, ".s-exam", [["cmd", { t: "exam_stop" }], ["cmd", { t: "exam_recollect" }]]],
  ["unknown view", { t: "view", v: "bogus" }, ".s-empty"],
];

const OVERLAYS = [
  ["notice", { t: "notice", text: "Class ends in 5 minutes", secs: 30 }, "Notice from your teacher"],
  ["chat", { t: "chat", from: "Ms. Carter", text: "Please speak up" }, "Messages"],
  ["quiz (buzz)", { t: "quiz", kind: "buzz", text: "First to answer" }, "Buzzer"],
  ["quiz (choice)", { t: "quiz", kind: "choice", text: "Which?", n: 4 }, "Quick question"],
  ["quiz (oral)", { t: "quiz", kind: "oral", text: "Say it" }, "Oral answer"],
  ["quiz (write)", { t: "quiz", kind: "write", text: "Write it" }, "Write your answer"],
  ["quiz end", [{ t: "quiz", kind: "choice", n: 3 }, { t: "quiz_end", correct: [1] }], "Quick question"],
  ["rollcall", { t: "rollcall", secs: 60 }, "Roll call"],
  ["logon", { t: "logon_prompt" }, "Sign in to the class"],
  ["online (logon)", { t: "online" }, "Sign in to the class"],
  ["leader", { t: "leader", on: true, group: 1, name: "Group 1", perms: ["screen", "voice", "msg"] }, "Group leader"],
];

async function student(svc) {
  await viewport(1024, 700);
  await goto("/student.html", { svc });
}

// ---------------- toolbar layout ----------------

/** Every toolbar label: no overlap, no clipping, inside the toolbar; mid-word breaks are only warnings. */
const TOOLBAR_LAYOUT = `(() => {
          const tb = document.querySelector(".toolbar"), tr = tb.getBoundingClientRect();
          const L = [...tb.querySelectorAll(".tool > span")].map((s) => ({ t: s.textContent, r: s.getBoundingClientRect(), s }));
          const bad = [], warn = [];
          for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
            const a = L[i].r, b = L[j].r;
            if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) bad.push('"' + L[i].t + '" overlaps "' + L[j].t + '"');
          }
          for (const { t, r, s } of L) {
            if (s.scrollWidth > s.clientWidth) bad.push('"' + t + '" clipped (scrollWidth ' + s.scrollWidth + ' > clientWidth ' + s.clientWidth + ')');
            if (s.scrollHeight > s.clientHeight + 1) bad.push('"' + t + '" clipped vertically');
            if (r.right > tr.right + 0.5 || r.left < tr.left - 0.5) bad.push('"' + t + '" outside the visible toolbar (right ' + Math.round(r.right) + ' > ' + Math.round(tr.right) + ')');
            // a word wrapped mid-word ("Simultane-ous") is legible but ugly: report, don't fail
            const n = s.firstChild, words = t.split(/\\s+/);
            let at = 0;
            for (const w of words) {
              const k = t.indexOf(w, at); at = k + w.length;
              if (!n || n.nodeType !== 3) break;
              const rg = document.createRange(); rg.setStart(n, k); rg.setEnd(n, k + w.length);
              const tops = new Set([...rg.getClientRects()].map((x) => Math.round(x.top)));
              if (tops.size > 1) warn.push('"' + w + '" broken across lines');
            }
          }
          return { bad, warn, n: L.length, overflow: tb.scrollWidth - tb.clientWidth };
        })()`;

// ---------------- language ----------------

// Latin words that may stay in a Russian UI: product names, units, and the mock backend's sample data
const LATIN_OK = /\b(LanLab (Teacher|Student|License Manager)|Group 1|WebM|OGG|CD-ROM|CD|ROM|youtube|LanLab|OK|PIN|IP|MAC|URL|USB|PDF|MP3|WAV|MP4|ID|LAN|Wi-Fi|Ctrl|Alt|Shift|Esc|Windows|Ubuntu|Linux|Trial|Ms|Mr|Carter|Lee|Lab|PC|English|French|B1|A2|Student|Room|LAB|admin|Administrator|Notepad|notepad|exe|example|com|https?|mp3|mp4|pdf|png|wav|lic|Users|Documents|Downloads|Study|Recordings|Submitted|lesson\d*|notes|user\d+|Win|Pro|Microphone|Headset|Audio)\b/g;
/** English words left in a text that should be Russian (after removing allowed Latin words and sample data). */
const englishLeft = (text) => [...new Set((String(text ?? "").replace(/#[0-9a-f]{3,8}\b|\b(?=[0-9a-f]*\d)[0-9a-f]{6}\b|\b(ffffff|ffff)\b|https?:\/\/\S+|[\w.-]+\.(mp3|mp4|pdf|png|wav|exe|lic)\b|[A-Z]:[\\/]\S*/g, " ").replace(LATIN_OK, " ").match(/[A-Za-z]{2,}/g) ?? []))];
const cyr = (s) => /[\u0400-\u04FF]/.test(String(s ?? ""));

// ---------------- cases ----------------

async function main() {
  mkdirSync(OUT, { recursive: true });
  await startVite();
  const { pageWs, browserWs } = await startBrowser();
  try {
    await initPage(pageWs);
    // warm-up: let vite pre-bundle every page's dependencies so no optimizer reload lands mid-test
    for (const p of ["/teacher.html", "/student.html", "/editor.html", "/whiteboard.html"]) await goto(p, { svc: "paired" }).catch(() => {});
    await sleep(1500);
    errors.length = 0;
    consoleErrors.length = 0;

    await runCase("1 teacher login and students", async () => {
      await viewport(1440, 900);
      await goto("/teacher.html");
      await waitFor(`${q(".login form button")}`, "login form");
      item("login page renders", (await evaluate(`document.querySelector(".login h1").textContent`)).includes("LanLab Teacher"));
      await shot("1a login");
      const e0 = errors.length;
      await teacher();
      const login = await evaluate(`window.__calls.find((c) => c.cmd === "login")?.args`);
      item("sign in → main shell", !!login && login.user === "admin", `login(${JSON.stringify(login)})`);
      const st = await evaluate(`document.querySelector(".status").textContent`);
      item("16 joined, 2 left", /Total\s*16/.test(st) && /Online\s*14/.test(st) && (await count(".tile.off")) === 2, st.replace(/\s+/g, " ").trim());
      item("2 raised hands shown", (await count(".badge.hand")) === 2 && (await evaluate(`window.__toasts.filter((t) => t.includes("asking for help")).length`)) === 2);
      item("no uncaught exceptions", errors.length === e0, errors.slice(e0).join(" || "));
    });

    await runCase("2 toolbar buttons and menus", async () => {
      let base = await teacher();
      const tools = await evaluate(`[...document.querySelectorAll(".toolbar .tool")].map((b) => ({ label: b.title, menu: !!b.querySelector(".caret") }))`);
      for (let i = 0; i < tools.length; i++) {
        const t = tools[i];
        const sel = `[...document.querySelectorAll(".toolbar .tool")].find((b) => b.title === ${JSON.stringify(t.label)})`;
        if (t.menu) base = await eachMenuItem(t.label, () => click(sel), base);
        else {
          await check(t.label, () => click(sel));
          base = await restore(t.label, base);
        }
      }
      for (const title of ["About", "Sign out"]) {
        await check(title, () => click(`document.querySelector('.toolbar .right button[title="${title}"]')`));
        base = await restore(title, base);
      }
    });

    await runCase("3 right panel tiles, head menus and dock", async () => {
      let base = await teacher();
      const tiles = await evaluate(`[...document.querySelectorAll(".fgrid .fbtn")].map((b) => b.textContent.trim())`);
      for (const label of tiles) {
        await check(`tile ${label}`, () => click(`[...document.querySelectorAll(".fgrid .fbtn")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`));
        base = await restore(`tile ${label}`, base);
      }
      for (const title of ["Student view", "Management tools"]) base = await eachMenuItem(title, () => click(`document.querySelector('.side-head button[title="${title}"]')`), base);
      await check("Settings", () => click(`document.querySelector('.side-head button[title="Settings"]')`));
      base = await restore("Settings", base);
      const dock = await evaluate(`[...document.querySelectorAll(".dock .btns button")].map((b) => b.textContent.trim())`);
      for (const label of dock) {
        await check(`dock ${label}`, () => click(`[...document.querySelectorAll(".dock .btns button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`));
        base = await restore(`dock ${label}`, base);
      }
    });

    await runCase("4 student context menu", async () => {
      let base = await teacher();
      base = await eachMenuItem("tile menu", () => click(q(".tile", 2), "right"), base);
      await check("empty-stage menu opens", () => clickAt(300, 700, "right"));
      await closeAll();
    });

    await runCase("5 toolbar layout", async () => {
      for (const [w, h] of [[1280, 800], [1440, 900]]) {
        await teacher([w, h]);
        await sleep(200);
        const r = await evaluate(TOOLBAR_LAYOUT);
        item(`${w}x${h}: ${r.n} labels, no overlap/clipping`, r.bad.length === 0, r.bad.join("; "), await shot(`5 toolbar ${w}x${h}`));
        if (r.warn.length) console.log(`  note ${w}x${h}: ${r.warn.join("; ")}`);
      }
      await viewport(1440, 900);
    });

    await runCase("6 student page", async () => {
      let e0 = errors.length;
      await student("down");
      await waitFor(`document.body.textContent.includes("service is not running")`, "service-down screen").then(
        async () => item("service down", errors.length === e0, errors.slice(e0).join(" || "), await shot("6a student service down")),
        async (e) => item("service down", false, e.message, await shot("6a student service down")));

      e0 = errors.length;
      await student("unpaired");
      await waitFor(`document.querySelectorAll(".s-setup .list .item b").length === 2`, "room list").then(async () => {
        await click(q(".s-setup .list .item", 0));
        await click(`document.querySelector('.s-setup input[inputmode=numeric]')`);
        await cdp.send("Input.insertText", { text: "123456" });
        await sleep(100);
        await click(`[...document.querySelectorAll(".s-setup button")].find((b) => b.textContent === "Join")`);
        await sleep(300);
        const pair = await evaluate(`window.__calls.find((c) => c.cmd === "svc_pair")?.args`);
        item("unpaired: join screen lists rooms, PIN join calls svc_pair", errors.length === e0 && pair?.pin === "123456" && pair?.ip === "192.168.1.10", JSON.stringify(pair) + " " + errors.slice(e0).join(" || "), await shot("6b student join"));
      }, async (e) => item("unpaired: join screen", false, e.message, await shot("6b student join")));

      e0 = errors.length;
      await student("paired");
      await waitFor(`document.querySelector(".s-panel")?.textContent.includes("Ms. Carter")`, "student panel").then(
        async () => item("paired + connected: panel", errors.length === e0, errors.slice(e0).join(" || "), await shot("6c student panel")),
        async (e) => item("paired + connected: panel", false, e.message, await shot("6c student panel")));
      await check("raise hand", () => click(`[...document.querySelectorAll(".s-actions button")].find((b) => b.textContent.includes("Raise hand"))`));

      for (const [label, cmd, sel, follow = []] of VIEWS) {
        await student("paired");
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        const e1 = errors.length;
        try {
          await emit("cmd", cmd);
          await waitFor(`document.querySelector(${JSON.stringify(sel)})`, sel, 5000);
          for (const [ev, p] of follow) await emit(ev, p);
          await sleep(400);
          const ex = errors.slice(e1);
          item(`view ${label}`, !ex.length, ex.length ? "uncaught: " + [...new Set(ex)].join(" || ") : "", await shot(`6 view ${label}`));
        } catch (e) {
          item(`view ${label}`, false, e.message + (errors.length > e1 ? " — uncaught: " + errors.slice(e1).join(" || ") : ""), await shot(`6 view ${label}`));
        }
      }
      await student("paired");
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      await check("view panel → back to panel", async () => {
        await emit("cmd", { t: "view", v: "lock", text: "x" });
        await waitFor(`document.querySelector(".s-lock")`, "lock");
        await emit("cmd", { t: "view", v: "panel" });
        await waitFor(`document.querySelector(".s-panel")`, "panel again");
      }, { needChange: false });
      await check("misc cmds (status, policy, offline, study_add, uninstall)", async () => {
        for (const m of [{ t: "status", banner: "Listen carefully", group: 2, members: ["Ann", "Bo"] }, { t: "policy", lockOnLoss: true, lockImage: "" }, { t: "offline" }, { t: "study_add", url: "/f/t/x.mp3", name: "x.mp3" }, { t: "uninstall" }]) await emit("cmd", m);
        await waitFor(`document.querySelector(".s-banner")`, "status banner");
      });
      await check("teacher lost (lockOnLoss) → lock", async () => {
        await emit("teacher", null);
        await waitFor(`document.querySelector(".s-lock")`, "lock view");
      });

      for (const [label, cmds, title] of OVERLAYS) {
        await student("paired");
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        const e1 = errors.length;
        try {
          for (const m of [cmds].flat()) await emit("cmd", m);
          await waitFor(`[...document.querySelectorAll(".s-pop header")].some((h) => h.textContent.includes(${JSON.stringify(title)}))`, `"${title}" pop-up`, 5000);
          await sleep(300);
          const file = await shot(`6 overlay ${label}`);
          const x = `[...document.querySelectorAll(".s-pop")].find((p) => p.querySelector("header").textContent.includes(${JSON.stringify(title)}))?.querySelector(".x")`;
          let closed = "";
          if (await evaluate(`!!${x}`)) {
            await click(x);
            await sleep(200);
            closed = (await evaluate(`!!${x}`)) ? "close button did not close it" : "";
          }
          const ex = errors.slice(e1);
          item(`overlay ${label}`, !ex.length && !closed, ex.length ? "uncaught: " + [...new Set(ex)].join(" || ") : closed, file);
        } catch (e) {
          item(`overlay ${label}`, false, e.message + (errors.length > e1 ? " — uncaught: " + errors.slice(e1).join(" || ") : ""), await shot(`6 overlay ${label}`));
        }
      }
    });

    await runCase("7 editor and whiteboard", async () => {
      for (const p of ["editor", "whiteboard"]) {
        const e0 = errors.length;
        await viewport(1440, 900);
        try {
          await goto(`/${p}.html`);
          await sleep(500);
          const n = await evaluate(`document.getElementById("root").querySelectorAll("button").length`);
          item(`${p} renders`, errors.length === e0 && n > 0, `${n} buttons` + (errors.length > e0 ? "; uncaught: " + errors.slice(e0).join(" || ") : ""), await shot(`7 ${p}`));
        } catch (e) {
          item(`${p} renders`, false, e.message, await shot(`7 ${p}`));
        }
      }
    });

    // ---------- audit regressions (stage 3): each item fails if the fixed behaviour comes back ----------

    const alive = `!document.querySelector("[role=alert]") && !!document.querySelector(".app .toolbar")`; // no crash panel, shell still rendered
    const tool = (title) => `[...document.querySelectorAll(".toolbar .tool")].find((b) => b.title === ${JSON.stringify(title)})`;
    const btn = (text, scope = "document") => `[...${scope}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
    const menuItem = async (toolTitle, label) => {
      await click(tool(toolTitle));
      await waitFor(btn(label, `document.querySelector(".menu")`), `menu item ${label}`);
      await sleep(150);
      await click(btn(label, `document.querySelector(".menu")`));
    };
    const submits = `window.__calls.filter((c) => c.cmd === "emit" && c.args?.msg?.t === "exam_submit").map((c) => c.args.msg)`;

    await runCase("8 student exam: restart after stop, continue after suspend", async () => {
      const essay = `document.querySelectorAll(".s-exam textarea")[0]`; // q7 (essay)
      const subj = `document.querySelectorAll(".s-exam textarea")[1]`; // q8 (subjective)
      const handIn = btn("Hand in", `document.querySelector(".s-exam")`);
      const banner = `document.querySelector(".s-exam .s-banner")?.textContent ?? ""`;

      await student("paired");
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      let e0 = errors.length;
      await emit("cmd", { t: "view", v: "exam", paper: PAPER, title: "Exam 1", endsAt: Date.now() + 600000, minSubmitAt: 0 });
      await waitFor(`${essay} && !${essay}.disabled`, "first exam editable");
      await emit("cmd", { t: "exam_stop" });
      await waitFor(`(${banner}).includes("The exam has ended")`, "first exam ended");
      const n1 = (await evaluate(submits)).length;
      item("exam_stop hands in once and locks the paper", n1 === 1 && (await evaluate(`${essay}.disabled`)), `submits ${n1}`);

      await emit("cmd", { t: "view", v: "exam", paper: { ...PAPER, title: "Second exam" }, title: "Exam 2", endsAt: Date.now() + 600000, minSubmitAt: 0 });
      await waitFor(`document.querySelector(".s-exam .s-title")?.textContent.includes("Exam 2")`, "second exam shown");
      await sleep(600);
      const s2 = await evaluate(`({ banner: ${banner}, essay: !${essay}.disabled, value: ${essay}.value, hand: !!${handIn}, submits: ${submits}.length })`);
      item("second exam after a stop is fresh and editable", !s2.banner.includes("ended") && s2.essay && s2.value === "" && s2.hand && errors.length === e0,
        JSON.stringify(s2) + (errors.length > e0 ? " uncaught: " + errors.slice(e0).join(" || ") : ""), await shot("8 second exam"));
      item("second exam is not auto-submitted", s2.submits === n1, `exam_submit calls: ${n1} before, ${s2.submits} after`);

      // suspend → teacher "Continue pending exam" re-sends the exam view with the saved answers
      e0 = errors.length;
      await emit("cmd", { t: "exam_suspend", note: "fire drill" });
      await waitFor(`(${banner}).includes("paused")`, "suspended banner");
      item("suspend locks the paper", await evaluate(`${essay}.disabled && !${handIn}`));
      await emit("cmd", { t: "view", v: "exam", paper: { ...PAPER, title: "Second exam" }, title: "Exam 2", endsAt: Date.now() + 300000, minSubmitAt: 0, answers: { q8: "kept answer" } });
      await sleep(600);
      const s3 = await evaluate(`({ banner: ${banner}, essay: !!${essay} && !${essay}.disabled, subj: ${subj}?.value, hand: !!${handIn} })`);
      item("continue after suspend: editable again with saved answers", !s3.banner && s3.essay && s3.subj === "kept answer" && s3.hand && errors.length === e0,
        JSON.stringify(s3) + (errors.length > e0 ? " uncaught: " + errors.slice(e0).join(" || ") : ""), await shot("8 continued exam"));
    });

    await runCase("9 class exercise: writing round then choice", async () => {
      await teacher();
      await click(tool("Class exercise"));
      await waitFor(btn("Writing"), "exercise panel");
      const e0 = errors.length;
      await click(btn("Writing"));
      await click(btn("Start exercise"));
      await waitFor(btn("End and show results"), "round live");
      for (const id of ["s03", "s04", "s05"]) await emit("msg", { id, msg: { t: "quiz_answer", value: `text answer from ${id}` } });
      await waitFor(`document.body.textContent.includes("text answer from s05")`, "text answers listed");
      await click(btn("End and show results"));
      await waitFor(btn("Start exercise"), "round ended");
      await click(btn("Choice"));
      await sleep(500);
      const ok = await evaluate(`${alive} && !!${btn("Start exercise")} && [...document.querySelectorAll(".btn.on")].some((b) => b.textContent.trim() === "Choice")`);
      item("switching to choice after a writing round keeps the panel alive", ok && errors.length === e0,
        errors.slice(e0).join(" || ") || (ok ? "" : "panel gone / crash panel shown"), await shot("9 exercise after switch"));

      // a choice round that receives a non-list value (bad client) must not crash either
      const e1 = errors.length;
      await click(btn("Start exercise"));
      await waitFor(btn("End and show results"), "choice round live");
      await emit("msg", { id: "s03", msg: { t: "quiz_answer", value: "not a list" } });
      await emit("msg", { id: "s04", msg: { t: "quiz_answer", value: { x: 1 } } });
      await emit("msg", { id: "s05", msg: { t: "quiz_answer", value: [1] } });
      await waitFor(`document.querySelector(".side-panel, .side")?.textContent.includes("Answers 3") || document.body.textContent.includes("Answers 3")`, "3 answers counted");
      await click(btn("End and show results"));
      await sleep(400);
      item("choice round with malformed answers survives", (await evaluate(alive)) && errors.length === e1, errors.slice(e1).join(" || "), await shot("9 exercise malformed"));
    });

    await runCase("10 malformed student messages don't blank the console", async () => {
      await teacher();
      const e0 = errors.length;
      await emit("msg", { id: "s03", msg: { t: "login", name: {}, sid: {} } });
      await emit("msg", { id: "s04", msg: { t: "login", name: ["a", "b"] } });
      await emit("msg", { id: "s05", msg: { t: "chat", text: {} } });
      await emit("msg", { id: "s06", msg: { t: "chat", text: { nested: [1] } } });
      await emit("msg", { id: "s07", msg: { t: "chat" } });
      await emit("msg", { id: "s08", msg: { t: "uploaded", kind: "Submitted", path: {} } });
      await sleep(600);
      item("tiles still render after login {name:{}} / chat {text:{}}", (await evaluate(alive)) && (await count(".tile")) === 16 && errors.length === e0,
        errors.slice(e0).join(" || "), await shot("10 after bad messages"));
      // the chat log is rendered in the Messages dialog: open it on the student that sent an object
      await menuItem("Messages", "Send message");
      await waitFor(`document.querySelector('[role=dialog][aria-label="Messages"]')`, "Messages dialog");
      const peer = `[...document.querySelectorAll('[role=dialog] .list .item')].find((i) => i.textContent.includes("Student 05"))`;
      if (await evaluate(`!!${peer}`)) await click(peer);
      await sleep(400);
      item("Messages dialog renders an object-valued chat", (await evaluate(`!document.querySelector("[role=alert]") && !!document.querySelector('[role=dialog][aria-label="Messages"]')`)) && errors.length === e0,
        errors.slice(e0).join(" || "), await shot("10 chat dialog"));
      await closeAll();
      await menuItem("Messages", "View submitted files");
      await sleep(400);
      item("Submitted files dialog renders an object-valued path", (await evaluate(`!document.querySelector("[role=alert]") && !!document.querySelector('[role=dialog][aria-label="Submitted files"]')`)) && errors.length === e0,
        errors.slice(e0).join(" || "));
      await closeAll();
    });

    await runCase("11 toast cap and chat log cap", async () => {
      await teacher();
      await sleep(4000); // let the login-time toasts expire
      await evaluate(`for (let i = 0; i < 50; i++) window.__emit("msg", { id: "s03", msg: { t: "chat", text: "toast " + i } })`);
      await waitFor(`window.__toasts.some((t) => t.includes("toast 49"))`, "last chat toast");
      await sleep(200);
      const vis = await count(".toasts .toast");
      item("at most 5 toasts visible after 50 chat messages", vis <= 5 && vis > 0, `${vis} visible`, await shot("11 toasts"));

      await evaluate(`for (let i = 50; i < 260; i++) window.__emit("msg", { id: "s03", msg: { t: "chat", text: "line " + i } })`);
      await sleep(1000);
      await menuItem("Messages", "Send message");
      await waitFor(`document.querySelector('[role=dialog][aria-label="Messages"]')`, "Messages dialog");
      const peer = `[...document.querySelectorAll('[role=dialog] .list .item')].find((i) => i.textContent.includes("Student 03"))`;
      await click(peer);
      await sleep(400);
      const lines = await evaluate(`[...document.querySelectorAll('[role=dialog] .list.grow > div')].map((d) => d.textContent)`);
      item("chat log keeps at most 200 lines per student (newest kept)", lines.length === 200 && lines.at(-1) === "line 259" && lines[0] === "line 60",
        `${lines.length} lines, first "${lines[0]}", last "${lines.at(-1)}"`);
      // the teacher's own replies count against the same cap
      await click(`document.querySelector('[role=dialog] form input')`);
      await cdp.send("Input.insertText", { text: "teacher reply" });
      await click(btn("Send", `document.querySelector('[role=dialog] form')`));
      await sleep(400);
      const after = await evaluate(`[...document.querySelectorAll('[role=dialog] .list.grow > div')].map((d) => d.textContent)`);
      item("teacher reply keeps the cap", after.length === 200 && after.at(-1) === "teacher reply", `${after.length} lines, last "${after.at(-1)}"`);
      await closeAll();
    });

    await runCase("12 printing escapes the paper and sandboxes the frame", async () => {
      await teacher();
      const payload = "<img src=x onerror=alert(1)>";
      const e0 = errors.length;
      const r = await evaluate(`(async () => {
        const { printPaper } = await import("/src/shared/print.ts");
        const before = new Set(document.querySelectorAll("iframe"));
        printPaper({ title: "T <b>x</b>", questions: [
          { id: "q1", type: "essay", text: "Q1", score: ${JSON.stringify(payload)}, options: [], answer: [], blanks: [], pairs: [], key: "" },
          { id: "q2", type: "choice", text: "Q2", score: 1, options: [${JSON.stringify(payload)}], answer: [0], blanks: [], pairs: [], key: "" },
        ] });
        const f = [...document.querySelectorAll("iframe")].find((x) => !before.has(x));
        if (!f) return null;
        await new Promise((res) => (f.contentDocument?.readyState === "complete" && f.contentDocument.body?.childElementCount ? res() : f.addEventListener("load", res, { once: true }), setTimeout(res, 3000)));
        const d = f.contentDocument;
        return { sandbox: f.getAttribute("sandbox"), srcdoc: f.srcdoc, imgs: d ? d.querySelectorAll("img").length : -1, text: d ? d.body.textContent : null };
      })()`);
      if (!r) return item("print iframe created", false, "no iframe appended");
      item("score is escaped in the printed HTML", r.srcdoc.includes("&lt;img src=x onerror=alert(1)&gt;") && !r.srcdoc.includes(payload) && r.imgs === 0 && (r.text ?? "").includes(payload) && errors.length === e0,
        `imgs in frame: ${r.imgs}; srcdoc has raw payload: ${r.srcdoc.includes(payload)}` + (errors.length > e0 ? "; " + errors.slice(e0).join(" || ") : ""));
      const tokens = (r.sandbox ?? "").split(/\s+/).filter(Boolean);
      item("print iframe is sandboxed without allow-scripts", r.sandbox != null && !tokens.includes("allow-scripts"), `sandbox="${r.sandbox}"`);
    });

    await runCase("13 group teaching relays leader files without opening them", async () => {
      const groups = [{ name: "Group 1", members: ["s03", "s04", "s05"], leader: "s03", perms: ["files", "message"] }];
      await teacher([1440, 900], { cfg: { groups } });
      await menuItem("Group teaching", "Group teaching");
      await waitFor(btn("Start all groups"), "group teaching panel");
      await click(btn("Start all groups"));
      await waitFor(btn("End all groups"), "groups live");
      const c0 = await evaluate(`window.__calls.length`);
      await emit("msg", { id: "s03", msg: { t: "uploaded", kind: "Group", path: "C:/Users/s/Downloads/notes.pdf" } });
      await waitFor(`window.__calls.slice(${c0}).some((c) => c.cmd === "send_files")`, "send_files relay");
      const sf = await evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send_files").map((c) => c.args)`);
      item("leader upload relayed to members with open:false", sf.length === 1 && sf[0].open === false && JSON.stringify([...sf[0].ids].sort()) === JSON.stringify(["s04", "s05"]) && sf[0].paths?.[0] === "C:/Users/s/Downloads/notes.pdf",
        JSON.stringify(sf));
      await click(btn("End all groups"));
    });

    await runCase("14 submitted files: Show in folder", async () => {
      await teacher();
      await emit("msg", { id: "s03", msg: { t: "uploaded", kind: "Submitted", path: "C:/Users/t/Documents/LanLab/Submitted/essay.docx" } });
      await sleep(300);
      await menuItem("Messages", "View submitted files");
      await waitFor(`document.querySelector('[role=dialog][aria-label="Submitted files"] table button')`, "submitted row");
      const labels = await evaluate(`[...document.querySelectorAll('[role=dialog][aria-label="Submitted files"] table button')].map((b) => b.textContent.trim())`);
      item('row action is labelled "Show in folder"', labels.length === 1 && labels[0] === "Show in folder", JSON.stringify(labels));
      const c0 = await evaluate(`window.__calls.length`);
      await click(`document.querySelector('[role=dialog][aria-label="Submitted files"] table button')`);
      await sleep(300);
      const cs = await evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "reveal_path" || c.cmd === "open_path")`);
      item("row action calls reveal_path (not open_path) with the file", cs.length === 1 && cs[0].cmd === "reveal_path" && cs[0].args.path === "C:/Users/t/Documents/LanLab/Submitted/essay.docx", JSON.stringify(cs));
      await closeAll();
    });

    // ---------- stage 4: Russian UI (docs/specs/stage4.md §1) ----------

    await runCase("15 Russian UI", async () => {
      const RU = { lang: "ru-RU" }; // OS/WebView language → default UI language
      const toolbarLabels = () => evaluate(`[...document.querySelectorAll(".toolbar .tool > span")].map((s) => s.textContent.trim())`);
      const dialogTitles = `[...document.querySelectorAll('[role=dialog], .rc, .s-pop')].map((d) => (d.getAttribute("aria-label") || d.querySelector("header, .bar")?.textContent || "").trim())`;

      // login page
      await viewport(1440, 900);
      await goto("/teacher.html", RU);
      await waitFor(`${q(".login form button")}`, "login form");
      const login = await evaluate(`document.querySelector(".login").innerText`);
      item("ru login page is Russian", cyr(login) && !englishLeft(login).length, `English left: ${englishLeft(login).join(", ")}`, await shot("15a ru login"));

      // toolbar labels + layout at both sizes (same check as case 5)
      for (const [w, h] of [[1280, 800], [1440, 900]]) {
        await teacher([w, h], RU);
        await sleep(200);
        const labels = await toolbarLabels();
        const eng = labels.filter((l) => !cyr(l) || englishLeft(l).length);
        item(`${w}x${h}: ${labels.length} toolbar labels are Russian`, labels.length > 10 && !eng.length, eng.map((l) => JSON.stringify(l)).join(", "));
        const r = await evaluate(TOOLBAR_LAYOUT);
        item(`${w}x${h}: Russian toolbar, no overlap/clipping`, r.bad.length === 0, r.bad.join("; "), await shot(`15 ru toolbar ${w}x${h}`));
        if (r.warn.length) console.log(`  note ${w}x${h}: ${r.warn.join("; ")}`);
      }

      // status bar, side panel, dock
      await teacher([1440, 900], RU);
      for (const [what, sel] of [["status bar", ".status"], ["right panel", ".side-head, .fgrid"], ["dock", ".dock"]]) {
        const txt = await evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText).join(" ")`);
        item(`ru ${what} has no English`, !englishLeft(txt).length, `English left: ${englishLeft(txt).join(", ")}`);
      }

      // every dialog reachable from the toolbar and the side head: title must be Russian
      let base = await state();
      const reopen = async () => (await teacher([1440, 900], RU));
      const titlesSeen = [];
      const tryOpen = async (label, open) => {
        const before = await state();
        const e0 = errors.length;
        try { await open(); } catch (e) { item(`ru ${label}`, false, e.message); return; }
        await settle(before);
        const titles = (await evaluate(dialogTitles)).filter(Boolean);
        for (const t of titles.slice(before.dialogs)) {
          titlesSeen.push(t);
          const eng = englishLeft(t);
          item(`ru dialog "${t}" (${label})`, cyr(t) && !eng.length && errors.length === e0, (eng.length ? `English left: ${eng.join(", ")}` : "") + (errors.length > e0 ? " uncaught: " + errors.slice(e0).join(" || ") : ""), eng.length || !cyr(t) ? await shot(`15 ru dialog ${label}`) : "");
          const body = await evaluate(`[...document.querySelectorAll('[role=dialog], .rc')].pop()?.innerText ?? ""`);
          const left = englishLeft(body);
          if (left.length) item(`ru dialog "${t}" body has no English`, false, left.slice(0, 15).join(", "), await shot(`15 ru dialog body ${label}`));
        }
        if (await closeAll()) base = await reopen();
        else if ((await state()).sig !== base.sig) base = await reopen();
      };
      const tools = await evaluate(`[...document.querySelectorAll(".toolbar .tool")].map((b) => ({ label: b.title, menu: !!b.querySelector(".caret") }))`);
      for (const t of tools) {
        const sel = `[...document.querySelectorAll(".toolbar .tool")].find((b) => b.title === ${JSON.stringify(t.label)})`;
        if (!t.menu) { await tryOpen(t.label, () => click(sel)); continue; }
        await click(sel);
        await sleep(300);
        const items = await evaluate(`[...document.querySelectorAll(".menu button")].map((b) => b.textContent.trim())`);
        const eng = items.filter((l) => englishLeft(l).length);
        item(`ru menu "${t.label}" items are Russian`, items.length > 0 && !eng.length, eng.join(", "));
        await closeAll();
        for (let i = 0; i < items.length; i++) {
          await tryOpen(`${t.label} › ${items[i]}`, async () => {
            await click(sel);
            await waitFor(`document.querySelectorAll(".menu button").length > ${i}`, "menu");
            await sleep(150);
            await click(q(".menu button", i));
          });
        }
      }
      for (const b of await evaluate(`[...document.querySelectorAll(".side-head button[title], .toolbar .right button[title]")].map((b) => b.title)`)) {
        item(`ru button title "${b}" is Russian`, cyr(b) && !englishLeft(b).length);
      }
      const settingsBtn = `[...document.querySelectorAll(".side-head button[title]")].find((b) => b.querySelector("svg") && /Настройк/i.test(b.title))`;
      if (await evaluate(`!!${settingsBtn}`)) await tryOpen("Settings", () => click(settingsBtn));
      else item("ru Settings button found (title contains «Настройки»)", false, await evaluate(`[...document.querySelectorAll(".side-head button[title]")].map((b) => b.title).join(", ")`));
      item("ru: at least 15 dialogs checked", titlesSeen.length >= 15, `${titlesSeen.length}: ${titlesSeen.join(" | ")}`);

      // student page
      await viewport(1024, 700);
      await goto("/student.html", { svc: "paired", ...RU });
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      await sleep(300);
      const panel = await evaluate(`document.body.innerText`);
      item("ru student panel is Russian", cyr(panel) && !englishLeft(panel).length, `English left: ${englishLeft(panel).join(", ")}`, await shot("15 ru student panel"));
      await goto("/student.html", { svc: "unpaired", ...RU });
      await waitFor(`document.querySelectorAll(".s-setup .list .item b").length === 2`, "room list");
      const join = await evaluate(`document.body.innerText`);
      item("ru student join screen is Russian", cyr(join) && !englishLeft(join).length, `English left: ${englishLeft(join).join(", ")}`, await shot("15 ru student join"));
      for (const [label, cmds, enTitle] of OVERLAYS) {
        await goto("/student.html", { svc: "paired", ...RU });
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        for (const m of [cmds].flat()) await emit("cmd", m);
        try {
          await waitFor(`document.querySelector(".s-pop header")`, "pop-up", 5000);
          await sleep(200);
          const h = await evaluate(`[...document.querySelectorAll(".s-pop header")].map((x) => x.textContent.trim()).join(" | ")`);
          item(`ru student overlay ${label}: "${h}"`, cyr(h) && !h.includes(enTitle) && !englishLeft(h).length, englishLeft(h).join(", "));
        } catch (e) {
          item(`ru student overlay ${label}`, false, e.message);
        }
      }

      // editor and whiteboard
      for (const p of ["editor", "whiteboard"]) {
        await viewport(1440, 900);
        await goto(`/${p}.html`, RU);
        await sleep(500);
        const txt = await evaluate(`document.getElementById("root").innerText + " " + [...document.querySelectorAll("[title], [placeholder]")].map((e) => (e.title || "") + " " + (e.placeholder || "")).join(" ")`);
        item(`ru ${p} is Russian`, cyr(txt) && !englishLeft(txt).length, `English left: ${englishLeft(txt).slice(0, 20).join(", ")}`, await shot(`15 ru ${p}`));
      }
    });

    await runCase("16 language switch in Settings (and back)", async () => {
      const langSel = `[...document.querySelectorAll('[role=dialog] select')].find((s) => [...s.options].some((o) => o.value === "ru") && [...s.options].some((o) => o.value === "en"))`;
      const pick = (v) => evaluate(`(() => { const s = ${langSel}; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event("change", { bubbles: true })); return s.value; })()`);
      const settings = `document.querySelector('.side-head button[title="Settings"], .side-head button[title="Настройки"]')`;
      const labels = () => evaluate(`[...document.querySelectorAll(".toolbar .tool > span")].map((s) => s.textContent.trim()).join(" | ")`);
      await teacher();
      item("starts in English (navigator en-US)", !cyr(await labels()), await labels());
      await click(settings);
      await waitFor(`document.querySelector("[role=dialog]")`, "Settings dialog");
      if (!(await evaluate(`!!${langSel}`))) {
        // the option may live on another tab
        for (let i = 0; i < (await count("[role=dialog] .tabs button")) && !(await evaluate(`!!${langSel}`)); i++) await click(q("[role=dialog] .tabs button", i)), await sleep(150);
      }
      if (!(await evaluate(`!!${langSel}`))) return item("Settings has a language select with en/ru", false, "", await shot("16 settings"));
      item("Settings has a language select with en/ru", true);
      const c0 = await evaluate(`window.__calls.length`);
      await pick("ru");
      await sleep(400);
      const ru = await labels();
      item("choosing Русский switches the toolbar without a reload", cyr(ru), ru, await shot("16 switched to ru"));
      item("dialog title follows the language", cyr(await evaluate(`document.querySelector("[role=dialog] header").textContent`)));
      const saved = await evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "cfg_set").map((c) => JSON.stringify(c.args))`);
      item("language saved in the teacher config (cfg_set)", saved.some((x) => /"ru"/.test(x)), saved.join(" "));
      await pick("en");
      await sleep(400);
      const en = await labels();
      item("switching back to English restores English labels", !cyr(en) && /Broadcast/i.test(en), en, await shot("16 back to en"));
      await closeAll();
    });

    // the file picker (plugin dialog) returns a clip; share is already mocked
    const pickClip = `(() => { const i = window.__TAURI_INTERNALS__, inv = i.invoke; i.invoke = (cmd, args, o) => cmd === "plugin:dialog|open" ? (window.__calls.push({ cmd, args }), Promise.resolve("C:/Users/t/Videos/clip.mp4")) : inv(cmd, args, o); })()`;
    const openFile = `document.querySelector('.player button[title="Open file"]')`;

    await runCase("17 role playing: loading a media file keeps the panel alive", async () => {
      await teacher();
      await evaluate(pickClip);
      await click(tool("Role playing"));
      await waitFor(openFile, "role playing panel");
      const e0 = errors.length;
      await click(openFile);
      await waitFor(`document.querySelector(".player video") || document.querySelector("[role=alert]")`, "video or crash panel");
      await sleep(500);
      item("panel renders the loaded clip (no render loop / crash panel)", (await evaluate(`${alive} && !!document.querySelector(".player video")`)) && errors.length === e0,
        errors.slice(e0).join(" || "), await shot("17 role playing with clip"));
    });

    await runCase("18 role playing: ending the role play clears the actors' banner", async () => {
      await teacher(); // s03 selected → the actor
      await evaluate(pickClip);
      await click(tool("Role playing"));
      await waitFor(openFile, "role playing panel");
      await click(openFile);
      await waitFor(`document.querySelector(".player video")`, "clip loaded");
      const cleared = (c0) => evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send" && c.args.msg?.t === "status" && c.args.msg.banner === "" && c.args.ids.includes("s03")).length`);
      const startActing = async () => {
        await click(btn("Start role play"));
        await waitFor(btn("Stop role play"), "acting");
        return evaluate(`window.__calls.length`);
      };
      await click(btn("Play to students"));
      await waitFor(btn("Start role play"), "playing");
      let c0 = await startActing();
      await click(btn("Stop role play"));
      await waitFor(btn("Start role play"), "acting stopped");
      item('"Stop role play" sends an empty status banner to the actors', (await cleared(c0)) === 1, `${await cleared(c0)} clearing send(s)`);
      c0 = await startActing();
      await click(`[...document.querySelectorAll("button.btn.danger")].find((b) => b.textContent.trim() === "Stop")`); // the panel's Stop: an earlier "Stop" button exists on the page
      await waitFor(btn("Play to students"), "stopped");
      item('"Stop" while acting sends an empty status banner to the actors', (await cleared(c0)) === 1, `${await cleared(c0)} clearing send(s)`);
    });

    // regression (Windows WebView2): a grid-placed 720p video grew the player's screen and covered the transport bar
    await runCase("19 video dialog: a 720p clip leaves Play clickable", async () => {
      await teacher();
      await evaluate(pickClip);
      await click(tool("Video"));
      const open = `document.querySelector('.player .bar button[title="Open"]')`;
      await waitFor(open, "video dialog");
      await click(open);
      await waitFor(`document.querySelector(".player video")`, "video element");
      // the mock serves no media files (and headless MediaRecorder writes empty WebM): feed the player's <video> the
      // browser's fake 1280x720 camera, which gives it a real 720px intrinsic height like the clip on the Windows PC
      const size = await evaluate(`(async () => {
        const v = document.querySelector(".player video");
        const meta = new Promise((r, j) => { v.addEventListener("loadedmetadata", r, { once: true }); setTimeout(() => j(new Error("no loadedmetadata, media error " + (v.error && v.error.code))), 5000); });
        v.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: { exact: 1280 }, height: { exact: 720 } } });
        await meta;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return v.videoWidth + "x" + v.videoHeight;
      })()`);
      const r = await evaluate(`(() => {
        const v = document.querySelector(".player video"), bar = document.querySelector(".player .bar");
        const play = [...bar.querySelectorAll("button")].find((b) => b.title === "Play" || b.title === "Pause");
        const b = play.getBoundingClientRect(), hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return { onTop: !!hit && play.contains(hit), hit: hit ? hit.tagName + "." + hit.getAttribute("class") : "nothing", videoBottom: v.getBoundingClientRect().bottom, barTop: bar.getBoundingClientRect().top };
      })()`);
      const file = await shot("19 video dialog 720p");
      item(`clip loaded (${size})`, size === "1280x720", size, file);
      item("Play button is on top (elementFromPoint)", r.onTop, `hit ${r.hit}`, file);
      item("video ends above the transport bar", r.videoBottom <= r.barTop + 0.5, `video bottom ${r.videoBottom}, bar top ${r.barTop}`, file);
    });

    // regression: the service reads ids [] as everyone, so "the others" in a one-student class reached the interpreter
    await runCase("20 interpretation with one student: the listener view is not broadcast to everyone", async () => {
      await viewport(1440, 900);
      await goto("/teacher.html");
      await waitFor(`${q(".login form button")}`, "login form");
      await click(q(".login form button"));
      await waitFor(`document.querySelector(".app .toolbar") && window.__listening("student") > 0`, "main shell");
      await emit("student", { ev: "join", ...STUDENTS[0] });
      await waitFor(`document.querySelectorAll(".tile").length === 1`, "1 student tile");
      await click(q(".tile", 0));
      await waitFor(`document.querySelectorAll(".tile.sel").length === 1`, "selection");
      await evaluate(pickClip);
      await click(tool("Simultaneous translation"));
      await waitFor(openFile, "interpretation panel");
      await click(openFile);
      await waitFor(`document.querySelector(".player video")`, "clip loaded");
      const c0 = await evaluate(`window.__calls.length`);
      await click(btn("Interpretation begins"));
      await waitFor(btn("Stop interpreting"), "interpreting");
      await sleep(300);
      const sends = await evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send").map((c) => c.args)`);
      const toInterpreter = sends.filter((a) => JSON.stringify(a.ids) === '["s01"]' && a.msg.v === "media" && a.msg.muted === false);
      const toAll = sends.filter((a) => a.ids.length === 0 && (a.msg.allowOriginal || a.msg.v === "media"));
      item("interpreter gets its own media view (ids [s01], not muted)", toInterpreter.length === 1, JSON.stringify(sends.map((a) => [a.ids, a.msg.t, a.msg.v])));
      item("no listener view sent with ids [] (= everyone)", toAll.length === 0, JSON.stringify(toAll));
      const c1 = await evaluate(`window.__calls.length`);
      await click(btn("Stop interpreting"));
      await waitFor(btn("Interpretation begins"), "stopped");
      await sleep(200);
      const stopAll = await evaluate(`window.__calls.slice(${c1}).filter((c) => c.cmd === "send" && c.args.ids.length === 0 && c.args.msg.t === "view" && c.args.msg.v === "none").length`);
      item('Stop still sends view none to "all" (ids [])', stopAll === 1, `${stopAll} send(s)`);
    });

    // regression: the <video> ref callback re-muted the clip on every re-render, i.e. on every 2 s media sync
    await runCase("21 student: 'hear original quietly' survives media syncs", async () => {
      await student("paired");
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      await emit("cmd", { t: "view", v: "media", url: "/f/t/film.mp4", video: true, muted: true, allowOriginal: true, full: false, title: "x" });
      await waitFor(`document.querySelector(".s-media video") && document.querySelector(".s-media input[type=checkbox]")`, "media view with the original checkbox");
      const vid = `(() => { const v = document.querySelector(".s-media video"); return { muted: v.muted, volume: v.volume }; })()`;
      const box = `document.querySelector(".s-media input[type=checkbox]")`;
      item("starts muted", (await evaluate(vid)).muted === true, JSON.stringify(await evaluate(vid)));
      await click(box);
      await waitFor(`${box}.checked`, "checkbox ticked");
      for (const pos of [2, 4, 6]) {
        await emit("cmd", { t: "media", pos, playing: false });
        await sleep(150);
      }
      const on = await evaluate(vid);
      item("ticked: still unmuted at volume 0.25 after 3 media syncs", on.muted === false && on.volume === 0.25, JSON.stringify(on));
      await click(box);
      await waitFor(`!${box}.checked`, "checkbox unticked");
      await emit("cmd", { t: "media", pos: 8, playing: false });
      await sleep(150);
      const off = await evaluate(vid);
      item("unticked: muted again at full volume", off.muted === true && off.volume === 1, JSON.stringify(off));
    });

    // regression: a double click on Camera broadcast opened two webcam streams and Stop only ended the second
    await runCase("22 camera broadcast: a double click opens one stream that Stop ends", async () => {
      await teacher();
      // slow the camera down like a real webcam so the second click lands while the first is still opening
      await evaluate(`(() => { window.__gum = []; const md = navigator.mediaDevices, orig = md.getUserMedia.bind(md);
        md.getUserMedia = async (c) => { const s = await orig(c); window.__gum.push(s); await new Promise((r) => setTimeout(r, 600)); return s; }; })()`);
      const p = await evaluate(`(() => { const r = ${tool("Camera broadcast")}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await clickAt(p.x, p.y);
      await clickAt(p.x, p.y);
      await waitFor(`${tool("Camera broadcast")}.classList.contains("on")`, "camera on");
      await sleep(1000);
      item("one getUserMedia call for a double click", (await evaluate(`window.__gum.length`)) === 1, `${await evaluate(`window.__gum.length`)} stream(s)`);
      await click(tool("Camera broadcast"));
      await waitFor(`!${tool("Camera broadcast")}.classList.contains("on")`, "camera off");
      await sleep(200);
      const live = await evaluate(`window.__gum.flatMap((s) => s.getTracks()).filter((t) => t.readyState !== "ended").length`);
      item("Stop ends every camera track", live === 0, `${live} track(s) still live`);
    });

    // regression: a released mouse button whose mouseup never arrived left the icon glued to the pointer
    await runCase("23 student icons: a lost mouseup ends the drag", async () => {
      await teacher();
      const tile = q(".tile", 3);
      const at = () => evaluate(`(() => { const t = ${tile}; return { x: t.offsetLeft, y: t.offsetTop }; })()`);
      const r = await evaluate(`(() => { const r = ${tile}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      const mouse = (type, x, y, buttons) => cdp.send("Input.dispatchMouseEvent", { type, x, y, buttons, button: type === "mouseMoved" ? (buttons ? "left" : "none") : "left", clickCount: 1 });
      const p0 = await at();
      await mouse("mouseMoved", r.x, r.y, 0);
      await mouse("mousePressed", r.x, r.y, 1);
      await mouse("mouseMoved", r.x + 40, r.y + 40, 1);
      await sleep(100);
      const p1 = await at();
      item("dragging with the button held moves the icon", p1.x !== p0.x || p1.y !== p0.y, `${JSON.stringify(p0)} → ${JSON.stringify(p1)}`);
      // the button is up now, but no mouseup was delivered (released outside the window)
      await mouse("mouseMoved", r.x + 120, r.y + 120, 0);
      await mouse("mouseMoved", r.x + 200, r.y + 160, 0);
      await sleep(100);
      const p2 = await at();
      item("moving with no button pressed leaves the icon where it was dropped", p2.x === p1.x && p2.y === p1.y, `${JSON.stringify(p1)} → ${JSON.stringify(p2)}`, await shot("23 after lost mouseup"));
      await mouse("mouseReleased", r.x + 200, r.y + 160, 0);
    });

    await runCase("24 multi broadcast: titles, Teacher join, autoplay, wrapping, state survives a panel switch", async () => {
      await teacher(); // s03 selected
      await evaluate(pickClip);
      await click(tool("Multi Broadcast"));
      const card = (i) => `document.querySelectorAll(".side-body .card")[${i}]`;
      await waitFor(btn("Browse", card(1)), "multi broadcast panel");
      // only group 2 gets a file and a student; group 1 stays empty
      await click(btn("Browse", card(1)));
      await waitFor(`${card(1)}.textContent.includes("clip.mp4")`, "group 2 file");
      await click(btn("Specify students", card(1)));
      await waitFor(`${card(1)}.textContent.includes("1 student")`, "group 2 student");
      const c0 = await evaluate(`window.__calls.length`);
      await click(btn("Start broadcasting"));
      await waitFor(btn("Stop broadcasting"), "live");
      await sleep(300);
      const views = await evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send" && c.args.msg?.v === "media").map((c) => [c.args.ids, c.args.msg.title])`);
      item('group 2 is titled "Group 2" (its own number), empty groups get nothing', views.length === 1 && views[0][1] === "Group 2: clip.mp4" && JSON.stringify(views[0][0]) === '["s03"]', JSON.stringify(views));
      const joins = await evaluate(`[...document.querySelectorAll(".side-body .card")].map((c) => !!${btn("Teacher join", "c")})`);
      item('"Teacher join" only on the group with a file', JSON.stringify(joins) === "[false,true,false,false]", JSON.stringify(joins));
      const auto = await evaluate(`(() => { const v = ${card(1)}.querySelector("video"); return v ? v.autoplay : "no video"; })()`);
      item("the teacher's group player autoplays while live", auto === true, String(auto));
      const out = await evaluate(`(() => { const c = ${card(1)}, r = c.getBoundingClientRect();
        return [...c.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().right > r.right + 0.5).map((b) => b.textContent.trim()); })()`);
      item("the group's buttons wrap inside the card", out.length === 0, `outside: ${out.join(", ")}`, await shot("24 multi live"));
      await click(`document.querySelector(".side-head button[title='Back to functions']")`);
      await waitFor(`!${btn("Stop broadcasting")}?.offsetParent`, "functions panel");
      await click(tool("Multi Broadcast"));
      await sleep(300);
      const back = await evaluate(`(() => { const b = ${btn("Stop broadcasting")}; return !!b && !!b.offsetParent; })()`);
      item("back on the panel it still shows Stop broadcasting", back, "", await shot("24 multi reopened"));
      if (back) await click(btn("Stop broadcasting"));
    });

    // regression: with no microphone the exercise answer button did nothing at all, other views showed the raw backend error
    await runCase("25 student: no microphone shows a translated toast", async () => {
      const recIn = async (lang, cmd, label, wait) => {
        await viewport(1024, 700);
        await goto("/student.html", { svc: "paired", noMic: true, lang });
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        await emit("cmd", cmd);
        await waitFor(`${wait} && ${btn(label)}`, `"${label}" button`);
        await click(btn(label));
        await sleep(400);
        return evaluate(`window.__toasts`);
      };
      const EN = "(error) No microphone found — plug one in and try again", RU = "(error) Микрофон не найден — подключите его и попробуйте снова";
      let t = await recIn("en-US", { t: "quiz", kind: "oral", text: "Say it" }, "Record answer", `document.querySelector(".s-modal")`);
      item("exercise (oral quiz): English toast", t.includes(EN), JSON.stringify(t));
      t = await recIn("ru-RU", { t: "view", v: "repeat", url: "/f/t/lesson.mp3", name: "lesson.mp3" }, "Записать свой голос", `document.querySelector(".s-practice")`);
      item("repeat view: Russian toast", t.includes(RU), JSON.stringify(t));
      t = await recIn("en-US", { t: "view", v: "exam", paper: PAPER, title: "Unit 3", slot: "A", endsAt: Date.now() + 600000, minSubmitAt: 0 }, "Record answer", `document.querySelector(".s-exam .paper .q")`);
      item("exam oral question: English toast", t.includes(EN), JSON.stringify(t), await shot("25 exam no mic"));
    });

    // regression: banners and the lock text were translated on the teacher, so a Russian student read the English teacher's language
    await runCase("26 teacher in English, student in Russian: banners and lock text in Russian", async () => {
      const RU = JSON.parse(readFileSync(join(FRONT, "src/locales/ru.json"), "utf8"));
      const sent = (c0, f) => evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send" && (${f})(c.args)).map((c) => c.args.msg)`);
      // --- teacher (English): capture what goes to the students
      await teacher(); // s03 selected
      // interpretation and role play stay mounted (hidden) once opened: look only at the visible panel
      const vis = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.offsetParent)`;
      const openFile = vis('.player button[title="Open file"]'), video = vis(".player video");
      await evaluate(pickClip);
      await click(tool("Simultaneous translation"));
      await waitFor(openFile, "interpretation panel");
      await click(openFile);
      await waitFor(video, "clip loaded");
      let c0 = await evaluate(`window.__calls.length`);
      await click(btn("Interpretation begins"));
      await waitFor(btn("Stop interpreting"), "interpreting");
      await sleep(300);
      const [interp] = await sent(c0, `(a) => JSON.stringify(a.ids) === '["s03"]' && a.msg.v === "media"`);
      const [listener] = await sent(c0, `(a) => !a.ids.includes("s03") && a.msg.v === "media"`);
      await click(btn("Stop interpreting"));
      await waitFor(btn("Interpretation begins"), "stopped");
      await click(tool("Role playing"));
      await waitFor(openFile, "role playing panel");
      await click(openFile);
      await waitFor(video, "role play clip");
      await click(btn("Play to students"));
      await waitFor(btn("Start role play"), "playing");
      c0 = await evaluate(`window.__calls.length`);
      await click(btn("Start role play"));
      await waitFor(btn("Stop role play"), "acting");
      const [turn] = await sent(c0, `(a) => a.msg.t === "status" && !!a.msg.banner`);
      await click(btn("Stop role play"));
      c0 = await evaluate(`window.__calls.length`);
      await click(tool("Tools"));
      await waitFor(`${btn("Lock screen")}`, "Tools menu");
      await sleep(150);
      await click(btn("Lock screen"));
      await sleep(300);
      const [lock] = await sent(c0, `(a) => a.msg.v === "lock"`);
      item("teacher sent the interpreter, listener, role play and lock messages", !!(interp && listener && turn && lock), JSON.stringify({ interp: !!interp, listener: !!listener, turn: !!turn, lock: !!lock }));
      // --- the same messages on a student whose UI is Russian
      const show = async (msgs, sel) => {
        await viewport(1024, 700);
        await goto("/student.html", { svc: "paired", lang: "ru-RU" });
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        for (const m of msgs) await emit("cmd", m);
        await waitFor(`document.querySelector(${JSON.stringify(sel)})`, sel);
        await sleep(200);
        return evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.textContent).join(" | ")`);
      };
      const has = (txt, want) => item(`ru student shows "${want}"`, txt.includes(want), txt);
      if (interp) has(await show([interp], ".s-banner"), RU["ip.please"]);
      if (listener) has(await show([listener], ".s-banner"), RU["ip.interpreterIs"].replace("{name}", "Student 03"));
      if (turn) has(await show([turn], ".s-banner"), RU["rpl.yourTurn"]);
      if (lock) has(await show([lock], ".s-lock .text"), RU["tb.lockText"]);
      await shot("26 ru student lock");
    });

    // regression: the player's screen kept min-height 120px, so a ~90px audio player clipped its whole control bar
    await runCase("27 small media player (height 96) shows its control bar", async () => {
      await teacher(); // s03 selected
      await evaluate(pickClip);
      await click(tool("Multi Broadcast"));
      const card = `document.querySelectorAll(".side-body .card")[0]`;
      await waitFor(btn("Browse", card), "multi broadcast panel");
      await click(btn("Browse", card));
      await waitFor(`${card}.textContent.includes("clip.mp4")`, "group 1 file");
      await click(btn("Specify students", card));
      await click(btn("Start broadcasting"));
      await waitFor(`${card}.querySelector(".player .bar")`, "live group player"); // the live, non-preview player is 96px tall
      const r = await evaluate(`(() => { const p = ${card}.querySelector(".player"), b = p.querySelector(".bar"), pr = p.getBoundingClientRect(), br = b.getBoundingClientRect();
        return { player: [Math.round(pr.top), Math.round(pr.bottom)], bar: [Math.round(br.top), Math.round(br.bottom)], barH: br.height }; })()`);
      item("the control bar is inside the player box and not squashed", r.bar[1] <= r.player[1] + 0.5 && r.barH > 20, JSON.stringify(r), await shot("27 small player"));
      await click(btn("Stop broadcasting"));
    });

    // regression: students the teacher logged out (Tools › Student logout) still counted as "Logged in"
    await runCase("28 status bar: Student logout lowers the Logged in count", async () => {
      await teacher(); // s03 selected
      for (const id of ["s03", "s04"]) await emit("msg", { id, msg: { t: "login", name: `Name ${id}`, sid: "7" } });
      const logged = `document.querySelector(".status").textContent.replace(/\\s+/g, " ").match(/Logged in (\\d+)/)?.[1]`;
      await waitFor(`${logged} === "2"`, "2 logged in");
      item("two students signed in → Logged in 2", true);
      await click(tool("Tools"));
      await waitFor(btn("Student logout"), "Tools menu");
      await sleep(150);
      await click(btn("Student logout"));
      await sleep(400);
      const n = await evaluate(logged);
      item("after Student logout of one of them → Logged in 1", n === "1", `Logged in ${n}`, await shot("28 status after logout"));
    });

    // regression: every roll call / sign-in form went back to the computer name and an empty ID
    await runCase("29 student: roll call and sign-in remember the name and ID", async () => {
      await student("paired");
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      const form = (label) => `[...document.querySelectorAll("form")].find((f) => [...f.querySelectorAll("button")].some((b) => b.textContent.trim() === ${JSON.stringify(label)}))`;
      const fields = (label) => evaluate(`[...${form(label)}.querySelectorAll("input")].map((i) => i.value)`);
      await emit("cmd", { t: "rollcall", secs: 60 });
      await waitFor(form("I'm here"), "roll call form");
      item("first roll call starts from the computer name", JSON.stringify(await fields("I'm here")) === '["PC-01",""]', JSON.stringify(await fields("I'm here")));
      await evaluate(`(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        [...${form("I'm here")}.querySelectorAll("input")].forEach((i, k) => { set.call(i, ["Anna Petrova", "42"][k]); i.dispatchEvent(new Event("input", { bubbles: true })); }); })()`);
      await click(btn("I'm here"));
      await waitFor(`!${form("I'm here")}`, "roll call closed");
      await emit("cmd", { t: "rollcall", secs: 60 });
      await waitFor(form("I'm here"), "second roll call");
      await sleep(150);
      const again = await fields("I'm here");
      item("the next roll call is prefilled with what was entered", JSON.stringify(again) === '["Anna Petrova","42"]', JSON.stringify(again));
      await click(btn("I'm here"));
      await waitFor(`!${form("I'm here")}`, "roll call closed");
      await emit("cmd", { t: "logon_prompt" });
      await waitFor(form("Sign in"), "sign-in form");
      await sleep(150);
      const logon = await fields("Sign in");
      item("the sign-in form is prefilled too", JSON.stringify(logon) === '["Anna Petrova","42"]', JSON.stringify(logon), await shot("29 sign-in prefilled"));
    });

    // regression: the camera's view title was sent already translated, so a Russian student read "Teacher's camera"
    await runCase("30 teacher in English, student in Russian: camera and screen titles in Russian", async () => {
      const RU = JSON.parse(readFileSync(join(FRONT, "src/locales/ru.json"), "utf8"));
      const views = (c0) => evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send" && c.args.msg?.t === "view" && c.args.msg.v === "screen").map((c) => ({ ids: c.args.ids, msg: c.args.msg }))`);
      // --- teacher (English)
      await teacher(); // s03 selected
      let c0 = await evaluate(`window.__calls.length`);
      await click(tool("Camera broadcast"));
      await waitFor(`${tool("Camera broadcast")}.classList.contains("on")`, "camera on");
      await sleep(300);
      const [cam] = await views(c0);
      // a student that rejoins during the camera cast gets the camera view again
      c0 = await evaluate(`window.__calls.length`);
      await emit("student", { ev: "leave", id: "s05" });
      await sleep(200);
      await emit("student", { ev: "join", ...STUDENTS[4] });
      await sleep(500);
      const rejoin = (await views(c0)).find((v) => JSON.stringify(v.ids) === '["s05"]');
      await click(tool("Camera broadcast"));
      await waitFor(`!${tool("Camera broadcast")}.classList.contains("on")`, "camera off");
      c0 = await evaluate(`window.__calls.length`);
      await click(tool("Screen Broadcast"));
      await sleep(1500);
      const [scr] = await views(c0);
      if (scr) await click(tool("Stop"));
      item("teacher sent the camera, rejoin and screen views", !!(cam && rejoin && scr), JSON.stringify({ cam: cam?.msg, rejoin: rejoin?.msg, scr: scr?.msg }));
      item("a rejoining student gets the camera windowed, not full screen", rejoin?.msg.full === false, JSON.stringify(rejoin?.msg));
      // --- the same views on a student whose UI is Russian
      const title = async (msg) => {
        await viewport(1024, 700);
        await goto("/student.html", { svc: "paired", lang: "ru-RU" });
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        await emit("cmd", msg);
        await waitFor(`document.querySelector(".s-screen")`, "screen view");
        await sleep(200);
        return evaluate(`document.querySelector(".s-title")?.textContent ?? "(no title)"`);
      };
      for (const [label, v, want] of [["camera", cam, RU["cam.title"]], ["camera after rejoin", rejoin, RU["cam.title"]], ["screen broadcast", scr, RU["hub.teacherScreen"]]]) {
        if (!v) continue;
        const got = await title({ ...v.msg, full: false }); // the screen cast goes full screen by default: show it windowed to see its title
        item(`ru student, ${label}: title "${want}"`, got === want, got);
      }
      await shot("30 ru student screen title");
    });

    // regressions: Exam begins without a question file started recording in silence; default texts went in the teacher's
    // language; a test record during an exam reused the exam's recorder ("Recording…" of the exam, nothing uploaded)
    await runCase("31 oral exam: no-file guard, texts in the student's language, a test record gets its own recorder", async () => {
      const RU = JSON.parse(readFileSync(join(FRONT, "src/locales/ru.json"), "utf8"));
      const orals = (c0) => evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send" && c.args.msg?.v === "oral").map((c) => c.args.msg)`);
      const dlg = `document.querySelector("[role=dialog]")`;
      // --- teacher (English)
      await teacher();
      await click(tool("Oral Exam"));
      await waitFor(btn("Exam begins", dlg), "Oral Exam dialog");
      let c0 = await evaluate(`window.__calls.length`);
      const t0 = await evaluate(`window.__toasts.length`);
      await click(btn("Exam begins", dlg)); // source "Media file", no file picked
      await sleep(400);
      const warn = await evaluate(`window.__toasts.slice(${t0})`);
      item('"Exam begins" with no media file shows the pick-a-file toast', warn.some((x) => x.startsWith("(error) Choose the question's media file first")), JSON.stringify(warn));
      item("…and sends no oral view", (await orals(c0)).length === 0, JSON.stringify(await orals(c0)));
      item("…and stays ready to begin", await evaluate(`!!${btn("Exam begins", dlg)}`));
      c0 = await evaluate(`window.__calls.length`);
      await click(btn("Test record", dlg));
      await sleep(300);
      const [test] = await orals(c0);
      await click(`[...${dlg}.querySelectorAll("label.check")].find((l) => l.textContent.includes("Teacher's voice")).querySelector("input")`);
      c0 = await evaluate(`window.__calls.length`);
      await click(btn("Exam begins", dlg));
      await waitFor(btn("End and collect", dlg), "exam live");
      const [exam] = await orals(c0);
      await click(btn("End and collect", dlg));
      await waitFor(btn("Exam begins", dlg), "exam ended");
      await evaluate(`(() => { const ta = [...${dlg}.querySelectorAll("textarea")][0], set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        set.call(ta, "Describe your favourite hobby."); ta.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      c0 = await evaluate(`window.__calls.length`);
      await click(btn("Exam begins", dlg));
      await waitFor(btn("End and collect", dlg), "second exam live");
      const [custom] = await orals(c0);
      await click(btn("End and collect", dlg));
      item("teacher sent the test, default exam and custom exam views", !!(test && exam && custom), JSON.stringify({ test, exam, custom }));
      if (!(test && exam && custom)) return;
      // --- the same views on a student whose UI is Russian
      const fresh = async () => {
        await viewport(1024, 700);
        await goto("/student.html", { svc: "paired", lang: "ru-RU" });
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
      };
      const card = `document.querySelector(".s-oral .s-card")?.innerText ?? ""`;
      const show = async (msg) => (await fresh(), await emit("cmd", msg), await waitFor(`document.querySelector(".s-oral")`, "oral view"), await sleep(200), evaluate(card));
      let txt = await show(test);
      item("ru student, test record: Russian tip and sentence", txt.includes(RU["oe.testTip"]) && txt.includes(RU["oe.sentenceDefault"]), txt);
      txt = await show(exam);
      item("ru student, exam with the default tip: Russian tip", txt.includes(RU["oe.tipDefault"]), txt);
      txt = await show(custom);
      item("ru student, exam with a custom tip: shown as typed", txt.includes("Describe your favourite hobby."), txt);
      // the exam is recording; then the teacher sends a test record
      await fresh();
      c0 = await evaluate(`window.__calls.length`);
      await emit("cmd", exam);
      await waitFor(`document.querySelector(".s-oral") && document.querySelector(".s-oral").innerText.includes(${JSON.stringify(RU["sv.recording"])})`, "exam recording");
      item("exam view starts recording (rec_start)", (await evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "rec_start").length`)) === 1);
      await emit("cmd", test);
      await waitFor(`document.querySelector(".s-oral")?.innerText.includes(${JSON.stringify(RU["sv.micTest"])})`, "mic test view");
      await sleep(300);
      const s = await evaluate(`(() => { const o = document.querySelector(".s-oral"); return { recording: o.innerText.includes(${JSON.stringify(RU["sv.recording"])}), record: [...o.querySelectorAll("button")].some((b) => b.textContent.trim() === ${JSON.stringify(RU["rp.record"])}) }; })()`);
      item("a test record during the exam shows its own Record button, not the exam's Recording…", s.record && !s.recording, JSON.stringify(s), await shot("31 ru test record after exam"));
    });

    // regression: media urls carried the teacher's default-route address (login ip 192.168.1.10 in the mock), unreachable
    // from a student on the teacher's other network; now they are paths the student resolves against the teacher it reached
    await runCase("32 media urls are paths the student resolves against its own teacher address", async () => {
      const isPath = (u) => typeof u === "string" && u.startsWith("/f/") && !/^[a-z]+:|\/\//i.test(u);
      const sent = (c0, f) => evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send" && (${f})(c.args.msg)).map((c) => c.args.msg)`);
      const dlg = `document.querySelector("[role=dialog]")`;
      await teacher(); // s03 selected
      await evaluate(pickClip);
      // oral exam with a question file
      await click(tool("Oral Exam"));
      await waitFor(btn("Exam begins", dlg), "Oral Exam dialog");
      await click(`${dlg}.querySelector('.player button[title="Open"]')`);
      await sleep(400);
      let c0 = await evaluate(`window.__calls.length`);
      await click(btn("Exam begins", dlg));
      await waitFor(btn("End and collect", dlg), "exam live");
      const [oral] = await sent(c0, `(m) => m.v === "oral"`);
      await click(btn("End and collect", dlg));
      await closeAll();
      item("oral exam question url is a bare /f/ path", isPath(oral?.url), JSON.stringify(oral?.url));
      // self-learning materials
      await click(tool("Self-learning"));
      await waitFor(btn("Add materials", dlg), "Self-learning dialog");
      await click(btn("Add materials", dlg));
      await waitFor(`${dlg}.textContent.includes("clip.mp4")`, "material added");
      c0 = await evaluate(`window.__calls.length`);
      await click(`[...${dlg}.querySelectorAll("button")].find((b) => /^Start for/.test(b.textContent.trim()))`);
      await sleep(400);
      const [study] = await sent(c0, `(m) => m.v === "study"`);
      await closeAll();
      item("self-learning item url is a bare /f/ path", isPath(study?.items?.[0]?.url), JSON.stringify(study?.items));
      // media to a group (Multi Broadcast uses the same studentSrc as video/media)
      await click(tool("Multi Broadcast"));
      const card = `document.querySelectorAll(".side-body .card")[0]`;
      await waitFor(btn("Browse", card), "multi broadcast panel");
      await click(btn("Browse", card));
      await waitFor(`${card}.textContent.includes("clip.mp4")`, "group file");
      await click(btn("Specify students", card));
      c0 = await evaluate(`window.__calls.length`);
      await click(btn("Start broadcasting"));
      await waitFor(btn("Stop broadcasting"), "live");
      const [media] = await sent(c0, `(m) => m.v === "media"`);
      await click(btn("Stop broadcasting"));
      item("media view url is a bare /f/ path", isPath(media?.url), JSON.stringify(media?.url));
      // the student (connected to teacher 127.0.0.1:47813 in the mock) builds the full address itself
      const HOST = "http://127.0.0.1:47813/f/";
      if (media) {
        await student("paired");
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        await emit("cmd", media);
        await waitFor(`document.querySelector(".s-media video")`, "student media view");
        const src = await evaluate(`document.querySelector(".s-media video").src`);
        item("student plays the media from its own teacher address", src.startsWith(HOST), src);
      }
      if (oral) {
        await student("paired");
        await waitFor(`document.querySelector(".s-panel")`, "student panel");
        await evaluate(`(() => { const A = window.Audio; window.__audio = []; window.Audio = function (u) { window.__audio.push(u); return new A(u); }; })()`);
        await emit("cmd", oral);
        await waitFor(`window.__audio.length`, "question audio");
        const src = await evaluate(`window.__audio[0]`);
        item("student plays the oral question from its own teacher address", src.startsWith(HOST), src);
      }
    });

    // regression: a question audio that could not load left the student on the oral view without ever recording
    await runCase("33 oral exam: a question that fails to load still starts the recording, once", async () => {
      await student("paired");
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      // a source that cannot play: an error event and no ended event; play() itself never settles (like a stalled load)
      await evaluate(`(() => { const A = window.Audio; window.Audio = function (u) { const a = new A(); a.play = () => new Promise(() => {}); setTimeout(() => a.dispatchEvent(new Event("error")), 300); return a; }; })()`);
      const c0 = await evaluate(`window.__calls.length`);
      await emit("cmd", { t: "view", v: "oral", id: 7, url: "/f/t/missing.mp3", secs: 60 });
      await waitFor(`document.querySelector(".s-oral")`, "oral view");
      await sleep(1500);
      const n = await evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "rec_start").length`);
      item("recording starts after the load error", n >= 1, `${n} rec_start`);
      item("…exactly once", n === 1, `${n} rec_start`, await shot("33 oral after load error"));
      // a real failing url too: the browser's own error plus play() rejecting must still give one recording
      await student("paired");
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      const c1 = await evaluate(`window.__calls.length`);
      await emit("cmd", { t: "view", v: "oral", id: 8, url: "/f/t/missing.mp3", secs: 60 });
      await sleep(1500);
      const m = await evaluate(`window.__calls.slice(${c1}).filter((c) => c.cmd === "rec_start").length`);
      item("a real 404 question: one rec_start (error and play() rejection don't both record)", m === 1, `${m} rec_start`);
    });

    // regression: in the column card (align-items:flex-start) the level meter shrank to width 0 while recording
    await runCase("34 oral exam: the level meter is visible while recording", async () => {
      await student("paired");
      await waitFor(`document.querySelector(".s-panel")`, "student panel");
      await evaluate(`(() => { const A = window.Audio; window.Audio = function () { const a = new A(); a.play = () => new Promise(() => {}); setTimeout(() => a.dispatchEvent(new Event("error")), 100); return a; }; })()`);
      await emit("cmd", { t: "view", v: "oral", id: 9, url: "/f/t/q.mp3", secs: 60 });
      await waitFor(`document.querySelector(".s-oral .s-card.col .vu")`, "recording card with a level meter");
      const r = await evaluate(`(() => { const v = document.querySelector(".s-oral .s-card.col .vu"); return { vu: v.getBoundingClientRect().width, card: v.closest(".s-card").getBoundingClientRect().width }; })()`);
      item("level meter spans the recording card", r.vu > r.card / 2, `vu ${Math.round(r.vu)}px of card ${Math.round(r.card)}px`, await shot("34 oral level meter"));
    });

    // regression: a USB block stayed on the student PC forever; now the student lifts it when the class ends, so the
    // teacher keeps the policy per PC and sends it again when that PC joins
    await runCase("35 device control: kept per PC and sent again on join", async () => {
      const dlg = `document.querySelector("[role=dialog]")`;
      const label = (text, i = 0) => `[...${dlg}.querySelectorAll("fieldset")[${i}].querySelectorAll("label")].find((l) => l.textContent.trim() === ${JSON.stringify(text)}).querySelector("input")`;
      const devSent = (c0) => evaluate(`window.__calls.slice(${c0}).filter((c) => c.cmd === "send" && c.args.msg?.t === "device").map((c) => ({ ids: c.args.ids, msg: c.args.msg }))`);
      const rejoin = async (...ids) => {
        for (const id of ids) await emit("student", { ev: "leave", id });
        await sleep(150);
        const c0 = await evaluate(`window.__calls.length`);
        for (const id of ids) await emit("student", { ev: "join", ...STUDENTS.find((s) => s.id === id) });
        await sleep(400);
        return devSent(c0);
      };
      const apply = async (usb) => {
        await click(tool("Device Control"));
        await waitFor(btn("Apply", dlg), "Device Control dialog");
        await click(label(usb));
        await click(btn("OK", dlg));
        await sleep(300);
      };
      await teacher(); // s03 selected
      await apply("Forbid");
      const layout = await evaluate(`window.__calls.filter((c) => c.cmd === "cfg_set" && c.args.patch.layout).pop()?.args.patch.layout`);
      item("policy stored on the selected PC only", layout?.s03?.device?.usb === "forbid" && !Object.entries(layout ?? {}).some(([id, l]) => id !== "s03" && l.device),
        JSON.stringify(Object.fromEntries(Object.entries(layout ?? {}).filter(([, l]) => l.device))));
      let sent = await rejoin("s03", "s04");
      item("rejoin of that PC gets its policy again, the other PC gets none",
        sent.length === 1 && sent[0].ids.join() === "s03" && sent[0].msg.usb === "forbid" && sent[0].msg.cdrom === true, JSON.stringify(sent));
      // an open policy is not resent: nothing to restore
      await waitFor(`document.querySelectorAll(".tile.sel").length === 1`, "s03 still selected");
      await apply("Allow");
      sent = await rejoin("s03");
      item("after Allow, a rejoin sends no device message", sent.length === 0, JSON.stringify(sent));
    });
  } finally {
    await cleanup(browserWs);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} cases passed; screenshots in ${OUT}`);
  for (const r of failed) for (const i of r.items.filter((i) => !i.ok)) console.log(`  FAIL ${r.name} › ${i.name}: ${i.detail}`);
  process.exitCode = failed.length || !results.length ? 1 : 0;
}

main().catch(async (e) => {
  console.error(e);
  await cleanup();
  process.exit(1);
});
