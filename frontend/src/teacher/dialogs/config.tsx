import { useState } from "react";
import { Plus, Trash } from "lucide-react";
import { invoke, pickFile, pickSave } from "../../shared/tauri";
import { Dialog, prompt, toast, toastErr } from "../../shared/ui";
import { Cfg, closeDialog, displayName, S, saveCfg, send, st, targets, UPDATE_URL } from "../state";
import { newer } from "../logic/semver.ts";
import { TOOLS } from "../Toolbar";
import { lang, LANG_NAMES, LANGS, setLang } from "../../shared/i18n";
import { t } from "../../shared/i18n";

// ---------- internet access control ----------

type Filt = { mode: string; black: string[]; white: string[] };
const MODES = (): [string, string][] => [["allow", t("ia.allowAll")], ["forbid", t("ia.forbidAll")], ["black", t("ia.black")], ["white", t("ia.white")]];

function ListEditor({ title, f, onChange, hint }: { title: string; f: Filt; onChange: (f: Filt) => void; hint: string }) {
  const [sel, setSel] = useState(-1);
  const key = f.mode === "white" ? "white" : "black";
  const list = f[key];
  const setList = (l: string[]) => onChange({ ...f, [key]: [...new Set(l.map((x) => x.trim()).filter(Boolean))] });
  return (
    <fieldset className="grow" style={{ minWidth: 0 }}>
      <legend>{title}</legend>
      <div className="row wrap">{MODES().map(([k, l]) => <label key={k} className="check"><input type="radio" checked={f.mode === k} onChange={() => onChange({ ...f, mode: k })} />{l}</label>)}</div>
      <div className="small muted">{f.mode === "black" ? t("ia.blocked") : f.mode === "white" ? t("ia.onlyAllowed") : t("ia.listHint")} {hint}</div>
      <div className="list" style={{ height: 200 }}>
        {list.map((x, i) => <div key={x} className={"item" + (i === sel ? " sel" : "")} onClick={() => setSel(i)}>{x}</div>)}
      </div>
      <div className="row wrap">
        <button className="btn sm ghost" onClick={async () => { const v = await prompt(t("ia.newEntry"), { label: hint }); if (v) setList([...list, v]); }}>{t("ia.add")}</button>
        <button className="btn sm ghost" disabled={sel < 0} onClick={async () => { const v = await prompt(t("ia.modEntry"), { value: list[sel] }); if (v) setList(list.map((x, i) => (i === sel ? v : x))); }}>{t("cmd.edit")}</button>
        <button className="btn sm ghost" disabled={sel < 0} onClick={() => { setList(list.filter((_, i) => i !== sel)); setSel(-1); }}>{t("ia.delete")}</button>
        <button className="btn sm ghost" onClick={() => setList([])}>{t("dl.clear")}</button>
        <button className="btn sm ghost" onClick={async () => { const p = await pickFile([{ name: t("ia.text"), extensions: ["txt"] }]); if (p) invoke<string>("read_text", { path: p }).then((t) => setList([...list, ...t.split(/\r?\n/)]), toastErr); }}>{t("ia.import")}</button>
        <button className="btn sm ghost" onClick={async () => { const p = await pickSave(`${key}list.txt`, [{ name: t("ia.text"), extensions: ["txt"] }]); if (p) invoke("write_text", { path: p, text: list.join("\r\n") }).catch(toastErr); }}>{t("rc.export")}</button>
      </div>
    </fieldset>
  );
}

export const filterMsg = (u?: Filt, p?: Filt) => ({
  t: "netfilter",
  url: u && { mode: u.mode, list: u.mode === "white" ? u.white : u.black },
  proc: p && { mode: p.mode, list: p.mode === "white" ? p.white : p.black },
});

export function InternetDialog() {
  const cfg = st().cfg!;
  const empty = (): Filt => ({ mode: "allow", black: [], white: [] });
  const [url, setUrl] = useState<Filt>(cfg.urlFilter ?? empty());
  const [proc, setProc] = useState<Filt>(cfg.procFilter ?? empty());
  const apply = (close: boolean) => {
    saveCfg({ urlFilter: url, procFilter: proc });
    send("all", filterMsg(url, proc));
    toast(t("ia.applied"));
    if (close) closeDialog();
  };
  return (
    <Dialog title={t("tool.internet")} onClose={closeDialog} width={860}
      footer={<><span className="muted small grow">{t("ia.everyone")}</span><button className="btn ghost" onClick={closeDialog}>{t("common.cancel")}</button><button className="btn ghost" onClick={() => apply(false)}>{t("ia.applyAll")}</button><button className="btn" onClick={() => apply(true)}>{t("common.ok")}</button></>}>
      <div className="row" style={{ alignItems: "stretch" }}>
        <ListEditor title={t("ia.urlFilter")} f={url} onChange={setUrl} hint={t("ia.urlHint")} />
        <ListEditor title={t("ia.procFilter")} f={proc} onChange={setProc} hint={t("ia.procHint")} />
      </div>
    </Dialog>
  );
}

// ---------- device control ----------

export function DeviceDialog() {
  const [d, setD] = useState(st().cfg!.device ?? { usb: "allow", noexec: false, cdrom: true });
  const apply = (close: boolean) => {
    // kept per PC: a student lifts it when the class ends, and gets it again on join (hub.ts)
    const ids = targets(), layout = { ...st().cfg!.layout };
    for (const id of ids) if (layout[id]) layout[id] = { ...layout[id], device: d };
    saveCfg({ device: d, layout });
    send(ids, { t: "device", ...d });
    toast(t("dev.sent", { count: ids.length }));
    if (close) closeDialog();
  };
  return (
    <Dialog title={t("tool.device")} onClose={closeDialog} width={440}
      footer={<><button className="btn ghost" onClick={closeDialog}>{t("common.cancel")}</button><button className="btn ghost" onClick={() => apply(false)}>{t("dev.apply")}</button><button className="btn" onClick={() => apply(true)}>{t("common.ok")}</button></>}>
      <fieldset><legend>{t("dev.usb")}</legend>
        {[["allow", t("dev.allow")], ["readonly", t("dev.readonly")], ["forbid", t("dev.forbid")]].map(([k, l]) => <label key={k} className="check"><input type="radio" checked={d.usb === k} onChange={() => setD({ ...d, usb: k })} />{l}</label>)}
        <label className="check"><input type="checkbox" checked={d.noexec} onChange={(e) => setD({ ...d, noexec: e.target.checked })} />{t("dev.noexec")}</label>
      </fieldset>
      <fieldset><legend>CD-ROM</legend>
        <label className="check"><input type="radio" checked={d.cdrom} onChange={() => setD({ ...d, cdrom: true })} />{t("dev.allow")}</label>
        <label className="check"><input type="radio" checked={!d.cdrom} onChange={() => setD({ ...d, cdrom: false })} />{t("dev.forbid")}</label>
      </fieldset>
      <div className="muted small">{st().sel.length ? t("dev.hintSel") : t("dev.hintAll")}</div>
    </Dialog>
  );
}

// ---------- toolbar ----------

export function ToolbarDialog() {
  const [on, setOn] = useState<string[]>(st().cfg!.toolbar ?? TOOLS.map((t) => t.id));
  return (
    <Dialog title={t("tbd.title")} onClose={closeDialog} width={420}
      footer={<><button className="btn ghost" onClick={() => setOn(TOOLS.map((t) => t.id))}>{t("tbd.showAll")}</button><span className="spacer" /><button className="btn" onClick={() => { saveCfg({ toolbar: on }); closeDialog(); }}>{t("common.ok")}</button></>}>
      <div className="col" style={{ columns: 2, display: "block" }}>
        {TOOLS.filter((t) => t.id !== "stop").map((t) => <label key={t.id} className="check"><input type="checkbox" checked={on.includes(t.id)} onChange={(e) => setOn(e.target.checked ? [...on, t.id] : on.filter((x) => x !== t.id))} />{t.label}</label>)}
      </div>
    </Dialog>
  );
}

// ---------- group management ----------

export function GroupsDialog() {
  const groups = S.use((s) => s.cfg!.groups);
  const students = S.use((s) => s.students);
  const [cur, setCur] = useState(0);
  const g = groups[cur];
  const save = (gs: Cfg["groups"]) => saveCfg({ groups: gs });
  const name = (id: string) => (students[id] ? displayName(students[id]) : id);
  const ungrouped = st().order.filter((id) => !groups.some((x) => x.members.includes(id)));
  return (
    <Dialog title={t("tool.groupMgmt")} onClose={closeDialog} width={720}>
      <div className="muted small">{t("grp.hint")}</div>
      <div className="row" style={{ alignItems: "stretch" }}>
        <div className="col" style={{ width: 220 }}>
          <div className="list" style={{ height: 300 }}>
            {groups.map((x, i) => <div key={i} className={"item" + (i === cur ? " sel" : "")} onClick={() => setCur(i)}><span className="ellipsis grow">{x.name}</span><span className="chip">{x.members.length}</span></div>)}
          </div>
          <div className="row">
            <button className="btn sm" onClick={async () => { const n = await prompt(t("grp.new"), { value: t("grp.groupN", { n: groups.length + 1 }) }); if (n) { save([...groups, { name: n, members: [] }]); setCur(groups.length); } }}><Plus size={13} />{t("grp.newBtn")}</button>
            <button className="btn sm ghost" disabled={!g} onClick={async () => { const n = await prompt(t("grp.rename"), { value: g.name }); if (n) save(groups.map((x, i) => (i === cur ? { ...x, name: n } : x))); }}>{t("grp.renameBtn")}</button>
            <button className="btn sm ghost" disabled={!g} onClick={() => { save(groups.filter((_, i) => i !== cur)); setCur(0); }}><Trash size={13} /></button>
          </div>
          <button className="btn sm ghost" onClick={async () => {
            const n = Number(await prompt(t("grp.auto"), { label: t("grp.perGroup"), value: "4" }));
            if (!n) return;
            const ids = [...st().order];
            const out: Cfg["groups"] = [];
            for (let i = 0; i < ids.length; i += n) out.push({ name: t("grp.groupN", { n: out.length + 1 }), members: ids.slice(i, i + n) });
            save(out);
          }}>{t("grp.fromSeats")}</button>
        </div>
        <div className="col grow">
          {g ? (
            <>
              <b>{g.name}</b>
              <div className="list" style={{ height: 220 }}>
                {g.members.map((id) => <div key={id} className="item"><span className="grow">{name(id)}{g.leader === id ? " 👑" : ""}</span><button className="btn sm ghost" onClick={() => save(groups.map((x, i) => (i === cur ? { ...x, members: x.members.filter((m) => m !== id), leader: x.leader === id ? undefined : x.leader } : x)))}>{t("grp.remove")}</button></div>)}
              </div>
              <button className="btn" onClick={() => {
                const ids = targets(true);
                if (!ids.length) return toast(t("tb.needStudents"), true);
                save(groups.map((x, i) => ({ ...x, members: i === cur ? [...new Set([...x.members, ...ids])] : x.members.filter((m) => !ids.includes(m)) })));
              }}>{t("grp.addSel")}</button>
              <div className="small muted">{t("grp.notIn", { list: ungrouped.map(name).join(", ") || t("grp.none") })}</div>
            </>
          ) : <div className="muted">{t("grp.createFirst")}</div>}
        </div>
      </div>
    </Dialog>
  );
}

// ---------- settings ----------

const TABS = () => [t("set.general"), t("set.screen"), t("set.students"), t("set.classroom"), t("set.accounts"), t("set.updates")];

export function SettingsDialog() {
  const [tab, setTab] = useState(0);
  const cfg = S.use((s) => s.cfg!);
  const s = cfg.settings;
  const up = (k: string, v: unknown) => saveCfg({ settings: { ...st().cfg!.settings, [k]: v } });
  const C = (k: string, l: string, def = false) => <label className="check"><input type="checkbox" checked={s[k] ?? def} onChange={(e) => up(k, e.target.checked)} />{l}</label>;
  const N = (k: string, l: string, def: number, min = 0, max = 9999) => <label className="row">{l}<input className="input" style={{ width: 90 }} type="number" min={min} max={max} value={s[k] ?? def} onChange={(e) => up(k, Math.min(max, Math.max(min, +e.target.value)))} /></label>;
  return (
    <Dialog title={t("rp.settings")} onClose={closeDialog} width={680} height="78vh">
      <div className="tabs">{TABS().map((x, i) => <button key={i} className={tab === i ? "on" : ""} onClick={() => setTab(i)}>{x}</button>)}</div>
      {tab === 0 && (
        <div className="col">
          <label className="row">{t("set.lang")}
            <select className="input" value={lang()} onChange={(e) => setLang(e.target.value)}>
              {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
            </select></label>
          <label className="row">{t("set.nameMode")}
            <select className="input" value={s.nameMode ?? "nick"} onChange={(e) => up("nameMode", e.target.value)}>
              <option value="nick">{t("set.nmNick")}</option><option value="host">{t("set.nmHost")}</option><option value="user">{t("set.nmUser")}</option>
            </select></label>
          {C("allowRename", t("set.allowRename"), true)}
          {C("notifySubmit", t("set.notify"), true)}
          {C("listenIn", t("set.listenIn"))}
          {N("handClear", t("set.handClear"), 0)}
          {N("groupCycle", t("set.groupCycle"), 15, 3, 600)}
          {N("leaderCycle", t("set.leaderCycle"), 10, 3, 600)}
          {C("topicVoice", t("set.topicVoice"))}
          {N("topicMaxChars", t("set.topicMax"), 1000, 10, 10000)}
          {C("buzzFirstOnly", t("set.buzzFirst"))}
          {C("camWithVoice", t("set.camVoice"), true)}
        </div>
      )}
      {tab === 1 && (
        <div className="col">
          {N("castFps", t("set.fps"), 6, 1, 20)}
          {N("castWidth", t("set.maxW"), 1600, 640, 3840)}
          {N("castQuality", t("set.quality"), 60, 10, 95)}
          {N("castMonitor", t("set.monitor"), 0, 0, 8)}
          {C("castWindowed", t("set.windowed"))}
          {C("castLockInput", t("set.castLock"))}
          {C("castWithVoice", t("set.castVoice"))}
          <div className="muted small">{t("set.slowNet")}</div>
        </div>
      )}
      {tab === 2 && (
        <div className="col">
          <label className="field">{t("set.lockText")}<input className="input" value={s.lockText ?? ""} onChange={(e) => up("lockText", e.target.value)} placeholder={t("tb.lockText")} /></label>
          {C("lockKb", t("set.lockKb"), true)}
          {C("lockMouse", t("set.lockMouse"), true)}
          {C("lockOnLoss", t("set.lockOnLoss"))}
          {C("hideTray", t("set.hideTray"))}
          <div className="muted small">{t("set.policyHint")}</div>
        </div>
      )}
      {tab === 3 && (
        <div className="col">
          <label className="field">{t("app.teacher")}<input className="input" value={cfg.teacher} onChange={(e) => saveCfg({ teacher: e.target.value })} /></label>
          <label className="field">{t("app.course")}<input className="input" value={cfg.course} onChange={(e) => saveCfg({ course: e.target.value })} /></label>
          <label className="field">{t("set.room")}<input className="input" value={cfg.room ?? ""} placeholder={st().session?.defaultRoom} onChange={(e) => saveCfg({ room: e.target.value })} /></label>
          <label className="field">{t("set.studentAdmin")}
            <input className="input" value={cfg.studentAdmin ?? ""} onChange={(e) => saveCfg({ studentAdmin: e.target.value })} /></label>
          <div className="muted small">{t("set.adminHint")}</div>
          <label className="field">{t("set.submitDir")}
            <div className="row"><input className="input grow" value={s.submitDir ?? ""} placeholder={t("set.submitPh")} onChange={(e) => up("submitDir", e.target.value)} />
              <button className="btn ghost" onClick={() => invoke("set_upload_dir", { kind: "Submitted", dir: s.submitDir ?? "" }).then(() => toast(t("set.saved")))}>{t("set.use")}</button></div></label>
        </div>
      )}
      {tab === 4 && <Accounts />}
      {tab === 5 && <Updates />}
    </Dialog>
  );
}

type Latest = { version: string; notes?: string; current: string; files: Record<string, string> };

function Updates() {
  const s = S.use((x) => x.cfg!.settings);
  const url = s.updateUrl || UPDATE_URL;
  const [res, setRes] = useState<Latest | string | null>(null);
  const [busy, setBusy] = useState("");
  const check = async () => {
    setBusy("check");
    setRes(await invoke<Latest>("update_check", { url }).catch((e) => t("upd.checkFailed", { error: String(e) })));
    setBusy("");
  };
  const download = async () => {
    setBusy("download");
    await invoke<{ version: string; dir: string }>("update_download", { url })
      .then((r) => toast(t("upd.saved", { v: r.version, dir: r.dir })), toastErr);
    setBusy("");
  };
  const teacherFile = typeof res === "object" && res ? res.files[navigator.userAgent.includes("Windows") ? "teacher-windows" : "teacher-linux"] : "";
  return (
    <div className="col">
      <label className="field">{t("upd.url")}<input className="input" value={s.updateUrl ?? ""} placeholder={UPDATE_URL} onChange={(e) => saveCfg({ settings: { ...st().cfg!.settings, updateUrl: e.target.value.trim() } })} /></label>
      <div className="row">
        <button className="btn" disabled={!!busy} onClick={check}>{busy === "check" ? t("upd.checking") : t("upd.check")}</button>
        <button className="btn ghost" disabled={!!busy} onClick={download}>{busy === "download" ? t("upd.downloading") : t("upd.download")}</button>
      </div>
      {typeof res === "string" && <div style={{ color: "var(--bad)" }}>{res}</div>}
      {res && typeof res === "object" && (newer(res.version, res.current)
        ? <div className="row"><b>{t("upd.avail", { v: res.version })}</b><span className="muted">{t("upd.youHave", { v: res.current })}</span>
            {teacherFile && <button className="btn sm ghost" onClick={() => invoke("open_path", { path: teacherFile }).catch(toastErr)}>{t("upd.teacherDl")}</button>}</div>
        : <div>{t("upd.upToDate", { cur: res.current, latest: res.version })}</div>)}
      {res && typeof res === "object" && res.notes && <div className="muted small" style={{ whiteSpace: "pre-wrap" }}>{res.notes}</div>}
      <div className="muted small">{t("upd.hint")}</div>
    </div>
  );
}

function Accounts() {
  const [list, setList] = useState(() => st().cfg!.accounts.map((a) => ({ ...a, password: undefined as string | undefined })));
  const up = (i: number, p: Partial<(typeof list)[0]>) => setList(list.map((a, j) => (j === i ? { ...a, ...p } : a)));
  const save = () =>
    invoke("accounts_set", { accounts: list.map(({ password, ...a }) => (password != null ? { ...a, password } : a)) })
      .then(async () => {
        S.set({ cfg: await invoke<Cfg>("cfg_get") });
        toast(t("acc.saved"));
      }, toastErr);
  return (
    <div className="col">
      <table className="grid">
        <thead><tr><th>{t("st.user")}</th><th>{t("acc.desc")}</th><th>{t("acc.admin")}</th><th>{t("acc.disabled")}</th><th /></tr></thead>
        <tbody>{list.map((a, i) => (
          <tr key={i}>
            <td><input className="input" style={{ width: "100%" }} value={a.name} onChange={(e) => up(i, { name: e.target.value })} /></td>
            <td><input className="input" style={{ width: "100%" }} value={a.desc} onChange={(e) => up(i, { desc: e.target.value })} /></td>
            <td><input type="checkbox" checked={a.perms === "*"} onChange={(e) => up(i, { perms: e.target.checked ? "*" : TOOLS.map((t) => t.id) })} /></td>
            <td><input type="checkbox" checked={a.disabled} onChange={(e) => up(i, { disabled: e.target.checked })} /></td>
            <td><div className="row"><button className="btn sm ghost" onClick={async () => { const p = await prompt(t("acc.setPw"), { label: t("acc.newPwFor", { name: a.name }), password: true }); if (p != null) up(i, { password: p }); }}>{a.password != null ? t("acc.pwSet") : t("app.password")}</button>
              <button className="btn sm ghost" onClick={() => setList(list.filter((_, j) => j !== i))}><Trash size={12} /></button></div></td>
          </tr>
        ))}</tbody>
      </table>
      {list.some((a) => a.perms !== "*") && (
        <fieldset><legend>{t("acc.tools")}</legend>
          {list.map((a, i) => a.perms !== "*" && (
            <div key={i}><b>{a.name}</b>
              <div style={{ columns: 3 }}>{TOOLS.filter((t) => t.id !== "stop").map((t) => {
                const p = a.perms as string[];
                return <label key={t.id} className="check"><input type="checkbox" checked={p.includes(t.id)} onChange={(e) => up(i, { perms: e.target.checked ? [...p, t.id] : p.filter((x) => x !== t.id) })} />{t.label}</label>;
              })}</div></div>
          ))}
        </fieldset>
      )}
      <div className="row"><button className="btn ghost" onClick={() => setList([...list, { name: "teacher" + (list.length + 1), desc: "", perms: TOOLS.map((t) => t.id), disabled: false, password: "" }])}><Plus size={14} />{t("acc.add")}</button>
        <span className="spacer" /><button className="btn" onClick={save}>{t("acc.save")}</button></div>
    </div>
  );
}
