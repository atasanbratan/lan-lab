import { useEffect, useState } from "react";
import { Headphones, LogIn, MonitorSmartphone } from "lucide-react";
import { invoke } from "../shared/tauri";
import { Prompts, toast, Toasts } from "../shared/ui";
import { Cfg, License, openDialog, roomName, S, saveCfg, set, st, UNLIMITED, UPDATE_URL } from "./state";
import { lang, onLangChange, setLang, useLang } from "../shared/i18n";
import { newer } from "./logic/semver.ts";
import { startHub, syncStudents } from "./hub";
import { Toolbar } from "./Toolbar";
import { Stage } from "./Stage";
import { RightPanel } from "./RightPanel";
import { Dialogs } from "./dialogs";
import { t } from "../shared/i18n";

export function App() {
  const session = S.use((s) => s.session);
  useLang();
  useEffect(() => {
    invoke<Cfg>("cfg_get").then((cfg) => {
      set({ cfg });
      if (cfg.settings?.lang) setLang(cfg.settings.lang);
      invoke("set_lang", { lang: lang() }).catch(() => {});
    });
    // the choice lives in the teacher config; the Rust side translates its own messages
    return onLangChange((l) => {
      if (st().cfg) saveCfg({ settings: { ...st().cfg!.settings, lang: l } });
      invoke("set_lang", { lang: l }).catch(() => {});
    });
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
      syncStudents();
      document.title = t("app.title", { course: f.course || t("app.class"), channel: r.channel });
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
        <div className="sub">{t("app.sub")}</div>
        <div className="row">
          <label className="field grow">{t("app.user")}<input className="input" value={f.user} onChange={up("user")} autoFocus /></label>
          <label className="field grow">{t("app.password")}<input className="input" type="password" value={f.password} onChange={up("password")} /></label>
        </div>
        <label className="field">{t("app.teacher")}<input className="input" value={f.teacher} onChange={up("teacher")} /></label>
        <label className="field">{t("app.course")}<input className="input" value={f.course} onChange={up("course")} placeholder={t("app.coursePh")} /></label>
        {err && <div style={{ color: "var(--bad)" }}>{err}</div>}
        <button className="btn" style={{ height: 38 }} disabled={busy}><LogIn size={16} /> {busy ? t("app.busy") : t("app.signIn")}</button>
        <div className="muted small">{t("app.defaultAcc1")} <span className="kbd">admin</span> {t("app.defaultAcc2")}</div>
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
      .then((r) => r && newer(r.version, r.current) && toast(t("app.updateAvail", { v: r.version })), () => {});
  }, []);
  return (
    <div className="app">
      {limitHit > 0 && (
        <div className="lic-banner" role="alert">
          {t("app.limitHit", { n: limitHit })}
          <button className="btn sm" onClick={() => openDialog("about")}>{t("app.licenseBtn")}</button>
          <button className="btn sm ghost" onClick={() => set({ limitHit: 0 })}>{t("app.dismiss")}</button>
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
      <span>{t("app.total")} <b>{all.length}</b> {t("app.students", { count: all.length })}</span>
      <span>{t("app.online")} <b>{on.length}</b></span>
      <span>{t("app.loggedIn")} <b>{on.filter((s) => s.login && !s.offline).length}</b></span>
      <span>{t("app.selected")} <b>{sel.length}</b></span>
      {lic && lic.mode !== "Licensed" && (
        <button className="btn sm ghost lic-badge" title={t("app.licTitle", { mode: lic.mode })} onClick={() => openDialog("about")}>
          {lic.mode === "Trial" ? t("app.trialLeft", { n: lic.daysLeft ?? 0 }) : t("app.unlicensed", { n: lic.maxStudents === UNLIMITED ? t("app.unlimited") : lic.maxStudents })}
        </button>
      )}
      <span className="key">
        <button className="btn sm ghost" onClick={() => openDialog("pairing")}><MonitorSmartphone size={13} />{t("app.addComputers")}</button>
        {t("app.room")} <b>{roomName()}</b> · {t("app.channel")} <b>{cfg?.channel}</b>
      </span>
    </div>
  );
}
