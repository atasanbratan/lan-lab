import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { BookOpen, FileUp, Hand, Headphones, MessageSquare, Mic, Users, WifiOff } from "lucide-react";
import "../shared/styles.css";
import "./student.css";
import { invoke, listen, pickFile } from "../shared/tauri";
import { confirm, prompt, Prompts, toast, Toasts, useInterval, Vu } from "../shared/ui";
import { Cfg, S, set, showPanel, st, startStudent, toTeacher } from "./state";
import { Views } from "./views";
import { Overlays } from "./overlays";

function Setup() {
  const cfg = S.use((s) => s.cfg!);
  const [f, setF] = useState({ name: cfg.name || cfg.user || "", channel: cfg.channel, key: "" });
  const [err, setErr] = useState("");
  const save = async () => {
    try {
      await invoke("cfg_set", { admin: "", patch: { name: f.name, channel: Number(f.channel), key: f.key.trim().toUpperCase() } });
      set({ cfg: await invoke<Cfg>("cfg_get") });
    } catch (e) {
      setErr(String(e));
    }
  };
  return (
    <form className="s-setup" onSubmit={(e) => (e.preventDefault(), save())}>
      <h1><Headphones color="#2563eb" /> Join your class</h1>
      <div className="muted">Ask your teacher for the channel and classroom key. You only do this once.</div>
      <label className="field">Your name<input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></label>
      <div className="row">
        <label className="field" style={{ width: 90 }}>Channel<input className="input" type="number" min={1} max={255} value={f.channel} onChange={(e) => setF({ ...f, channel: +e.target.value })} /></label>
        <label className="field grow">Classroom key<input className="input" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} placeholder="e.g. K7PX2M9Q" /></label>
      </div>
      {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
      <button className="btn" disabled={!f.key.trim()}>Join</button>
      <div className="muted small">Computer: {cfg.host} · version {cfg.version}</div>
    </form>
  );
}

export async function submitFile() {
  const p = await pickFile(undefined, "Submit a file to the teacher");
  if (!p) return;
  invoke("upload", { path: p, kind: "Submitted", meta: {} }).then(() => toast("Sent to the teacher"), (e) => toast(String(e), true));
}

function Panel() {
  const cfg = S.use((s) => s.cfg!);
  const teacher = S.use((s) => s.teacher);
  const status = S.use((s) => s.status);
  const hand = S.use((s) => s.hand);
  const offline = S.use((s) => s.offline);
  const connError = S.use((s) => s.connError);
  const [level, setLevel] = useState(0);
  useInterval(() => invoke<number>("rec_level").then(setLevel).catch(() => {}), 200);
  const raise = () => {
    const on = !hand;
    set({ hand: on });
    toTeacher({ t: "hand", on });
  };
  return (
    <div className="s-panel">
      <header>
        <Headphones size={22} />
        <div className="grow">
          <b>{cfg.name || cfg.host}</b>
          <div className="small">{teacher ? `${teacher.name} · ${teacher.course}` : connError ? connError : `Looking for the teacher on channel ${cfg.channel}…`}</div>
        </div>
        {!teacher && <WifiOff size={18} />}
      </header>
      {status.banner && <div className="s-banner">{status.banner}</div>}
      {status.group != null && <div className="s-card"><Users size={16} /><div><b>Group {status.group}</b><div className="small muted">{status.members.join(", ") || "—"}</div></div></div>}
      {offline && <div className="s-card warn">Your teacher has signed you out of the class.</div>}
      <div className="s-actions">
        <button className={hand ? "on" : ""} disabled={!teacher} onClick={raise}><Hand size={24} />{hand ? "Lower hand" : "Raise hand"}</button>
        <button disabled={!teacher} onClick={() => set({ chatOpen: true })}><MessageSquare size={24} />Message teacher</button>
        <button disabled={!teacher} onClick={submitFile}><FileUp size={24} />Submit file</button>
        <button onClick={() => set({ view: { t: "view", v: "study", items: [], own: true } })}><BookOpen size={24} />Study folder</button>
      </div>
      <div className="s-mic"><Mic size={14} /><div className="grow"><Vu level={level} /></div></div>
    </div>
  );
}

function App() {
  const cfg = S.use((s) => s.cfg);
  const view = S.use((s) => s.view);
  useEffect(() => {
    startStudent();
    const un = listen<string>("tray", ({ payload: id }) => tray(id));
    return () => void un.then((f) => f());
  }, []);
  if (!cfg) return null;
  return (
    <>
      {!cfg.configured ? <Setup /> : view.v === "none" ? <Panel /> : <Views />}
      <Overlays />
      <Prompts />
      <Toasts />
    </>
  );
}

async function admin(title: string): Promise<string | null> {
  const pw = await prompt(title, { label: "Administrator password (empty if never set)", password: true });
  if (pw == null) return null;
  if (!(await invoke<boolean>("check_admin", { password: pw }))) {
    toast("Wrong administrator password", true);
    return null;
  }
  return pw;
}

async function tray(id: string) {
  switch (id) {
    case "show":
      showPanel();
      break;
    case "message":
      set({ chatOpen: true });
      break;
    case "help":
      set({ hand: true });
      toTeacher({ t: "hand", on: true });
      toast("Your teacher has been asked for help");
      break;
    case "submit":
      submitFile();
      break;
    case "channel": {
      const pw = await admin("Change channel");
      if (pw == null) return;
      const ch = await prompt("Change channel", { label: "Channel (1-255)", value: String(st().cfg!.channel) });
      const key = ch && (await prompt("Classroom key", { label: "Classroom key for this channel (leave empty to keep)" }));
      if (!ch) return;
      await invoke("cfg_set", { admin: pw, patch: { channel: Number(ch), ...(key ? { key: key.trim().toUpperCase() } : {}) } }).then(() => toast("Channel changed"), (e) => toast(String(e), true));
      set({ cfg: await invoke<Cfg>("cfg_get") });
      break;
    }
    case "password": {
      const pw = await admin("Change administrator password");
      if (pw == null) return;
      const n = await prompt("New administrator password", { password: true });
      if (n != null) invoke("cfg_set", { admin: pw, patch: { newAdmin: n } }).then(() => toast("Password changed"), (e) => toast(String(e), true));
      break;
    }
    case "about":
      toast(`LanLab Student ${st().cfg?.version} — ${st().cfg?.host}`);
      showPanel();
      break;
    case "quit": {
      if (!(await confirm("Exit LanLab Student", "Leave the class and close the program?"))) return;
      const pw = await admin("Exit");
      if (pw != null) invoke("quit", { admin: pw }).catch((e) => toast(String(e), true));
      break;
    }
  }
}

createRoot(document.getElementById("root")!).render(<App />);
