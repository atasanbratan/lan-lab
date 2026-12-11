import { useEffect, useState } from "react";
import { Headphones, LogIn, MonitorSmartphone } from "lucide-react";
import { invoke } from "../shared/tauri";
import { Prompts, toast, Toasts } from "../shared/ui";
import { Cfg, License, openDialog, roomName, S, set, st, UNLIMITED, UPDATE_URL } from "./state";
import { newer } from "./logic/semver.ts";
import { startHub } from "./hub";
import { Toolbar } from "./Toolbar";
import { Stage } from "./Stage";
import { RightPanel } from "./RightPanel";
import { Dialogs } from "./dialogs";

export function App() {
  const session = S.use((s) => s.session);
  useEffect(() => {
    invoke<Cfg>("cfg_get").then((cfg) => set({ cfg }));
  }, []);
  return (
    <>
      {session ? <Shell /> : <Login />}
      <Dialogs />
      <Prompts />
      <Toasts />
    </>
  );
}

let hubStarted = false;

function Login() {
  const cfg = S.use((s) => s.cfg);
  const [f, setF] = useState({ user: "admin", password: "", course: "", teacher: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (cfg) setF((x) => ({ ...x, course: cfg.course, teacher: cfg.teacher }));
  }, [cfg]);
  const go = async () => {
    setBusy(true);
    setErr("");
    try {
      if (!hubStarted) {
        hubStarted = true;
        startHub();
      }
      const r = await invoke<{ perms: any; ip: string; channel: number; defaultRoom: string }>("login", f);
      const cfg = await invoke<Cfg>("cfg_get");
      set({ cfg, session: { user: f.user, ...r } });
      document.title = `LanLab Teacher — ${f.course || "Class"} (channel ${r.channel})`;
    } catch (e) {
      setErr(String(e));
    }
    setBusy(false);
  };
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="login">
      <form className="box" onSubmit={(e) => (e.preventDefault(), go())}>
        <h1><Headphones color="#2563eb" /> LanLab Teacher</h1>
        <div className="sub">Digital language lab — sign in to start the class</div>
        <div className="row">
          <label className="field grow">User name<input className="input" value={f.user} onChange={up("user")} autoFocus /></label>
          <label className="field grow">Password<input className="input" type="password" value={f.password} onChange={up("password")} /></label>
        </div>
        <label className="field">Teacher name<input className="input" value={f.teacher} onChange={up("teacher")} /></label>
        <label className="field">Course<input className="input" value={f.course} onChange={up("course")} placeholder="e.g. English B1" /></label>
        {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
        <button className="btn" style={{ height: 38 }} disabled={busy}><LogIn size={16} /> {busy ? "Looking for a free channel…" : "Sign in"}</button>
        <div className="muted small">Default account: <span className="kbd">admin</span> with an empty password. Connect student PCs once with “Add computers” in the status bar.</div>
      </form>
    </div>
  );
}

function Shell() {
  const limitHit = S.use((s) => s.limitHit);
  useEffect(() => {
    invoke<License>("license_get").then((license) => set({ license }), () => {});
    // quiet update check: offline / no answer is fine
    invoke<{ version: string; current: string }>("update_check", { url: st().cfg?.settings.updateUrl || UPDATE_URL })
      .then((r) => r && newer(r.version, r.current) && toast(`LanLab ${r.version} is available — Settings → Updates`), () => {});
  }, []);
  return (
    <div className="app">
      {limitHit > 0 && (
        <div className="lic-banner" role="alert">
          Student limit reached: your license allows {limitHit} students, more computers were refused.
          <button className="btn sm" onClick={() => openDialog("about")}>License…</button>
          <button className="btn sm ghost" onClick={() => set({ limitHit: 0 })}>Dismiss</button>
        </div>
      )}
      <Toolbar />
      <div className="app-main">
        <Stage />
        <RightPanel />
      </div>
      <StatusBar />
    </div>
  );
}

function StatusBar() {
  const students = S.use((s) => s.students);
  const sel = S.use((s) => s.sel);
  const cfg = S.use((s) => s.cfg);
  const lic = S.use((s) => s.license);
  const all = Object.values(students);
  const on = all.filter((s) => s.online);
  return (
    <div className="status">
      <span>Total <b>{all.length}</b> students</span>
      <span>Online <b>{on.length}</b></span>
      <span>Logged in <b>{on.filter((s) => s.login).length}</b></span>
      <span>Selected <b>{sel.length}</b></span>
      {lic && lic.mode !== "Licensed" && (
        <button className="btn sm ghost lic-badge" title={`License: ${lic.mode} — open About → License`} onClick={() => openDialog("about")}>
          {lic.mode === "Trial" ? `Trial: ${lic.daysLeft ?? 0} days left` : `Unlicensed: ${lic.maxStudents === UNLIMITED ? "unlimited" : lic.maxStudents} students`}
        </button>
      )}
      <span className="key">
        <button className="btn sm ghost" onClick={() => openDialog("pairing")}><MonitorSmartphone size={13} />Add computers</button>
        Room <b>{roomName()}</b> · Channel <b>{cfg?.channel}</b>
      </span>
    </div>
  );
}
