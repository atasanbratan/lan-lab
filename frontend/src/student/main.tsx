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
import { lang, LANG_NAMES, LANGS, onLangChange, osLang, setLang, useLang } from "../shared/i18n";
import { vendor } from "../shared/vendor";
import { t } from "../shared/i18n";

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
      toast(t("sj.joined", { room: sel.room || sel.teacher }));
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="s-setup" onSubmit={(e) => (e.preventDefault(), join())}>
      <h1><Headphones color="#2563eb" /> {t("sj.title")}</h1>
      <div className="muted">{t("sj.hint")}</div>
      <div className="row"><b className="grow">{t("sj.classrooms")}</b><button type="button" className="btn sm ghost" disabled={!rooms} onClick={refresh}><RefreshCw size={13} />{t("sj.refresh")}</button></div>
      <div className="list" style={{ maxHeight: 220 }}>
        {!rooms && <div className="item muted">{t("sj.looking")}</div>}
        {rooms?.length === 0 && <div className="item muted">{t("sj.none")}</div>}
        {rooms?.map((r) => (
          <div key={r.ip + r.kid} className={"item" + (sel?.ip === r.ip && sel?.kid === r.kid ? " sel" : "")} onClick={() => setSel(r)}>
            <div className="grow">
              <b>{r.room || t("sj.unnamed")}</b>
              <div className="small muted">{[r.teacher, r.course].filter(Boolean).join(" · ")}</div>
            </div>
            {r.pairing && <span className="small" style={{ color: "var(--ok)" }}>{t("sj.adding")}</span>}
          </div>
        ))}
      </div>
      <label className="field">{t("sj.pin")}<input className="input" inputMode="numeric" autoComplete="off" maxLength={6} placeholder={t("sj.digits")} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} /></label>
      {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
      <div className="row">
        {joining && svc.paired && <button type="button" className="btn ghost" onClick={() => set({ joining: null })}>{t("common.cancel")}</button>}
        <span className="spacer" />
        <button className="btn" disabled={!sel || pin.length !== 6 || busy}>{busy ? t("sj.joining") : t("sj.join")}</button>
      </div>
      <div className="muted small">{t("sj.computer", { host: svc.host, v: svc.version })}</div>
    </form>
  );
}

function ServiceDown() {
  return (
    <div className="s-setup">
      <h1><WifiOff color="var(--bad)" /> {t("err.svcDown")}</h1>
      <div className="muted">{t("sd.hint")}</div>
      <div className="muted small">{t("sd.retry")}</div>
    </div>
  );
}

/** Admin settings (opened from the tray with the admin password). */
function Settings() {
  const open = S.use((s) => s.settings);
  const svc = S.use((s) => s.svc);
  const [f, setF] = useState({ name: "", allowCommands: true, pw: "", pw2: "", lang: "" });
  const [err, setErr] = useState("");
  useEffect(() => {
    if (open && svc) setF({ name: svc.name === svc.host ? "" : svc.name, allowCommands: svc.allowCommands, pw: "", pw2: "", lang: svc.lang ?? "" });
    setErr("");
  }, [open]);
  if (!open || !svc) return null;
  const close = () => set({ settings: null });
  const save = async () => {
    if (f.pw !== f.pw2) return setErr(t("ss.mismatch"));
    const patch: Record<string, unknown> = { name: f.name.trim(), allowCommands: f.allowCommands, lang: f.lang };
    if (f.pw) patch.newAdmin = f.pw;
    try {
      await invoke("svc_cfg_set", { admin: open.admin, patch });
      toast(t("ss.saved"));
      close();
    } catch (e) {
      setErr(String(e));
    }
  };
  const leave = async () => {
    if (!(await confirm(t("ss.leave"), t("ss.leaveQ", { room: svc.room || t("ss.itsRoom") })))) return;
    invoke("svc_unpair", { admin: open.admin }).then(close, (e) => setErr(String(e)));
  };
  return (
    <Dialog title={t("rp.settings")} onClose={close} width={400}
      footer={<><button className="btn ghost" onClick={close}>{t("common.cancel")}</button><button className="btn" onClick={save}>{t("dl.save")}</button></>}>
      <label className="field">{t("set.lang")}
        <select className="input" value={f.lang} onChange={(e) => setF({ ...f, lang: e.target.value })}>
          <option value="">{t("ss.osLang")}</option>
          {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
        </select></label>
      <label className="field">{t("ss.name")}<input className="input" value={f.name} placeholder={svc.host} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={f.allowCommands} onChange={(e) => setF({ ...f, allowCommands: e.target.checked })} />{t("ss.allowCmd")}</label>
      <label className="field">{t("ss.newPw")}<input className="input" type="password" value={f.pw} onChange={(e) => setF({ ...f, pw: e.target.value })} /></label>
      <label className="field">{t("ss.repeatPw")}<input className="input" type="password" value={f.pw2} onChange={(e) => setF({ ...f, pw2: e.target.value })} /></label>
      <div className="muted small">{t("ss.keepPw")}</div>
      {svc.paired && <div className="row"><span className="muted small grow">{t("ss.classroom", { room: svc.room || "—" })}</span><button className="btn sm ghost" onClick={leave}>{t("ss.leave")}</button></div>}
      {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
    </Dialog>
  );
}

export async function submitFile() {
  const p = await pickFile(undefined, t("sp.submitTitle"));
  if (!p) return;
  invoke("upload", { path: p, kind: "Submitted", meta: {} }).then(() => toast(t("sp.sent")), (e) => toast(String(e), true));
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
          <div className="small">{teacher ? `${teacher.name} · ${teacher.course}` : svc.room ? t("sp.waitingRoom", { room: svc.room }) : t("sp.waiting")}</div>
        </div>
        {!teacher && <WifiOff size={18} />}
      </header>
      {status.banner && <div className="s-banner">{status.banner}</div>}
      {status.group != null && <div className="s-card"><Users size={16} /><div><b>{t("grp.groupN", { n: status.group })}</b><div className="small muted">{status.members.join(", ") || "—"}</div></div></div>}
      {offline && <div className="s-card warn">{t("sp.signedOut")}</div>}
      <div className="s-actions">
        <button className={hand ? "on" : ""} disabled={!teacher} onClick={raise}><Hand size={24} />{hand ? t("sp.lower") : t("sp.raise")}</button>
        <button disabled={!teacher} onClick={() => set({ chatOpen: true })}><MessageSquare size={24} />{t("tray.message")}</button>
        <button disabled={!teacher} onClick={submitFile}><FileUp size={24} />{t("tray.submit")}</button>
        <button onClick={() => set({ view: { t: "view", v: "study", items: [], own: true } })}><BookOpen size={24} />{t("sp.study")}</button>
      </div>
      <div className="s-mic"><Mic size={14} /><div className="grow"><Vu level={level} /></div></div>
    </div>
  );
}

function App() {
  useLang();
  const svc = S.use((s) => s.svc);
  // saved choice of this PC (service config, set in Settings), else the OS language; the tray follows
  useEffect(() => void (svc && setLang(svc.lang || osLang())), [svc?.lang, !!svc]);
  useEffect(() => onLangChange((l) => void invoke("set_lang", { lang: l }).catch(() => {})), []);
  useEffect(() => void invoke("set_lang", { lang: lang() }).catch(() => {}), []);
  const down = S.use((s) => s.svcDown);
  const joining = S.use((s) => s.joining);
  const view = S.use((s) => s.view);
  useEffect(() => {
    startStudent();
    invoke<boolean>("is_wayland").then((w) => {
      if (!w) return;
      showPanel();
      confirm(t("sp.xorg"), t("sp.xorgHint"));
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
  const pw = await prompt(title, { label: t("sp.adminPw"), password: true });
  if (pw == null) return null;
  const ok = await invoke<boolean>("check_admin", { password: pw }).catch((e) => (toast(String(e), true), null));
  if (ok === null) return null;
  if (!ok) {
    toast(t("err.wrongAdmin"), true);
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
      toast(t("sp.helpAsked"));
      break;
    case "submit":
      submitFile();
      break;
    case "classroom": {
      const pw = await admin(t("sp.changeRoom"));
      if (pw == null) return;
      set({ joining: { admin: pw } });
      showPanel();
      break;
    }
    case "settings": {
      const pw = await admin(t("rp.settings"));
      if (pw != null) set({ settings: { admin: pw } });
      break;
    }
    case "about":
      toast(t("sp.about", { v: st().svc?.version ?? "", host: st().svc?.host ?? "", name: vendor.name, web: vendor.website, email: vendor.email, phone: vendor.phone }));
      showPanel();
      break;
    case "diag": {
      const pw = await admin(t("sp.diag"));
      if (pw == null) return;
      const p = await pickSave("lanlab-student-diagnostics.zip", [{ name: t("dl.zip"), extensions: ["zip"] }]);
      if (p) invoke("diag_export", { admin: pw, path: p }).then(() => toast(t("dl.saved", { path: p }))).catch((e) => toast(String(e), true));
      break;
    }
    case "quit": {
      if (!(await confirm(t("sp.exitTitle"), t("sp.exitQ")))) return;
      const pw = await admin(t("tb.exit"));
      if (pw != null) invoke("quit", { admin: pw }).catch((e) => toast(String(e), true));
      break;
    }
  }
}

createRoot(document.getElementById("root")!).render(<ErrorBoundary><App /></ErrorBoundary>);
