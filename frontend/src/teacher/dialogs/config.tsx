import { useState } from "react";
import { Plus, Trash } from "lucide-react";
import { invoke, pickFile, pickSave } from "../../shared/tauri";
import { Dialog, prompt, toast, toastErr } from "../../shared/ui";
import { Cfg, closeDialog, displayName, S, saveCfg, send, st, targets, UPDATE_URL } from "../state";
import { newer } from "../logic/semver.ts";
import { TOOLS } from "../Toolbar";

// ---------- internet access control ----------

type Filt = { mode: string; black: string[]; white: string[] };
const MODES: [string, string][] = [["allow", "Allow all"], ["forbid", "Forbid all"], ["black", "Black list mode"], ["white", "White list mode"]];

function ListEditor({ title, f, onChange, hint }: { title: string; f: Filt; onChange: (f: Filt) => void; hint: string }) {
  const [sel, setSel] = useState(-1);
  const key = f.mode === "white" ? "white" : "black";
  const list = f[key];
  const setList = (l: string[]) => onChange({ ...f, [key]: [...new Set(l.map((x) => x.trim()).filter(Boolean))] });
  return (
    <fieldset className="grow" style={{ minWidth: 0 }}>
      <legend>{title}</legend>
      <div className="row wrap">{MODES.map(([k, l]) => <label key={k} className="check"><input type="radio" checked={f.mode === k} onChange={() => onChange({ ...f, mode: k })} />{l}</label>)}</div>
      <div className="small muted">{f.mode === "black" ? "Blocked:" : f.mode === "white" ? "Only allowed:" : "List (used in black/white list mode)"} {hint}</div>
      <div className="list" style={{ height: 200 }}>
        {list.map((x, i) => <div key={x} className={"item" + (i === sel ? " sel" : "")} onClick={() => setSel(i)}>{x}</div>)}
      </div>
      <div className="row wrap">
        <button className="btn sm ghost" onClick={async () => { const v = await prompt("New entry", { label: hint }); if (v) setList([...list, v]); }}>New</button>
        <button className="btn sm ghost" disabled={sel < 0} onClick={async () => { const v = await prompt("Modify entry", { value: list[sel] }); if (v) setList(list.map((x, i) => (i === sel ? v : x))); }}>Modify</button>
        <button className="btn sm ghost" disabled={sel < 0} onClick={() => { setList(list.filter((_, i) => i !== sel)); setSel(-1); }}>Delete</button>
        <button className="btn sm ghost" onClick={() => setList([])}>Empty</button>
        <button className="btn sm ghost" onClick={async () => { const p = await pickFile([{ name: "Text", extensions: ["txt"] }]); if (p) invoke<string>("read_text", { path: p }).then((t) => setList([...list, ...t.split(/\r?\n/)]), toastErr); }}>Import</button>
        <button className="btn sm ghost" onClick={async () => { const p = await pickSave(`${key}list.txt`, [{ name: "Text", extensions: ["txt"] }]); if (p) invoke("write_text", { path: p, text: list.join("\r\n") }).catch(toastErr); }}>Export</button>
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
    toast("Internet and program rules applied to all students");
    if (close) closeDialog();
  };
  return (
    <Dialog title="Internet access control" onClose={closeDialog} width={860}
      footer={<><span className="muted small grow">Rules apply to every student, including ones who join later.</span><button className="btn ghost" onClick={closeDialog}>Cancel</button><button className="btn ghost" onClick={() => apply(false)}>Apply all</button><button className="btn" onClick={() => apply(true)}>OK</button></>}>
      <div className="row" style={{ alignItems: "stretch" }}>
        <ListEditor title="URL filter" f={url} onChange={setUrl} hint="web sites, e.g. youtube.com (covers subdomains)" />
        <ListEditor title="Process filter" f={proc} onChange={setProc} hint="program names, e.g. game.exe" />
      </div>
    </Dialog>
  );
}

// ---------- device control ----------

export function DeviceDialog() {
  const [d, setD] = useState(st().cfg!.device ?? { usb: "allow", noexec: false, cdrom: true });
  const apply = (close: boolean) => {
    saveCfg({ device: d });
    send(targets(), { t: "device", ...d });
    toast(`Device rules sent to ${targets().length} computers`);
    if (close) closeDialog();
  };
  return (
    <Dialog title="Device control" onClose={closeDialog} width={440}
      footer={<><button className="btn ghost" onClick={closeDialog}>Cancel</button><button className="btn ghost" onClick={() => apply(false)}>Apply</button><button className="btn" onClick={() => apply(true)}>OK</button></>}>
      <fieldset><legend>USB storage</legend>
        {[["allow", "Allow"], ["readonly", "Read only"], ["forbid", "Forbid"]].map(([k, l]) => <label key={k} className="check"><input type="radio" checked={d.usb === k} onChange={() => setD({ ...d, usb: k })} />{l}</label>)}
        <label className="check"><input type="checkbox" checked={d.noexec} onChange={(e) => setD({ ...d, noexec: e.target.checked })} />Forbid running programs from removable drives</label>
      </fieldset>
      <fieldset><legend>CD-ROM</legend>
        <label className="check"><input type="radio" checked={d.cdrom} onChange={() => setD({ ...d, cdrom: true })} />Allow</label>
        <label className="check"><input type="radio" checked={!d.cdrom} onChange={() => setD({ ...d, cdrom: false })} />Forbid</label>
      </fieldset>
      <div className="muted small">Needs LanLab Student to run with administrator rights. Applies to {st().sel.length ? "selected" : "all online"} students; a drive that is already plugged in may need re-plugging.</div>
    </Dialog>
  );
}

// ---------- toolbar ----------

export function ToolbarDialog() {
  const [on, setOn] = useState<string[]>(st().cfg!.toolbar ?? TOOLS.map((t) => t.id));
  return (
    <Dialog title="Customize toolbar" onClose={closeDialog} width={420}
      footer={<><button className="btn ghost" onClick={() => setOn(TOOLS.map((t) => t.id))}>Show all</button><span className="spacer" /><button className="btn" onClick={() => { saveCfg({ toolbar: on }); closeDialog(); }}>OK</button></>}>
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
    <Dialog title="Group management" onClose={closeDialog} width={720}>
      <div className="muted small">Fixed groups are used by Group chat (“fixed groups”) and Group teaching. Select students in the student area, then add them.</div>
      <div className="row" style={{ alignItems: "stretch" }}>
        <div className="col" style={{ width: 220 }}>
          <div className="list" style={{ height: 300 }}>
            {groups.map((x, i) => <div key={i} className={"item" + (i === cur ? " sel" : "")} onClick={() => setCur(i)}><span className="ellipsis grow">{x.name}</span><span className="chip">{x.members.length}</span></div>)}
          </div>
          <div className="row">
            <button className="btn sm" onClick={async () => { const n = await prompt("New group", { value: `Group ${groups.length + 1}` }); if (n) { save([...groups, { name: n, members: [] }]); setCur(groups.length); } }}><Plus size={13} />New</button>
            <button className="btn sm ghost" disabled={!g} onClick={async () => { const n = await prompt("Rename group", { value: g.name }); if (n) save(groups.map((x, i) => (i === cur ? { ...x, name: n } : x))); }}>Rename</button>
            <button className="btn sm ghost" disabled={!g} onClick={() => { save(groups.filter((_, i) => i !== cur)); setCur(0); }}><Trash size={13} /></button>
          </div>
          <button className="btn sm ghost" onClick={async () => {
            const n = Number(await prompt("Auto-create groups", { label: "Students per group", value: "4" }));
            if (!n) return;
            const ids = [...st().order];
            const out: Cfg["groups"] = [];
            for (let i = 0; i < ids.length; i += n) out.push({ name: `Group ${out.length + 1}`, members: ids.slice(i, i + n) });
            save(out);
          }}>Auto-create from seat order</button>
        </div>
        <div className="col grow">
          {g ? (
            <>
              <b>{g.name}</b>
              <div className="list" style={{ height: 220 }}>
                {g.members.map((id) => <div key={id} className="item"><span className="grow">{name(id)}{g.leader === id ? " 👑" : ""}</span><button className="btn sm ghost" onClick={() => save(groups.map((x, i) => (i === cur ? { ...x, members: x.members.filter((m) => m !== id), leader: x.leader === id ? undefined : x.leader } : x)))}>Remove</button></div>)}
              </div>
              <button className="btn" onClick={() => {
                const ids = targets(true);
                if (!ids.length) return toast("Select students in the student area first", true);
                save(groups.map((x, i) => ({ ...x, members: i === cur ? [...new Set([...x.members, ...ids])] : x.members.filter((m) => !ids.includes(m)) })));
              }}>Add selected students</button>
              <div className="small muted">Not in any group: {ungrouped.map(name).join(", ") || "none"}</div>
            </>
          ) : <div className="muted">Create a group to start.</div>}
        </div>
      </div>
    </Dialog>
  );
}

// ---------- settings ----------

const TABS = ["General", "Screen broadcast", "Students", "Classroom", "Accounts", "Updates"];

export function SettingsDialog() {
  const [tab, setTab] = useState(0);
  const cfg = S.use((s) => s.cfg!);
  const s = cfg.settings;
  const up = (k: string, v: unknown) => saveCfg({ settings: { ...st().cfg!.settings, [k]: v } });
  const C = (k: string, l: string, def = false) => <label className="check"><input type="checkbox" checked={s[k] ?? def} onChange={(e) => up(k, e.target.checked)} />{l}</label>;
  const N = (k: string, l: string, def: number, min = 0, max = 9999) => <label className="row">{l}<input className="input" style={{ width: 90 }} type="number" min={min} max={max} value={s[k] ?? def} onChange={(e) => up(k, Math.min(max, Math.max(min, +e.target.value)))} /></label>;
  return (
    <Dialog title="Settings" onClose={closeDialog} width={680} height="78vh">
      <div className="tabs">{TABS.map((t, i) => <button key={t} className={tab === i ? "on" : ""} onClick={() => setTab(i)}>{t}</button>)}</div>
      {tab === 0 && (
        <div className="col">
          <label className="row">Name shown on student icons
            <select className="input" value={s.nameMode ?? "nick"} onChange={(e) => up("nameMode", e.target.value)}>
              <option value="nick">Nickname / login name</option><option value="host">Computer name</option><option value="user">Windows user name</option>
            </select></label>
          {C("allowRename", "Double-click a student icon to rename it", true)}
          {C("notifySubmit", "Notify me when a student submits a file", true)}
          {C("listenIn", "Intercom: other students can listen in")}
          {N("handClear", "Clear raised hands after (seconds, 0 = never)", 0)}
          {N("groupCycle", "Group chat: cycle every (seconds)", 15, 3, 600)}
          {N("leaderCycle", "Group teaching: rotate leaders' desktops every (seconds)", 10, 3, 600)}
          {C("topicVoice", "Topic discussion: groups can also talk by voice")}
          {N("topicMaxChars", "Topic discussion: max characters per message", 1000, 10, 10000)}
          {C("buzzFirstOnly", "Buzzer: only the first student can buzz")}
          {C("camWithVoice", "Camera broadcast: also broadcast my voice", true)}
        </div>
      )}
      {tab === 1 && (
        <div className="col">
          {N("castFps", "Frames per second", 6, 1, 20)}
          {N("castWidth", "Maximum width (pixels)", 1600, 640, 3840)}
          {N("castQuality", "Image quality (10-95)", 60, 10, 95)}
          {N("castMonitor", "Monitor (0 = primary)", 0, 0, 8)}
          {C("castWindowed", "Show in a window on students (they can move it)")}
          {C("castLockInput", "Lock students' keyboard and mouse while broadcasting")}
          {C("castWithVoice", "Also broadcast my voice")}
          <div className="muted small">Lower frames and width on slow (100 Mbit) networks with many students.</div>
        </div>
      )}
      {tab === 2 && (
        <div className="col">
          <label className="field">Lock screen message<input className="input" value={s.lockText ?? ""} onChange={(e) => up("lockText", e.target.value)} placeholder="Eyes on the teacher, please." /></label>
          {C("lockKb", "Lock screen also locks the keyboard", true)}
          {C("lockMouse", "Lock screen also locks the mouse", true)}
          {C("lockOnLoss", "Lock students' screens when they lose the connection to the teacher")}
          {C("hideTray", "Hide the student tray icon")}
          <div className="muted small">Student policies are sent when students connect.</div>
        </div>
      )}
      {tab === 3 && (
        <div className="col">
          <label className="field">Teacher name<input className="input" value={cfg.teacher} onChange={(e) => saveCfg({ teacher: e.target.value })} /></label>
          <label className="field">Course<input className="input" value={cfg.course} onChange={(e) => saveCfg({ course: e.target.value })} /></label>
          <label className="field">Room name (students pick it when they join)<input className="input" value={cfg.room ?? ""} placeholder={st().session?.defaultRoom} onChange={(e) => saveCfg({ room: e.target.value })} /></label>
          <label className="field">Student computer admin password (needed to change settings or leave the class on a student PC)
            <input className="input" value={cfg.studentAdmin ?? ""} onChange={(e) => saveCfg({ studentAdmin: e.target.value })} /></label>
          <div className="muted small">Sent to every student computer when it connects. Leave it empty to stop sending it.</div>
          <label className="field">Folder for submitted files
            <div className="row"><input className="input grow" value={s.submitDir ?? ""} placeholder="Documents\LanLab\Submitted" onChange={(e) => up("submitDir", e.target.value)} />
              <button className="btn ghost" onClick={() => invoke("set_upload_dir", { kind: "Submitted", dir: s.submitDir ?? "" }).then(() => toast("Saved"))}>Use</button></div></label>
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
    setRes(await invoke<Latest>("update_check", { url }).catch((e) => `Check failed: ${e}`));
    setBusy("");
  };
  const download = async () => {
    setBusy("download");
    await invoke<{ version: string; dir: string }>("update_download", { url })
      .then((r) => toast(`Student updates ${r.version} saved to ${r.dir} — use Tools → Update students`), toastErr);
    setBusy("");
  };
  const teacherFile = typeof res === "object" && res ? res.files[navigator.userAgent.includes("Windows") ? "teacher-windows" : "teacher-linux"] : "";
  return (
    <div className="col">
      <label className="field">Update address<input className="input" value={s.updateUrl ?? ""} placeholder={UPDATE_URL} onChange={(e) => saveCfg({ settings: { ...st().cfg!.settings, updateUrl: e.target.value.trim() } })} /></label>
      <div className="row">
        <button className="btn" disabled={!!busy} onClick={check}>{busy === "check" ? "Checking…" : "Check now"}</button>
        <button className="btn ghost" disabled={!!busy} onClick={download}>{busy === "download" ? "Downloading…" : "Download student updates"}</button>
      </div>
      {typeof res === "string" && <div style={{ color: "var(--bad)" }}>{res}</div>}
      {res && typeof res === "object" && (newer(res.version, res.current)
        ? <div className="row"><b>Update available: {res.version}</b><span className="muted">(you have {res.current})</span>
            {teacherFile && <button className="btn sm ghost" onClick={() => invoke("open_path", { path: teacherFile }).catch(toastErr)}>Download teacher update</button>}</div>
        : <div>LanLab is up to date ({res.current}; latest {res.version}).</div>)}
      {res && typeof res === "object" && res.notes && <div className="muted small" style={{ whiteSpace: "pre-wrap" }}>{res.notes}</div>}
      <div className="muted small">“Download student updates” saves the signed student installers into Documents\LanLab\Updates. Then use Tools → Update students to install them on older student computers over the network; students only install packages signed by the LanLab vendor.</div>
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
        toast("Accounts saved");
      }, toastErr);
  return (
    <div className="col">
      <table className="grid">
        <thead><tr><th>User</th><th>Description</th><th>Administrator</th><th>Disabled</th><th /></tr></thead>
        <tbody>{list.map((a, i) => (
          <tr key={i}>
            <td><input className="input" value={a.name} onChange={(e) => up(i, { name: e.target.value })} /></td>
            <td><input className="input" value={a.desc} onChange={(e) => up(i, { desc: e.target.value })} /></td>
            <td><input type="checkbox" checked={a.perms === "*"} onChange={(e) => up(i, { perms: e.target.checked ? "*" : TOOLS.map((t) => t.id) })} /></td>
            <td><input type="checkbox" checked={a.disabled} onChange={(e) => up(i, { disabled: e.target.checked })} /></td>
            <td className="row"><button className="btn sm ghost" onClick={async () => { const p = await prompt("Set password", { label: `New password for ${a.name}`, password: true }); if (p != null) up(i, { password: p }); }}>{a.password != null ? "Password ✓" : "Password"}</button>
              <button className="btn sm ghost" onClick={() => setList(list.filter((_, j) => j !== i))}><Trash size={12} /></button></td>
          </tr>
        ))}</tbody>
      </table>
      {list.some((a) => a.perms !== "*") && (
        <fieldset><legend>Tools allowed for non-administrators</legend>
          {list.map((a, i) => a.perms !== "*" && (
            <div key={i}><b>{a.name}</b>
              <div style={{ columns: 3 }}>{TOOLS.filter((t) => t.id !== "stop").map((t) => {
                const p = a.perms as string[];
                return <label key={t.id} className="check"><input type="checkbox" checked={p.includes(t.id)} onChange={(e) => up(i, { perms: e.target.checked ? [...p, t.id] : p.filter((x) => x !== t.id) })} />{t.label}</label>;
              })}</div></div>
          ))}
        </fieldset>
      )}
      <div className="row"><button className="btn ghost" onClick={() => setList([...list, { name: "teacher" + (list.length + 1), desc: "", perms: TOOLS.map((t) => t.id), disabled: false, password: "" }])}><Plus size={14} />Add account</button>
        <span className="spacer" /><button className="btn" onClick={save}>Save accounts</button></div>
    </div>
  );
}
