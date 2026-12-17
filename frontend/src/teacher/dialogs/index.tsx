import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, FileKey, FolderOpen, Moon, Play, Power, RotateCcw, Send, Trash, UserCheck, Zap } from "lucide-react";
import { baseName, convertFileSrc, invoke, pickDir, pickFiles, pickSave } from "../../shared/tauri";
import { Dialog, fmtBytes, RecordingPlayer, toast, toastErr } from "../../shared/ui";
import { closeDialog, displayName, G, License, online, onlineIds, S, saveCfg, send, set, setVoice, st, targets, UNLIMITED } from "../state";
import { newer } from "../logic/semver.ts";
import { verdict } from "../logic/nettest.ts";
import { CHAT_MAX, chats, files, onStudentMsg, xfers } from "../hub";
import { AnswerAnalysisDialog, ExamInfoDialog, QuestionAnalysisDialog, ScoreAnalysisDialog } from "../panels/Exam";
import { CinemaDialog, OralExamDialog, OralTrainingDialog, StudyDialog } from "./media";
import { DeviceDialog, GroupsDialog, InternetDialog, SettingsDialog, ToolbarDialog } from "./config";
import { RemoteControl } from "../RemoteControl";

const DIALOGS: Record<string, (p: any) => React.ReactNode> = {
  storeVoice: () => <OralTrainingDialog mode="store" />,
  repeat: () => <OralTrainingDialog mode="repeat" />,
  soundPractice: () => <OralTrainingDialog mode="sound" />,
  compare: () => <OralTrainingDialog mode="compare" />,
  cinema: CinemaDialog, oralExam: OralExamDialog, study: StudyDialog,
  internet: InternetDialog, device: DeviceDialog, settings: SettingsDialog, toolbar: ToolbarDialog, groups: GroupsDialog,
  examInfo: ExamInfoDialog, answerAnalysis: AnswerAnalysisDialog, scoreAnalysis: ScoreAnalysisDialog, questionAnalysis: QuestionAnalysisDialog,
  chat: ChatDialog, notice: NoticeDialog, submitted: SubmittedDialog, web: WebDialog, remoteSettings: RemoteSettingsDialog,
  about: AboutDialog, studentDemo: StudentDemoDialog, studentInfo: StudentInfoDialog, transfer: TransferDialog,
  command: CommandDialog, rollcall: RollCallDialog, power: PowerDialog, player: PlayerDialog, pairing: PairingDialog,
  nettest: NetTestDialog, updateStudents: UpdateStudentsDialog,
};

export function Dialogs() {
  const d = S.use((s) => s.dialog);
  const control = S.use((s) => s.control);
  const D = d && DIALOGS[d.id];
  return <>{D && <D {...(d.props ?? {})} />}{control && <RemoteControl id={control} />}</>;
}

const who = (id: string) => (st().students[id] ? displayName(st().students[id]) : id);

// ---------- communication ----------

function ChatDialog({ ids }: { ids?: string[] }) {
  const log = chats.use((c) => c.log);
  const unread = chats.use((c) => c.unread);
  const students = S.use((s) => s.students);
  const [peer, setPeer] = useState<string | "many">(ids && ids.length > 1 ? "many" : ids?.[0] ?? Object.keys(log)[0] ?? targets(true)[0] ?? "");
  const [text, setText] = useState("");
  useEffect(() => {
    if (peer && peer !== "many") chats.set((c) => ({ unread: { ...c.unread, [peer]: 0 } }));
  }, [peer, log]);
  const list = [...new Set([...Object.keys(log), ...onlineIds()])];
  const go = () => {
    const t = text.trim();
    if (!t) return;
    const to = peer === "many" ? ids! : [peer];
    send(to, { t: "chat", from: st().cfg!.teacher || "Teacher", text: t });
    chats.set((c) => ({ log: { ...c.log, ...Object.fromEntries(to.map((id) => [id, [...(c.log[id] ?? []), { me: true, text: t, ts: Date.now() }].slice(-CHAT_MAX)])) } }));
    setText("");
  };
  return (
    <Dialog title="Messages" onClose={closeDialog} width={680} height={480}>
      <div className="row" style={{ alignItems: "stretch", flex: 1, minHeight: 0 }}>
        <div className="list" style={{ width: 200 }}>
          {ids && ids.length > 1 && <div className={"item" + (peer === "many" ? " sel" : "")} onClick={() => setPeer("many")}>{ids.length} selected students</div>}
          {list.map((id) => (
            <div key={id} className={"item" + (peer === id ? " sel" : "")} onClick={() => setPeer(id)}>
              <span className="ellipsis grow">{students[id] ? displayName(students[id]) : id}</span>{unread[id] ? <span className="chip">{unread[id]}</span> : null}
            </div>
          ))}
        </div>
        <div className="col grow" style={{ minHeight: 0 }}>
          <div className="list grow" style={{ padding: 10 }}>
            {peer !== "many" && (log[peer] ?? []).map((m, i) => (
              <div key={i} style={{ textAlign: m.me ? "right" : "left", margin: "4px 0" }}>
                <span style={{ display: "inline-block", padding: "6px 10px", borderRadius: 10, background: m.me ? "var(--blue-100, #dbeafe)" : "#f3f4f6", maxWidth: "80%", whiteSpace: "pre-wrap" }}>{m.text}</span>
              </div>
            ))}
          </div>
          <form className="row" onSubmit={(e) => (e.preventDefault(), go())}>
            <input className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message…" autoFocus disabled={!peer} />
            <button className="btn"><Send size={14} />Send</button>
          </form>
        </div>
      </div>
    </Dialog>
  );
}

function NoticeDialog({ text: init }: { text?: string }) {
  const [text, setText] = useState(init ?? "");
  const [secs, setSecs] = useState(0);
  return (
    <Dialog title="Send notice" onClose={closeDialog} width={480}
      footer={<><button className="btn ghost" onClick={closeDialog}>Cancel</button><button className="btn" onClick={() => {
        if (!text.trim()) return;
        send(targets(), { t: "notice", text, secs });
        toast(`Notice sent to ${targets().length} students`);
        closeDialog();
      }}><Send size={14} />Send to {st().sel.length ? "selected" : "all"}</button></>}>
      <textarea className="input" rows={7} value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="The notice pops up on students' screens." />
      <label className="row">Close automatically after <input className="input" style={{ width: 80 }} type="number" min={0} value={secs} onChange={(e) => setSecs(Math.max(0, +e.target.value))} /> seconds (0 = students close it)</label>
    </Dialog>
  );
}

function SubmittedDialog() {
  const list = files.use((f) => f.list);
  return (
    <Dialog title="Submitted files" onClose={closeDialog} width={640}
      footer={<><button className="btn ghost" onClick={() => invoke<string>("default_dir", { kind: "Submitted" }).then((p) => invoke("open_path", { path: p }))}><FolderOpen size={14} />Open folder</button><span className="spacer" /><button className="btn" onClick={closeDialog}>Close</button></>}>
      {!list.length && <div className="muted">Nothing submitted yet. Students submit with the tray menu → Submit file.</div>}
      <table className="grid"><tbody>{list.map((f, i) => (
        <tr key={i}><td>{f.who}</td><td className="ellipsis" style={{ maxWidth: 300 }}>{baseName(f.path)}</td><td className="muted">{new Date(f.ts).toLocaleTimeString()}</td>
          <td><button className="btn sm ghost" onClick={() => invoke("reveal_path", { path: f.path }).catch(toastErr)}>Show in folder</button></td></tr>
      ))}</tbody></table>
    </Dialog>
  );
}

function WebDialog() {
  const urls = S.use((s) => s.cfg!.urls);
  const [url, setUrl] = useState("https://");
  const open = (u: string) => {
    const full = /^https?:\/\//i.test(u) ? u : "https://" + u;
    send(targets(), { t: "open_url", url: full });
    toast(`Opened on ${targets().length} computers`);
  };
  return (
    <Dialog title="Web demo" onClose={closeDialog} width={520}>
      <div className="muted small">Opens a web page in the default browser on the {st().sel.length ? "selected" : "online"} students' computers.</div>
      <form className="row" onSubmit={(e) => (e.preventDefault(), open(url))}>
        <input className="input grow" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
        <button className="btn">Open</button>
        <button type="button" className="btn ghost" onClick={() => !urls.includes(url) && saveCfg({ urls: [...urls, url] })}>Save</button>
      </form>
      <div className="list" style={{ maxHeight: 240 }}>
        {urls.map((u) => <div key={u} className="item"><span className="ellipsis grow" onDoubleClick={() => open(u)}>{u}</span>
          <button className="btn sm ghost" onClick={() => open(u)}>Open</button><button className="btn sm ghost" onClick={() => saveCfg({ urls: urls.filter((x) => x !== u) })}><Trash size={12} /></button></div>)}
      </div>
    </Dialog>
  );
}

// ---------- tools ----------

function RemoteSettingsDialog() {
  const [f, setF] = useState({ volume: 60, setVol: false, mic: 1, setMic: false, monitorOff: 10, standby: 30, setPower: false, width: 1920, height: 1080, setRes: false });
  const up = (k: keyof typeof f, v: unknown) => setF({ ...f, [k]: v });
  const apply = () => {
    const m: Record<string, unknown> = { t: "settings" };
    if (f.setVol) m.volume = f.volume;
    if (f.setMic) m.mic = f.mic;
    if (f.setPower) Object.assign(m, { monitorOff: f.monitorOff, standby: f.standby });
    if (f.setRes) Object.assign(m, { width: f.width, height: f.height });
    send(targets(), m);
    toast(`Settings sent to ${targets().length} computers`);
  };
  const C = (k: keyof typeof f, l: string) => <label className="check"><input type="checkbox" checked={!!f[k]} onChange={(e) => up(k, e.target.checked)} /><b>{l}</b></label>;
  return (
    <Dialog title="Remote setting" onClose={closeDialog} width={500}
      footer={<><button className="btn ghost" onClick={closeDialog}>Close</button><button className="btn" onClick={apply}>Apply to {st().sel.length ? "selected" : "all"}</button></>}>
      <fieldset>{C("setVol", "Speaker volume")}<input type="range" min={0} max={100} value={f.volume} disabled={!f.setVol} onChange={(e) => up("volume", +e.target.value)} /> {f.volume}%</fieldset>
      <fieldset>{C("setMic", "Microphone volume (LanLab)")}<input type="range" min={0} max={2} step={0.05} value={f.mic} disabled={!f.setMic} onChange={(e) => up("mic", +e.target.value)} /></fieldset>
      <fieldset>{C("setPower", "Power options")}
        <label className="row">Turn off display after <input className="input" style={{ width: 70 }} type="number" min={0} value={f.monitorOff} disabled={!f.setPower} onChange={(e) => up("monitorOff", +e.target.value)} /> min</label>
        <label className="row">Sleep after <input className="input" style={{ width: 70 }} type="number" min={0} value={f.standby} disabled={!f.setPower} onChange={(e) => up("standby", +e.target.value)} /> min (0 = never)</label></fieldset>
      <fieldset>{C("setRes", "Screen resolution")}
        <div className="row"><input className="input" style={{ width: 90 }} type="number" value={f.width} disabled={!f.setRes} onChange={(e) => up("width", +e.target.value)} />×<input className="input" style={{ width: 90 }} type="number" value={f.height} disabled={!f.setRes} onChange={(e) => up("height", +e.target.value)} /></div></fieldset>
    </Dialog>
  );
}

/** "Add computers": students pair while this is open; closing it stops pairing. */
function PairingDialog() {
  const p = S.use((s) => s.pairing);
  const paired = S.use((s) => s.paired);
  useEffect(() => {
    invoke<{ pin: string; room: string }>("pairing_open").then((pairing) => set({ pairing }), (e) => (toastErr(e), closeDialog()));
    return () => {
      invoke("pairing_close").catch(() => {});
      set({ pairing: null });
    };
  }, []);
  return (
    <Dialog title="Add computers" onClose={closeDialog} width={480} footer={<button className="btn" onClick={closeDialog}>Close</button>}>
      <div>On each student PC choose <b>{p?.room ?? "…"}</b> and type this PIN:</div>
      <div style={{ textAlign: "center", fontSize: 56, fontWeight: 700, letterSpacing: 10, color: "var(--blue-700)", fontVariantNumeric: "tabular-nums", padding: "8px 0" }} aria-label="PIN">
        {p ? `${p.pin.slice(0, 3)} ${p.pin.slice(3)}` : "··· ···"}
      </div>
      <div className="muted small">The PIN changes every time this window opens, and after 3 wrong attempts. Students can join only while it is open.</div>
      <b>Added in this session ({paired.length})</b>
      <div className="list" style={{ height: 150 }}>
        {paired.map((x, i) => (
          <div key={i} className="item"><span className="grow ellipsis">{x.info.host ?? "?"}{x.info.user ? ` · ${x.info.user}` : ""}</span><span className="muted">{x.info.ip} · {new Date(x.ts).toLocaleTimeString()}</span></div>
        ))}
      </div>
    </Dialog>
  );
}

function AboutDialog() {
  return (
    <Dialog title="About LanLab" onClose={closeDialog} width={480}>
      <b>LanLab Teacher</b>
      <div className="muted">Cross-platform digital language lab — classroom audio, screen and media broadcasting, exams and student management over the local network.</div>
      <div className="small">Your address: {st().session?.ip} · channel {st().cfg!.channel}</div>
      <LicenseSection />
      <div className="row"><button className="btn ghost" onClick={exportDiagnostics}><Download size={14} />Export diagnostics…</button></div>
      <div className="muted small">A zip for support: log, settings without passwords or keys, versions, network, and the number and OS of online students (no names).</div>
    </Dialog>
  );
}

const LIC_MODE: Record<License["mode"], string> = {
  Licensed: "Licensed", Trial: "Trial", TrialEnded: "Trial ended", Expired: "License expired",
  WrongMachine: "License is for another computer", ClockRollback: "System clock was set back",
};

function LicenseSection() {
  const lic = S.use((s) => s.license);
  useEffect(() => {
    invoke<License>("license_get").then((license) => set({ license }), toastErr);
  }, []);
  const load = async () => {
    const p = await pickFiles({ filters: [{ name: "LanLab license", extensions: ["lic"] }], title: "Load license file" });
    if (!p[0]) return;
    try {
      set({ license: await invoke<License>("license_load", { path: p[0] }), limitHit: 0 });
      toast("License loaded");
    } catch (e) {
      toastErr(e);
    }
  };
  if (!lic) return null;
  const rows: [string, string][] = [
    ["Mode", LIC_MODE[lic.mode] ?? lic.mode],
    ["Customer", lic.customer ?? "—"],
    ["Student limit", lic.maxStudents === UNLIMITED ? "unlimited" : String(lic.maxStudents)],
    ["Expires", lic.mode === "Trial" ? `trial, ${lic.daysLeft ?? 0} days left` : lic.expires ? `${lic.expires}${lic.daysLeft != null ? ` (${lic.daysLeft} days left)` : ""}` : lic.mode === "Licensed" ? "never" : "—"],
  ];
  return (
    <fieldset><legend>License</legend>
      <table className="grid"><tbody>
        {rows.map(([k, v]) => <tr key={k}><th style={{ width: 120 }}>{k}</th><td>{v}</td></tr>)}
        <tr><th>Machine code</th><td className="row"><span className="kbd">{lic.machine}</span>
          <button className="btn sm ghost" title="Copy machine code" onClick={() => navigator.clipboard.writeText(lic.machine).then(() => toast("Machine code copied"), toastErr)}><Copy size={12} />Copy</button></td></tr>
      </tbody></table>
      <div className="row"><button className="btn" onClick={load}><FileKey size={14} />Load license file…</button>
        <span className="muted small grow">Send the machine code to your vendor to get a license file for this computer.</span></div>
    </fieldset>
  );
}

async function exportDiagnostics() {
  const p = await pickSave(`lanlab-teacher-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`, [{ name: "Zip archive", extensions: ["zip"] }]);
  if (!p) return;
  toast("Collecting diagnostics…");
  await invoke("diag_export", { path: p, os: online().map((s) => s.info.os || "unknown") }).then(() => toast("Saved " + p)).catch(toastErr);
}

// ---------- network test ----------

const NT_COUNT = 200, NT_MS = 10;
const NT_LABEL = { ok: "OK", weak: "weak", fail: "fails — check IGMP / cable" };
const NT_RANK = { ok: 0, weak: 1, fail: 2 };

function NetTestDialog() {
  const [res, setRes] = useState<Record<string, { audio: number; video: number } | null>>({});
  const [busy, setBusy] = useState(false);
  const run = useRef("");
  useEffect(() => onStudentMsg("nettest_r", (id, m) => {
    if (m.id === run.current) setRes((r) => ({ ...r, [id]: { audio: +m.audio || 0, video: +m.video || 0 } }));
  }), []);
  useEffect(() => () => { run.current = ""; }, []);
  const start = async () => {
    const ids = targets();
    if (!ids.length) return toast("No online students", true);
    try {
      const id = await invoke<string>("nettest", { ids, count: NT_COUNT, ms: NT_MS });
      run.current = id;
      setRes(Object.fromEntries(ids.map((x) => [x, null])));
      setBusy(true);
      // students answer 5 s after the last packet
      setTimeout(() => run.current === id && setBusy(false), 500 + NT_COUNT * NT_MS + 7000);
    } catch (e) {
      toastErr(e);
    }
  };
  const pct = (n: number) => `${Math.round((n / NT_COUNT) * 100)} %`;
  return (
    <Dialog title="Network test" onClose={closeDialog} width={620}>
      <div className="muted small">Sends {NT_COUNT} test packets to the class audio and video channels and checks that every selected student (or all) receives them.</div>
      <div className="row"><button className="btn" disabled={busy} onClick={start}><Zap size={14} />{busy ? "Testing…" : "Start test"}</button></div>
      {Object.keys(res).length > 0 && (
        <table className="grid">
          <thead><tr><th>Student</th><th>Audio</th><th>Video</th><th>Result</th></tr></thead>
          <tbody>{Object.entries(res).map(([id, r]) => {
            const v = r && [verdict(r.audio, NT_COUNT), verdict(r.video, NT_COUNT)].sort((a, b) => NT_RANK[b] - NT_RANK[a])[0];
            return (
              <tr key={id}><td>{who(id)}</td><td>{r ? pct(r.audio) : "—"}</td><td>{r ? pct(r.video) : "—"}</td>
                <td style={{ color: v === "ok" ? "#15803d" : v === "weak" ? "#ca8a04" : v ? "#b91c1c" : undefined }}>{v ? NT_LABEL[v] : busy ? "waiting…" : "no answer"}</td></tr>
            );
          })}</tbody>
        </table>
      )}
    </Dialog>
  );
}

// ---------- update students ----------

type Pkg = { path: string; name: string; sig: string };
export type LocalUpdates = { version: string; windows?: Pkg; linux?: Pkg } | null;
const osOf = (os: string) => (/windows/i.test(os) ? "windows" : "linux");

function UpdateStudentsDialog() {
  S.use((s) => s.students);
  const [pk, setPk] = useState<LocalUpdates | undefined>(undefined);
  const [res, setRes] = useState<Record<string, string>>({});
  useEffect(() => {
    invoke<LocalUpdates>("update_local").then(setPk, (e) => (setPk(null), toastErr(e)));
  }, []);
  useEffect(() => onStudentMsg("update_r", (id, m) => setRes((r) => ({ ...r, [id]: m.ok ? (m.dryRun ? "verified (dry run)" : "installing…") : `failed: ${m.error ?? "unknown error"}` }))), []);
  const list = online();
  const pkgFor = (os: string) => pk?.[osOf(os)];
  const due = list.filter((s) => pk && pkgFor(s.info.os) && newer(pk.version, s.info.ver));
  const go = async () => {
    for (const s of due) {
      const p = pkgFor(s.info.os)!;
      try {
        const url = await invoke<string>("share", { path: p.path });
        await send([s.id], { t: "update", version: pk!.version, url, sig: p.sig, name: p.name });
        setRes((r) => ({ ...r, [s.id]: "sent, waiting…" }));
      } catch (e) {
        setRes((r) => ({ ...r, [s.id]: `failed: ${e}` }));
      }
    }
  };
  return (
    <Dialog title="Update students" onClose={closeDialog} width={640}
      footer={<><span className="muted small grow">{pk ? `Package version ${pk.version}` : pk === null ? "No downloaded student updates — Settings → Updates → Download student updates." : "Looking for packages…"}</span>
        <button className="btn ghost" onClick={closeDialog}>Close</button><button className="btn" disabled={!due.length} onClick={go}>Update {due.length} students</button></>}>
      <div className="muted small">Online students with an older version get the signed package for their system; they check the vendor signature, install it silently and restart.</div>
      <table className="grid">
        <thead><tr><th>Student</th><th>System</th><th>Version</th><th>Result</th></tr></thead>
        <tbody>{list.map((s) => (
          <tr key={s.id}><td>{who(s.id)}</td><td>{s.info.os}</td><td>{s.info.ver}</td>
            <td>{res[s.id] ?? (!pk ? "—" : !pkgFor(s.info.os) ? `no ${osOf(s.info.os)} package` : due.includes(s) ? "will update" : "up to date")}</td></tr>
        ))}</tbody>
      </table>
      {!list.length && <div className="muted">No online students.</div>}
    </Dialog>
  );
}

function StudentDemoDialog({ id }: { id: string }) {
  const [on, setOn] = useState(false);
  const [voice, setVoiceOn] = useState(true);
  const start = () => {
    const others = onlineIds().filter((x) => x !== id);
    send([id], { t: "cast", on: true, group: G.CLASS, fps: 6 });
    send(others, { t: "video", groups: [G.CLASS] });
    send(others, { t: "view", v: "screen", g: G.CLASS, full: true, title: `${who(id)}'s screen` });
    if (voice) setVoice({ kind: "demo", ids: [id] });
    setOn(true);
  };
  const stop = () => {
    send([id], { t: "cast", on: false });
    send("all", { t: "video", groups: [] });
    send(onlineIds().filter((x) => x !== id), { t: "view", v: "none" });
    if (st().voice.kind === "demo") setVoice({ kind: "none" });
    setOn(false);
  };
  return (
    <Dialog title={`Student demo — ${who(id)}`} onClose={() => { if (on) stop(); closeDialog(); }} width={440}
      footer={on ? <button className="btn danger" onClick={stop}>Stop demo</button> : <button className="btn" onClick={start}><Play size={14} />Show to class</button>}>
      <div>Shows {who(id)}'s screen on every other student's computer.</div>
      <label className="check"><input type="checkbox" checked={voice} disabled={on} onChange={(e) => setVoiceOn(e.target.checked)} />The class also hears this student</label>
    </Dialog>
  );
}

function StudentInfoDialog({ id }: { id: string }) {
  const s = S.use((x) => x.students[id]);
  if (!s) return null;
  const rows: [string, string][] = [["Name", displayName(s)], ["Login name", s.login ?? ""], ["Student ID", s.sid ?? ""], ["Computer", s.info.host], ["User", s.info.user], ["IP address", s.info.ip], ["MAC", s.info.macs.join(", ")], ["System", s.info.os], ["Version", s.info.ver], ["Status", s.online ? "Online" : "Offline"]];
  return (
    <Dialog title="Student details" onClose={closeDialog} width={440}>
      <table className="grid"><tbody>{rows.map(([k, v]) => <tr key={k}><th style={{ width: 120 }}>{k}</th><td>{v}</td></tr>)}</tbody></table>
    </Dialog>
  );
}

function TransferDialog() {
  const [paths, setPaths] = useState<string[]>([]);
  const [dest, setDest] = useState("");
  const [open, setOpen] = useState(false);
  const [tid, setTid] = useState("");
  const x = xfers.use((s) => s.list[tid]);
  const go = async () => {
    const ids = targets();
    if (!paths.length || !ids.length) return toast("Choose files and make sure students are online", true);
    invoke<string>("send_files", { ids, paths, dest, open }).then(setTid, toastErr);
  };
  return (
    <Dialog title="Transfer files" onClose={closeDialog} width={560}
      footer={<><button className="btn ghost" onClick={closeDialog}>Close</button><button className="btn" onClick={go} disabled={!!x && !x.finished}><Send size={14} />Send to {st().sel.length ? "selected" : "all"} ({targets().length})</button></>}>
      <div className="row">
        <button className="btn ghost" onClick={async () => setPaths([...paths, ...(await pickFiles({ multiple: true }))])}>Add files</button>
        <button className="btn ghost" onClick={async () => { const d = await pickDir(); if (d) setPaths([...paths, d]); }}>Add folder</button>
        <button className="btn ghost" onClick={() => setPaths([])}>Clear</button>
      </div>
      <div className="list" style={{ minHeight: 100, maxHeight: 180 }}>{paths.map((p) => <div key={p} className="item ellipsis">{p}</div>)}</div>
      <label className="field">Folder on the students' computers (empty = Downloads\LanLab)<input className="input" value={dest} onChange={(e) => setDest(e.target.value)} placeholder="e.g. C:\Class\Week 3" /></label>
      <label className="check"><input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />Open the files when they arrive</label>
      {x && <div className="col"><div className="progress"><div style={{ width: `${(x.done / Math.max(1, x.total)) * 100}%` }} /></div><span className="small muted">{x.finished ? "Done" : "Sending"} — {fmtBytes(x.done)} of {fmtBytes(x.total)}</span></div>}
    </Dialog>
  );
}

function CommandDialog() {
  const cmds = S.use((s) => s.cfg!.commands);
  const [c, setC] = useState({ name: "", path: "", args: "" });
  const run = (x: typeof c) => {
    send(targets(), { t: "run", path: x.path, args: x.args });
    toast(`Running “${x.name || x.path}” on ${targets().length} computers`);
  };
  return (
    <Dialog title="Remote command" onClose={closeDialog} width={580}>
      <div className="muted small">Starts a program on the {st().sel.length ? "selected" : "online"} students' computers. The path must exist on their computers.</div>
      <div className="list" style={{ maxHeight: 200 }}>
        {cmds.map((x, i) => <div key={i} className="item"><b>{x.name}</b><span className="ellipsis grow muted">{x.path} {x.args}</span>
          <button className="btn sm" onClick={() => run(x)}><Zap size={12} />Run</button><button className="btn sm ghost" onClick={() => setC(x)}>Edit</button>
          <button className="btn sm ghost" onClick={() => saveCfg({ commands: cmds.filter((_, j) => j !== i) })}><Trash size={12} /></button></div>)}
        {!cmds.length && <div className="item muted">No saved commands</div>}
      </div>
      <fieldset><legend>Command</legend>
        <label className="field">Name<input className="input" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} placeholder="e.g. Notepad" /></label>
        <label className="field">Program path<input className="input" value={c.path} onChange={(e) => setC({ ...c, path: e.target.value })} placeholder="notepad.exe or C:\Program Files\…" /></label>
        <label className="field">Arguments<input className="input" value={c.args} onChange={(e) => setC({ ...c, args: e.target.value })} /></label>
        <div className="row"><button className="btn" disabled={!c.path} onClick={() => run(c)}><Zap size={14} />Run now</button>
          <button className="btn ghost" disabled={!c.path} onClick={() => saveCfg({ commands: [...cmds.filter((x) => x.name !== c.name), { ...c, name: c.name || baseName(c.path) }] })}>Save scheme</button></div>
      </fieldset>
    </Dialog>
  );
}

function RollCallDialog() {
  const [res, setRes] = useState<Record<string, { name: string; sid: string; at: number }>>({});
  const [secs, setSecs] = useState(60);
  const [live, setLive] = useState(false);
  useEffect(() => onStudentMsg("rollcall", (id, m) => setRes((r) => ({ ...r, [id]: { name: String(m.name ?? ""), sid: String(m.sid ?? ""), at: Date.now() } }))), []);
  const ids = onlineIds();
  const exportCsv = async () => {
    const p = await pickSave(`rollcall-${new Date().toISOString().slice(0, 10)}.csv`, [{ name: "CSV", extensions: ["csv"] }]);
    if (!p) return;
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = [["Computer", "IP", "Name", "Student ID", "Status", "Time"], ...Object.values(st().students).map((s) => {
      const r = res[s.id];
      return [s.info.host, s.info.ip, r?.name ?? "", r?.sid ?? "", r ? "Present" : "Absent", r ? new Date(r.at).toLocaleTimeString() : ""];
    })];
    invoke("write_text", { path: p, text: "\ufeff" + rows.map((r) => r.map(q).join(",")).join("\r\n") }).then(() => toast("Exported"), toastErr);
  };
  return (
    <Dialog title="Roll call" onClose={closeDialog} width={620} height="75vh"
      footer={<><button className="btn ghost" onClick={exportCsv}><Download size={14} />Export</button><span className="spacer" />
        {live ? <button className="btn danger" onClick={() => { send(ids, { t: "rollcall_end" }); setLive(false); }}>End roll call</button>
          : <button className="btn" onClick={() => { setRes({}); send(ids, { t: "rollcall", secs }); setLive(true); }}><UserCheck size={14} />Start roll call</button>}</>}>
      <label className="row">Students sign in within <input className="input" style={{ width: 80 }} type="number" min={10} value={secs} onChange={(e) => setSecs(+e.target.value)} /> seconds</label>
      <div className="row"><span className="chip">Present {Object.keys(res).length}</span><span className="chip">Online {ids.length}</span></div>
      <table className="grid"><thead><tr><th>Computer</th><th>Name</th><th>Student ID</th><th>Time</th></tr></thead>
        <tbody>{ids.map((id) => <tr key={id}><td>{st().students[id].info.host}</td><td>{res[id]?.name ?? <span className="muted">—</span>}</td><td>{res[id]?.sid}</td><td>{res[id] && new Date(res[id].at).toLocaleTimeString()}</td></tr>)}</tbody></table>
      <div className="muted small">Names students give are shown on their icons.</div>
    </Dialog>
  );
}

function PowerDialog() {
  const [delay, setDelay] = useState(0);
  const [force, setForce] = useState(false);
  const act = (action: string) => {
    send(targets(), { t: "power", action, delay, force });
    toast(`${action} sent to ${targets().length} computers`);
    closeDialog();
  };
  const wake = () => {
    const macs = (st().sel.length ? st().sel : st().order).flatMap((id) => (st().students[id].online ? [] : st().students[id].info.macs));
    if (!macs.length) return toast("No offline students with a known network address", true);
    invoke("wol", { macs }).then(() => toast(`Wake-up sent to ${macs.length} network cards`), toastErr);
  };
  return (
    <Dialog title="Start & Shutdown" onClose={closeDialog} width={460}>
      <div className="row wrap">
        <button className="btn ok" onClick={wake}><Power size={14} />Power on (Wake-on-LAN)</button>
        <button className="btn danger" onClick={() => act("shutdown")}><Power size={14} />Shut down</button>
        <button className="btn ghost" onClick={() => act("reboot")}><RotateCcw size={14} />Restart</button>
        <button className="btn ghost" onClick={() => act("logoff")}><Moon size={14} />Log off</button>
      </div>
      <label className="row">Countdown <input type="range" min={0} max={100} value={delay} onChange={(e) => setDelay(+e.target.value)} /> {delay} s</label>
      <label className="check"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />Force (close programs without asking)</label>
      <div className="muted small">Applies to {st().sel.length ? "the selected" : "all online"} students. Power on needs Wake-on-LAN enabled in the computers' BIOS.</div>
    </Dialog>
  );
}

function PlayerDialog({ path }: { path: string }) {
  const url = useMemo(() => convertFileSrc(path), [path]);
  return (
    <Dialog title={`Recording — ${baseName(path)}`} onClose={closeDialog} width={720}
      footer={<><button className="btn ghost" onClick={() => invoke("open_path", { path: path.replace(/[\\/][^\\/]*$/, "") })}><FolderOpen size={14} />Show in folder</button><span className="spacer" /><button className="btn" onClick={closeDialog}>Close</button></>}>
      <RecordingPlayer url={url} />
    </Dialog>
  );
}

