import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { BookOpen, FileUp, Hand, Headphones, MessageSquare, Mic, RefreshCw, Users, WifiOff } from "lucide-react";
import "../shared/styles.css";
import "./student.css";
import { invoke, listen, pickFile, pickSave } from "../shared/tauri";
import { confirm, Dialog, ErrorBoundary, prompt, Prompts, toast, Toasts, useInterval, Vu } from "../shared/ui";
import { S, set, showPanel, st, startStudent, toTeacher } from "./state";
import { Views } from "./views";
import { Overlays } from "./overlays";

type Room = { ip: string; port: number; room: string; teacher: string; course: string; kid: string; pairing: boolean };

/** Pair with a classroom: pick a room found on the network, type the teacher's 6-digit PIN. */
function Join() {
  const svc = S.use((s) => s.svc!);
  const joining = S.use((s) => s.joining);
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [sel, setSel] = useState<Room | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const refresh = () => {
    setRooms(null);
    setErr("");
    invoke<Room[]>("svc_rooms").then(
      (r) => {
        setRooms(r);
        setSel((cur) => r.find((x) => cur && x.ip === cur.ip && x.kid === cur.kid) ?? r.find((x) => x.pairing) ?? null);
      },
      (e) => {
        setRooms([]);
        setErr(String(e));
      },
    );
  };
  useEffect(refresh, []);
  const join = async () => {
    if (!sel) return;
    setBusy(true);
    setErr("");
    try {
      await invoke("svc_pair", { ip: sel.ip, port: sel.port, pin, admin: joining?.admin ?? "" });
      set({ joining: null });
      toast(`Joined ${sel.room || sel.teacher}`);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="s-setup" onSubmit={(e) => (e.preventDefault(), join())}>
      <h1><Headphones color="#2563eb" /> Join a classroom</h1>
      <div className="muted">Choose your classroom, then type the 6-digit PIN your teacher shows in “Add computers”.</div>
      <div className="row"><b className="grow">Classrooms</b><button type="button" className="btn sm ghost" disabled={!rooms} onClick={refresh}><RefreshCw size={13} />Refresh</button></div>
      <div className="list" style={{ maxHeight: 220 }}>
        {!rooms && <div className="item muted">Looking for classrooms…</div>}
        {rooms?.length === 0 && <div className="item muted">No classrooms found. Make sure the teacher app is running, then refresh.</div>}
        {rooms?.map((r) => (
          <div key={r.ip + r.kid} className={"item" + (sel?.ip === r.ip && sel?.kid === r.kid ? " sel" : "")} onClick={() => setSel(r)}>
            <div className="grow">
              <b>{r.room || "Unnamed room"}</b>
              <div className="small muted">{[r.teacher, r.course].filter(Boolean).join(" · ")}</div>
            </div>
            {r.pairing && <span className="small" style={{ color: "var(--ok)" }}>Adding computers</span>}
          </div>
        ))}
      </div>
      <label className="field">PIN<input className="input" inputMode="numeric" autoComplete="off" maxLength={6} placeholder="6 digits" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} /></label>
      {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
      <div className="row">
        {joining && svc.paired && <button type="button" className="btn ghost" onClick={() => set({ joining: null })}>Cancel</button>}
        <span className="spacer" />
        <button className="btn" disabled={!sel || pin.length !== 6 || busy}>{busy ? "Joining…" : "Join"}</button>
      </div>
      <div className="muted small">Computer: {svc.host} · version {svc.version}</div>
    </form>
  );
}

function ServiceDown() {
  return (
    <div className="s-setup">
      <h1><WifiOff color="var(--bad)" /> LanLab service is not running</h1>
      <div className="muted">This app needs the “LanLab Student Service”. Ask your teacher or administrator to start it, or reinstall LanLab Student.</div>
      <div className="muted small">Retrying automatically…</div>
    </div>
  );
}

/** Admin settings (opened from the tray with the admin password). */
function Settings() {
  const open = S.use((s) => s.settings);
  const svc = S.use((s) => s.svc);
  const [f, setF] = useState({ name: "", allowCommands: true, pw: "", pw2: "" });
  const [err, setErr] = useState("");
  useEffect(() => {
    if (open && svc) setF({ name: svc.name === svc.host ? "" : svc.name, allowCommands: svc.allowCommands, pw: "", pw2: "" });
    setErr("");
  }, [open]);
  if (!open || !svc) return null;
  const close = () => set({ settings: null });
  const save = async () => {
    if (f.pw !== f.pw2) return setErr("The new passwords do not match");
    const patch: Record<string, unknown> = { name: f.name.trim(), allowCommands: f.allowCommands };
    if (f.pw) patch.newAdmin = f.pw;
    try {
      await invoke("svc_cfg_set", { admin: open.admin, patch });
      toast("Settings saved");
      close();
    } catch (e) {
      setErr(String(e));
    }
  };
  const leave = async () => {
    if (!(await confirm("Leave classroom", `Disconnect this computer from ${svc.room || "its classroom"}? You will need a new PIN to join again.`))) return;
    invoke("svc_unpair", { admin: open.admin }).then(close, (e) => setErr(String(e)));
  };
  return (
    <Dialog title="Settings" onClose={close} width={400}
      footer={<><button className="btn ghost" onClick={close}>Cancel</button><button className="btn" onClick={save}>Save</button></>}>
      <label className="field">Display name<input className="input" value={f.name} placeholder={svc.host} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={f.allowCommands} onChange={(e) => setF({ ...f, allowCommands: e.target.checked })} />Allow the teacher to run programs on this computer</label>
      <label className="field">New administrator password<input className="input" type="password" value={f.pw} onChange={(e) => setF({ ...f, pw: e.target.value })} /></label>
      <label className="field">Repeat new password<input className="input" type="password" value={f.pw2} onChange={(e) => setF({ ...f, pw2: e.target.value })} /></label>
      <div className="muted small">Leave the password fields empty to keep the current password.</div>
      {svc.paired && <div className="row"><span className="muted small grow">Classroom: {svc.room || "—"}</span><button className="btn sm ghost" onClick={leave}>Leave classroom</button></div>}
      {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
    </Dialog>
  );
}

export async function submitFile() {
  const p = await pickFile(undefined, "Submit a file to the teacher");
  if (!p) return;
  invoke("upload", { path: p, kind: "Submitted", meta: {} }).then(() => toast("Sent to the teacher"), (e) => toast(String(e), true));
}

function Panel() {
  const svc = S.use((s) => s.svc!);
  const teacher = S.use((s) => s.teacher);
  const status = S.use((s) => s.status);
  const hand = S.use((s) => s.hand);
  const offline = S.use((s) => s.offline);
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
          <b>{svc.name || svc.host}</b>
          <div className="small">{teacher ? `${teacher.name} · ${teacher.course}` : `Waiting for the teacher${svc.room ? ` of ${svc.room}` : ""}…`}</div>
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
  const svc = S.use((s) => s.svc);
  const down = S.use((s) => s.svcDown);
  const joining = S.use((s) => s.joining);
  const view = S.use((s) => s.view);
  useEffect(() => {
    startStudent();
    invoke<boolean>("is_wayland").then((w) => {
      if (!w) return;
      showPanel();
      confirm("Xorg session needed", "Screen features need the Xorg session — log out and pick 'Ubuntu on Xorg'");
    }, () => {});
    const un =listen<string>("tray", ({ payload: id }) => tray(id));
    return () => void un.then((f) => f());
  }, []);
  if (!svc && !down) return null;
  return (
    <>
      {down || !svc ? <ServiceDown /> : !svc.paired || joining ? <Join /> : view.v === "none" ? <Panel /> : <Views />}
      <Settings />
      <Overlays />
      <Prompts />
      <Toasts />
    </>
  );
}

async function admin(title: string): Promise<string | null> {
  const pw = await prompt(title, { label: "Administrator password (empty if never set)", password: true });
  if (pw == null) return null;
  const ok = await invoke<boolean>("check_admin", { password: pw }).catch((e) => (toast(String(e), true), null));
  if (ok === null) return null;
  if (!ok) {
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
    case "classroom": {
      const pw = await admin("Change classroom");
      if (pw == null) return;
      set({ joining: { admin: pw } });
      showPanel();
      break;
    }
    case "settings": {
      const pw = await admin("Settings");
      if (pw != null) set({ settings: { admin: pw } });
      break;
    }
    case "about":
      toast(`LanLab Student ${st().svc?.version ?? ""} — ${st().svc?.host ?? ""}`);
      showPanel();
      break;
    case "diag": {
      const pw = await admin("Export diagnostics");
      if (pw == null) return;
      const p = await pickSave("lanlab-student-diagnostics.zip", [{ name: "Zip archive", extensions: ["zip"] }]);
      if (p) invoke("diag_export", { admin: pw, path: p }).then(() => toast("Saved " + p)).catch((e) => toast(String(e), true));
      break;
    }
    case "quit": {
      if (!(await confirm("Exit LanLab Student", "Leave the class and close the program?"))) return;
      const pw = await admin("Exit");
      if (pw != null) invoke("quit", { admin: pw }).catch((e) => toast(String(e), true));
      break;
    }
  }
}

createRoot(document.getElementById("root")!).render(<ErrorBoundary><App /></ErrorBoundary>);
