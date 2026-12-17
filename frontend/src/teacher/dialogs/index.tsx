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
import { Vendor } from "../../shared/vendor";
import { t } from "../../shared/i18n";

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
    const msg = text.trim();
    if (!msg) return;
    const to = peer === "many" ? ids! : [peer];
    send(to, { t: "chat", from: st().cfg!.teacher || t("dl.teacher"), text: msg });
    chats.set((c) => ({ log: { ...c.log, ...Object.fromEntries(to.map((id) => [id, [...(c.log[id] ?? []), { me: true, text: msg, ts: Date.now() }].slice(-CHAT_MAX)])) } }));
    setText("");
  };
  return (
    <Dialog title={t("tool.comm")} onClose={closeDialog} width={680} height={480}>
      <div className="row" style={{ alignItems: "stretch", flex: 1, minHeight: 0 }}>
        <div className="list" style={{ width: 200 }}>
          {ids && ids.length > 1 && <div className={"item" + (peer === "many" ? " sel" : "")} onClick={() => setPeer("many")}>{t("dl.nSelected", { count: ids.length })}</div>}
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
            <input className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("dl.typeMsg")} autoFocus disabled={!peer} />
            <button className="btn"><Send size={14} />{t("dl.send")}</button>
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
    <Dialog title={t("tool.notice")} onClose={closeDialog} width={480}
      footer={<><button className="btn ghost" onClick={closeDialog}>{t("common.cancel")}</button><button className="btn" onClick={() => {
        if (!text.trim()) return;
        send(targets(), { t: "notice", text, secs });
        toast(t("dl.noticeSent", { count: targets().length }));
        closeDialog();
      }}><Send size={14} />{st().sel.length ? t("dl.sendSel") : t("dl.sendAll")}</button></>}>
      <textarea className="input" rows={7} value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder={t("dl.noticePh")} />
      <label className="row">{t("dl.closeAfter")} <input className="input" style={{ width: 80 }} type="number" min={0} value={secs} onChange={(e) => setSecs(Math.max(0, +e.target.value))} /> {t("dl.closeAfterSecs")}</label>
    </Dialog>
  );
}

function SubmittedDialog() {
  const list = files.use((f) => f.list);
  return (
    <Dialog title={t("dl.submittedTitle")} onClose={closeDialog} width={640}
      footer={<><button className="btn ghost" onClick={() => invoke<string>("default_dir", { kind: "Submitted" }).then((p) => invoke("open_path", { path: p }))}><FolderOpen size={14} />{t("dl.openFolder")}</button><span className="spacer" /><button className="btn" onClick={closeDialog}>{t("common.close")}</button></>}>
      {!list.length && <div className="muted">{t("dl.nothingSubmitted")}</div>}
      <table className="grid"><tbody>{list.map((f, i) => (
        <tr key={i}><td>{f.who}</td><td className="ellipsis" style={{ maxWidth: 300 }}>{baseName(f.path)}</td><td className="muted">{new Date(f.ts).toLocaleTimeString()}</td>
          <td><button className="btn sm ghost" onClick={() => invoke("reveal_path", { path: f.path }).catch(toastErr)}>{t("dl.showInFolder")}</button></td></tr>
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
    toast(t("dl.openedOn", { count: targets().length }));
  };
  return (
    <Dialog title={t("tool.web")} onClose={closeDialog} width={520}>
      <div className="muted small">{st().sel.length ? t("dl.webHintSel") : t("dl.webHintAll")}</div>
      <form className="row" onSubmit={(e) => (e.preventDefault(), open(url))}>
        <input className="input grow" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
        <button className="btn">{t("dl.open")}</button>
        <button type="button" className="btn ghost" onClick={() => !urls.includes(url) && saveCfg({ urls: [...urls, url] })}>{t("dl.save")}</button>
      </form>
      <div className="list" style={{ maxHeight: 240 }}>
        {urls.map((u) => <div key={u} className="item"><span className="ellipsis grow" onDoubleClick={() => open(u)}>{u}</span>
          <button className="btn sm ghost" onClick={() => open(u)}>{t("dl.open")}</button><button className="btn sm ghost" onClick={() => saveCfg({ urls: urls.filter((x) => x !== u) })}><Trash size={12} /></button></div>)}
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
    toast(t("dl.settingsSent", { count: targets().length }));
  };
  const C = (k: keyof typeof f, l: string) => <label className="check"><input type="checkbox" checked={!!f[k]} onChange={(e) => up(k, e.target.checked)} /><b>{l}</b></label>;
  return (
    <Dialog title={t("tool.remoteSetting")} onClose={closeDialog} width={500}
      footer={<><button className="btn ghost" onClick={closeDialog}>{t("common.close")}</button><button className="btn" onClick={apply}>{st().sel.length ? t("dl.applySel") : t("dl.applyAll")}</button></>}>
      <fieldset>{C("setVol", t("rp.spkVol"))}<input type="range" min={0} max={100} value={f.volume} disabled={!f.setVol} onChange={(e) => up("volume", +e.target.value)} /> {f.volume}%</fieldset>
      <fieldset>{C("setMic", t("dl.micVolLL"))}<input type="range" min={0} max={2} step={0.05} value={f.mic} disabled={!f.setMic} onChange={(e) => up("mic", +e.target.value)} /></fieldset>
      <fieldset>{C("setPower", t("dl.power"))}
        <label className="row">{t("dl.displayOff")} <input className="input" style={{ width: 70 }} type="number" min={0} value={f.monitorOff} disabled={!f.setPower} onChange={(e) => up("monitorOff", +e.target.value)} /> {t("dl.min")}</label>
        <label className="row">{t("dl.sleepAfter")} <input className="input" style={{ width: 70 }} type="number" min={0} value={f.standby} disabled={!f.setPower} onChange={(e) => up("standby", +e.target.value)} /> {t("dl.minNever")}</label></fieldset>
      <fieldset>{C("setRes", t("dl.resolution"))}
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
    <Dialog title={t("app.addComputers")} onClose={closeDialog} width={480} footer={<button className="btn" onClick={closeDialog}>{t("common.close")}</button>}>
      <div>{t("dl.pairChoose")} <b>{p?.room ?? "…"}</b> {t("dl.pairType")}</div>
      <div style={{ textAlign: "center", fontSize: 56, fontWeight: 700, letterSpacing: 10, color: "var(--blue-700)", fontVariantNumeric: "tabular-nums", padding: "8px 0" }} aria-label="PIN">
        {p ? `${p.pin.slice(0, 3)} ${p.pin.slice(3)}` : "··· ···"}
      </div>
      <div className="muted small">{t("dl.pinChanges")}</div>
      <b>{t("dl.addedSession", { n: paired.length })}</b>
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
    <Dialog title={t("dl.aboutTitle")} onClose={closeDialog} width={480}>
      <b>LanLab Teacher</b>
      <div className="muted">{t("dl.aboutDesc")}</div>
      <div className="small">{t("dl.yourAddr", { ip: st().session?.ip ?? "", ch: st().cfg!.channel })}</div>
      <Vendor />
      <LicenseSection />
      <div className="row"><button className="btn ghost" onClick={exportDiagnostics}><Download size={14} />{t("dl.exportDiag")}</button></div>
      <div className="muted small">{t("dl.diagHint")}</div>
    </Dialog>
  );
}

const LIC_MODE = (): Record<License["mode"], string> => ({
  Licensed: t("lic.licensed"), Trial: t("lic.trial"), TrialEnded: t("lic.trialEnded"), Expired: t("lic.expired"),
  WrongMachine: t("lic.wrongMachine"), ClockRollback: t("lic.clock"),
});

function LicenseSection() {
  const lic = S.use((s) => s.license);
  useEffect(() => {
    invoke<License>("license_get").then((license) => set({ license }), toastErr);
  }, []);
  const load = async () => {
    const p = await pickFiles({ filters: [{ name: t("lic.filter"), extensions: ["lic"] }], title: t("lic.loadTitle") });
    if (!p[0]) return;
    try {
      set({ license: await invoke<License>("license_load", { path: p[0] }), limitHit: 0 });
      toast(t("lic.loaded"));
    } catch (e) {
      toastErr(e);
    }
  };
  if (!lic) return null;
  const rows: [string, string][] = [
    [t("lic.mode"), LIC_MODE()[lic.mode] ?? lic.mode],
    [t("lic.customer"), lic.customer ?? "—"],
    [t("lic.limit"), lic.maxStudents === UNLIMITED ? t("app.unlimited") : String(lic.maxStudents)],
    [t("lic.expires"), lic.mode === "Trial" ? t("lic.trialLeft", { n: lic.daysLeft ?? 0 }) : lic.expires ? `${lic.expires}${lic.daysLeft != null ? ` (${t("lic.daysLeft", { n: lic.daysLeft })})` : ""}` : lic.mode === "Licensed" ? t("lic.never") : "—"],
  ];
  return (
    <fieldset><legend>{t("lic.license")}</legend>
      <table className="grid"><tbody>
        {rows.map(([k, v]) => <tr key={k}><th style={{ width: 120 }}>{k}</th><td>{v}</td></tr>)}
        <tr><th>{t("lic.machine")}</th><td><div className="row"><span className="kbd">{lic.machine}</span>
          <button className="btn sm ghost" title={t("lic.copyCode")} onClick={() => navigator.clipboard.writeText(lic.machine).then(() => toast(t("lic.copied")), toastErr)}><Copy size={12} />{t("lic.copy")}</button></div></td></tr>
      </tbody></table>
      <div className="row"><button className="btn" onClick={load}><FileKey size={14} />{t("lic.loadBtn")}</button>
        <span className="muted small grow">{t("lic.hint")}</span></div>
    </fieldset>
  );
}

async function exportDiagnostics() {
  const p = await pickSave(`lanlab-teacher-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`, [{ name: t("dl.zip"), extensions: ["zip"] }]);
  if (!p) return;
  toast(t("dl.collecting"));
  await invoke("diag_export", { path: p, os: online().map((s) => s.info.os || "unknown") }).then(() => toast(t("dl.saved", { path: p }))).catch(toastErr);
}

// ---------- network test ----------

const NT_COUNT = 200, NT_MS = 10;
const NT_LABEL = () => ({ ok: t("nt.ok"), weak: t("nt.weak"), fail: t("nt.fail") });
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
    if (!ids.length) return toast(t("nt.noOnline"), true);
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
    <Dialog title={t("tool.nettest")} onClose={closeDialog} width={620}>
      <div className="muted small">{t("nt.hint", { n: NT_COUNT })}</div>
      <div className="row"><button className="btn" disabled={busy} onClick={start}><Zap size={14} />{busy ? t("nt.testing") : t("nt.start")}</button></div>
      {Object.keys(res).length > 0 && (
        <table className="grid">
          <thead><tr><th>{t("dl.student")}</th><th>{t("nt.audio")}</th><th>{t("tool.video")}</th><th>{t("dl.result")}</th></tr></thead>
          <tbody>{Object.entries(res).map(([id, r]) => {
            const v = r && [verdict(r.audio, NT_COUNT), verdict(r.video, NT_COUNT)].sort((a, b) => NT_RANK[b] - NT_RANK[a])[0];
            return (
              <tr key={id}><td>{who(id)}</td><td>{r ? pct(r.audio) : "—"}</td><td>{r ? pct(r.video) : "—"}</td>
                <td style={{ color: v === "ok" ? "#15803d" : v === "weak" ? "#ca8a04" : v ? "#b91c1c" : undefined }}>{v ? NT_LABEL()[v] : busy ? t("nt.waiting") : t("nt.noAnswer")}</td></tr>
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
  useEffect(() => onStudentMsg("update_r", (id, m) => setRes((r) => ({ ...r, [id]: m.ok ? (m.dryRun ? t("up.dryRun") : t("up.installing")) : t("up.failed", { error: m.error ?? t("up.unknownErr") }) }))), []);
  const list = online();
  const pkgFor = (os: string) => pk?.[osOf(os)];
  const due = list.filter((s) => pk && pkgFor(s.info.os) && newer(pk.version, s.info.ver));
  const go = async () => {
    for (const s of due) {
      const p = pkgFor(s.info.os)!;
      try {
        const url = await invoke<string>("share", { path: p.path });
        await send([s.id], { t: "update", version: pk!.version, url, sig: p.sig, name: p.name });
        setRes((r) => ({ ...r, [s.id]: t("up.sent") }));
      } catch (e) {
        setRes((r) => ({ ...r, [s.id]: t("up.failed", { error: String(e) }) }));
      }
    }
  };
  return (
    <Dialog title={t("tool.updateStudents")} onClose={closeDialog} width={640}
      footer={<><span className="muted small grow">{pk ? t("up.pkgVer", { v: pk.version }) : pk === null ? t("up.none") : t("up.looking")}</span>
        <button className="btn ghost" onClick={closeDialog}>{t("common.close")}</button><button className="btn" disabled={!due.length} onClick={go}>{t("up.updateN", { count: due.length })}</button></>}>
      <div className="muted small">{t("up.hint")}</div>
      <table className="grid">
        <thead><tr><th>{t("dl.student")}</th><th>{t("dl.system")}</th><th>{t("dl.version")}</th><th>{t("dl.result")}</th></tr></thead>
        <tbody>{list.map((s) => (
          <tr key={s.id}><td>{who(s.id)}</td><td>{s.info.os}</td><td>{s.info.ver}</td>
            <td>{res[s.id] ?? (!pk ? "—" : !pkgFor(s.info.os) ? t("up.noPkg", { os: osOf(s.info.os) }) : due.includes(s) ? t("up.will") : t("up.upToDate"))}</td></tr>
        ))}</tbody>
      </table>
      {!list.length && <div className="muted">{t("dl.noOnline")}</div>}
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
    send(others, { t: "view", v: "screen", g: G.CLASS, full: true, title: t("dl.whoScreen", { who: who(id) }) });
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
    <Dialog title={t("dl.demoTitle", { who: who(id) })} onClose={() => { if (on) stop(); closeDialog(); }} width={440}
      footer={on ? <button className="btn danger" onClick={stop}>{t("dl.stopDemo")}</button> : <button className="btn" onClick={start}><Play size={14} />{t("dl.showClass")}</button>}>
      <div>{t("dl.demoHint", { who: who(id) })}</div>
      <label className="check"><input type="checkbox" checked={voice} disabled={on} onChange={(e) => setVoiceOn(e.target.checked)} />{t("dl.demoVoice")}</label>
    </Dialog>
  );
}

function StudentInfoDialog({ id }: { id: string }) {
  const s = S.use((x) => x.students[id]);
  if (!s) return null;
  const rows: [string, string][] = [[t("st.name"), displayName(s)], [t("dl.loginName"), s.login ?? ""], [t("dl.sid"), s.sid ?? ""], [t("st.computer"), s.info.host], [t("st.user"), s.info.user], [t("dl.ip"), s.info.ip], ["MAC", s.info.macs.join(", ")], [t("dl.system"), s.info.os], [t("dl.version"), s.info.ver], [t("st.status"), s.online ? t("app.online") : t("st.offline")]];
  return (
    <Dialog title={t("st.ctxDetails")} onClose={closeDialog} width={440}>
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
    if (!paths.length || !ids.length) return toast(t("tr.choose"), true);
    invoke<string>("send_files", { ids, paths, dest, open }).then(setTid, toastErr);
  };
  return (
    <Dialog title={t("st.ctxTransfer")} onClose={closeDialog} width={560}
      footer={<><button className="btn ghost" onClick={closeDialog}>{t("common.close")}</button><button className="btn" onClick={go} disabled={!!x && !x.finished}><Send size={14} />{st().sel.length ? t("dl.sendSel") : t("dl.sendAll")} ({targets().length})</button></>}>
      <div className="row">
        <button className="btn ghost" onClick={async () => setPaths([...paths, ...(await pickFiles({ multiple: true }))])}>{t("tr.addFiles")}</button>
        <button className="btn ghost" onClick={async () => { const d = await pickDir(); if (d) setPaths([...paths, d]); }}>{t("tr.addFolder")}</button>
        <button className="btn ghost" onClick={() => setPaths([])}>{t("dl.clear")}</button>
      </div>
      <div className="list" style={{ minHeight: 100, maxHeight: 180 }}>{paths.map((p) => <div key={p} className="item ellipsis">{p}</div>)}</div>
      <label className="field">{t("tr.dest")}<input className="input" value={dest} onChange={(e) => setDest(e.target.value)} placeholder={t("tr.destPh")} /></label>
      <label className="check"><input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />{t("tr.openOnArrive")}</label>
      {x && <div className="col"><div className="progress"><div style={{ width: `${(x.done / Math.max(1, x.total)) * 100}%` }} /></div><span className="small muted">{t(x.finished ? "tr.done" : "tr.sending", { done: fmtBytes(x.done), total: fmtBytes(x.total) })}</span></div>}
    </Dialog>
  );
}

function CommandDialog() {
  const cmds = S.use((s) => s.cfg!.commands);
  const [c, setC] = useState({ name: "", path: "", args: "" });
  const run = (x: typeof c) => {
    send(targets(), { t: "run", path: x.path, args: x.args });
    toast(t("cmd.running", { name: x.name || x.path, count: targets().length }));
  };
  return (
    <Dialog title={t("rp.command")} onClose={closeDialog} width={580}>
      <div className="muted small">{st().sel.length ? t("cmd.hintSel") : t("cmd.hintAll")}</div>
      <div className="list" style={{ maxHeight: 200 }}>
        {cmds.map((x, i) => <div key={i} className="item"><b>{x.name}</b><span className="ellipsis grow muted">{x.path} {x.args}</span>
          <button className="btn sm" onClick={() => run(x)}><Zap size={12} />{t("cmd.run")}</button><button className="btn sm ghost" onClick={() => setC(x)}>{t("cmd.edit")}</button>
          <button className="btn sm ghost" onClick={() => saveCfg({ commands: cmds.filter((_, j) => j !== i) })}><Trash size={12} /></button></div>)}
        {!cmds.length && <div className="item muted">{t("cmd.none")}</div>}
      </div>
      <fieldset><legend>{t("cmd.command")}</legend>
        <label className="field">{t("st.name")}<input className="input" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} placeholder={t("cmd.namePh")} /></label>
        <label className="field">{t("cmd.path")}<input className="input" value={c.path} onChange={(e) => setC({ ...c, path: e.target.value })} placeholder={t("cmd.pathPh")} /></label>
        <label className="field">{t("cmd.args")}<input className="input" value={c.args} onChange={(e) => setC({ ...c, args: e.target.value })} /></label>
        <div className="row"><button className="btn" disabled={!c.path} onClick={() => run(c)}><Zap size={14} />{t("cmd.runNow")}</button>
          <button className="btn ghost" disabled={!c.path} onClick={() => saveCfg({ commands: [...cmds.filter((x) => x.name !== c.name), { ...c, name: c.name || baseName(c.path) }] })}>{t("cmd.saveScheme")}</button></div>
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
    const rows = [[t("st.computer"), "IP", t("st.name"), t("dl.sid"), t("st.status"), t("rc.time")], ...Object.values(st().students).map((s) => {
      const r = res[s.id];
      return [s.info.host, s.info.ip, r?.name ?? "", r?.sid ?? "", r ? t("rc.present") : t("rc.absent"), r ? new Date(r.at).toLocaleTimeString() : ""];
    })];
    invoke("write_text", { path: p, text: "\ufeff" + rows.map((r) => r.map(q).join(",")).join("\r\n") }).then(() => toast(t("rc.exported")), toastErr);
  };
  return (
    <Dialog title={t("rc.title")} onClose={closeDialog} width={620} height="75vh"
      footer={<><button className="btn ghost" onClick={exportCsv}><Download size={14} />{t("rc.export")}</button><span className="spacer" />
        {live ? <button className="btn danger" onClick={() => { send(ids, { t: "rollcall_end" }); setLive(false); }}>{t("rc.end")}</button>
          : <button className="btn" onClick={() => { setRes({}); send(ids, { t: "rollcall", secs }); setLive(true); }}><UserCheck size={14} />{t("rc.start")}</button>}</>}>
      <label className="row">{t("rc.within")} <input className="input" style={{ width: 80 }} type="number" min={10} value={secs} onChange={(e) => setSecs(+e.target.value)} /> {t("rc.seconds")}</label>
      <div className="row"><span className="chip">{t("rc.present")} {Object.keys(res).length}</span><span className="chip">{t("app.online")} {ids.length}</span></div>
      <table className="grid"><thead><tr><th>{t("st.computer")}</th><th>{t("st.name")}</th><th>{t("dl.sid")}</th><th>{t("rc.time")}</th></tr></thead>
        <tbody>{ids.map((id) => <tr key={id}><td>{st().students[id].info.host}</td><td>{res[id]?.name ?? <span className="muted">—</span>}</td><td>{res[id]?.sid}</td><td>{res[id] && new Date(res[id].at).toLocaleTimeString()}</td></tr>)}</tbody></table>
      <div className="muted small">{t("rc.namesHint")}</div>
    </Dialog>
  );
}

function PowerDialog() {
  const [delay, setDelay] = useState(0);
  const [force, setForce] = useState(false);
  const act = (action: string) => {
    send(targets(), { t: "power", action, delay, force });
    toast(t("pw.sent", { action: t("pw." + action), count: targets().length }));
    closeDialog();
  };
  const wake = () => {
    const macs = (st().sel.length ? st().sel : st().order).flatMap((id) => (st().students[id].online ? [] : st().students[id].info.macs));
    if (!macs.length) return toast(t("pw.noOffline"), true);
    invoke("wol", { macs }).then(() => toast(t("pw.wakeSent", { count: macs.length })), toastErr);
  };
  return (
    <Dialog title={t("rp.power")} onClose={closeDialog} width={460}>
      <div className="row wrap">
        <button className="btn ok" onClick={wake}><Power size={14} />{t("pw.on")}</button>
        <button className="btn danger" onClick={() => act("shutdown")}><Power size={14} />{t("pw.off")}</button>
        <button className="btn ghost" onClick={() => act("reboot")}><RotateCcw size={14} />{t("pw.restart")}</button>
        <button className="btn ghost" onClick={() => act("logoff")}><Moon size={14} />{t("pw.logoffBtn")}</button>
      </div>
      <label className="row">{t("pw.countdown")} <input type="range" min={0} max={100} value={delay} onChange={(e) => setDelay(+e.target.value)} /> {t("pw.secs", { n: delay })}</label>
      <label className="check"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />{t("pw.force")}</label>
      <div className="muted small">{st().sel.length ? t("pw.hintSel") : t("pw.hintAll")}</div>
    </Dialog>
  );
}

function PlayerDialog({ path }: { path: string }) {
  const url = useMemo(() => convertFileSrc(path), [path]);
  return (
    <Dialog title={t("dl.recTitle", { name: baseName(path) })} onClose={closeDialog} width={720}
      footer={<><button className="btn ghost" onClick={() => invoke("open_path", { path: path.replace(/[\\/][^\\/]*$/, "") })}><FolderOpen size={14} />{t("dl.showInFolder")}</button><span className="spacer" /><button className="btn" onClick={closeDialog}>{t("common.close")}</button></>}>
      <RecordingPlayer url={url} />
    </Dialog>
  );
}

