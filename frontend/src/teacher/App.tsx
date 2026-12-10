import { useEffect, useState } from "react";
import { Headphones, LogIn } from "lucide-react";
import { invoke } from "../shared/tauri";
import { Prompts, Toasts } from "../shared/ui";
import { Cfg, S, set, st } from "./state";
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
  const [f, setF] = useState({ user: "admin", password: "", course: "", channel: 1, teacher: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (cfg) setF((x) => ({ ...x, course: cfg.course, channel: cfg.channel, teacher: cfg.teacher }));
  }, [cfg]);
  const go = async () => {
    setBusy(true);
    setErr("");
    try {
      if (!hubStarted) {
        hubStarted = true;
        startHub();
      }
      const r = await invoke<{ perms: any; ip: string; key: string }>("login", { ...f, channel: Number(f.channel) });
      const cfg = await invoke<Cfg>("cfg_get");
      set({ cfg, session: { user: f.user, ...r } });
      document.title = `LanLab Teacher — ${f.course || "Class"} (channel ${f.channel})`;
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
        <div className="row">
          <label className="field grow">Course<input className="input" value={f.course} onChange={up("course")} placeholder="e.g. English B1" /></label>
          <label className="field" style={{ width: 90 }}>Channel<input className="input" type="number" min={1} max={255} value={f.channel} onChange={up("channel")} /></label>
        </div>
        {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
        <button className="btn" style={{ height: 38 }} disabled={busy}><LogIn size={16} /> Sign in</button>
        <div className="muted small">Default account: <span className="kbd">admin</span> with an empty password. Students join with the same channel and the classroom key shown in the status bar.</div>
      </form>
    </div>
  );
}

function Shell() {
  return (
    <div className="app">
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
  const session = S.use((s) => s.session);
  const all = Object.values(students);
  const on = all.filter((s) => s.online);
  return (
    <div className="status">
      <span>Total <b>{all.length}</b> students</span>
      <span>Online <b>{on.length}</b></span>
      <span>Logged in <b>{on.filter((s) => s.login).length}</b></span>
      <span>Selected <b>{sel.length}</b></span>
      <span className="key" title="Students need this channel and classroom key">
        {session?.ip} · Channel <b>{cfg?.channel}</b> · Classroom key <b className="kbd" style={{ color: "#1f2937" }}>{st().session?.key}</b>
      </span>
    </div>
  );
}
