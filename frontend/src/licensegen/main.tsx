import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Copy, FileDown, FilePlus, FolderOpen, KeyRound, RotateCcw, Search } from "lucide-react";
import "../shared/styles.css";
import "./licensegen.css";
import { invoke, pickFile, pickSave } from "../shared/tauri";
import { prompt, Prompts, toast, toastErr, Toasts } from "../shared/ui";
import { lang, LANG_NAMES, LANGS, setLang, useLang } from "../shared/i18n";
import { t } from "../shared/i18n";

type KeyInfo = { path: string; public: string };
type Rec = { issued: string; id: string; customer: string; machine: string; students: number; expires: string | null; notes: string; file: string };
type Form = { customer: string; machine: string; students: string; never: boolean; expires: string; notes: string };

const KEY_FILTER = () => [{ name: t("lg.keyFilter"), extensions: ["key"] }];
const LAST = "lanlab.licensegen.lastKey";
const EMPTY: Form = { customer: "", machine: "", students: "30", never: true, expires: "", notes: "" };

function formError(f: Form): string | null {
  if (!f.customer.trim()) return t("lg.errCustomer");
  if (!/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/.test(f.machine.trim().toUpperCase())) return t("lg.errMachine");
  if (!/^\d+$/.test(f.students) || +f.students < 1) return t("lg.errStudents");
  if (!f.never && !/^\d{4}-\d{2}-\d{2}$/.test(f.expires)) return t("lg.errExpiry");
  return null;
}

async function passphrase(confirmTwice: boolean): Promise<string | null> {
  const p = await prompt(t("lg.pass"), { password: true, label: confirmTwice ? t("lg.passHint") : undefined });
  if (!p || !confirmTwice) return p;
  const again = await prompt(t("lg.repeat"), { password: true });
  if (again === null) return null;
  if (again !== p) {
    toast(t("lg.mismatch"), true);
    return null;
  }
  return p;
}

function Start({ onKey }: { onKey: (k: KeyInfo) => void }) {
  const done = (k: KeyInfo) => {
    localStorage.setItem(LAST, k.path);
    onKey(k);
  };
  const create = async () => {
    const path = await pickSave("vendor.key", KEY_FILTER());
    if (!path) return;
    const pass = await passphrase(true);
    if (pass) invoke<KeyInfo>("key_create", { path, passphrase: pass }).then(done, toastErr);
  };
  const open = async (path: string | null) => {
    if (!path) return;
    const pass = await passphrase(false);
    if (pass) invoke<KeyInfo>("key_open", { path, passphrase: pass }).then(done, toastErr);
  };
  const last = localStorage.getItem(LAST);
  return (
    <div className="lg-start">
      <div className="card">
        <b style={{ fontSize: 16 }}>{t("lg.signKey")}</b>
        <div className="muted">{t("lg.keyHint")}</div>
        <button className="btn" onClick={create}><KeyRound size={15} />{t("lg.create")}</button>
        <button className="btn ghost" onClick={async () => open(await pickFile(KEY_FILTER(), t("lg.openKeyTitle")))}><FolderOpen size={15} />{t("lg.open")}</button>
        {last && <button className="btn ghost" onClick={() => open(last)} title={last}><FolderOpen size={15} /><span className="ellipsis">{t("lg.openLast", { path: last })}</span></button>}
      </div>
    </div>
  );
}

function Manager({ k }: { k: KeyInfo }) {
  const [list, setList] = useState<Rec[]>([]);
  const [f, setF] = useState<Form>(EMPTY);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const up = (x: Partial<Form>) => setF((o) => ({ ...o, ...x }));
  useEffect(() => {
    invoke<Rec[]>("licenses_list").then(setList, toastErr);
  }, [k.path]);
  const err = formError(f);
  const create = async () => {
    if (err) return;
    const safe = f.customer.trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "license";
    const path = await pickSave(`${safe}.lic`, [{ name: t("lic.filter"), extensions: ["lic"] }]);
    if (!path) return;
    setBusy(true);
    const form = { customer: f.customer, machine: f.machine, students: +f.students, expires: f.never ? null : f.expires, notes: f.notes };
    invoke<Rec>("license_create", { form, path })
      .then((r) => {
        setList((l) => [...l, r]);
        setF(EMPTY);
        toast(t("lg.saved", { id: r.id }));
      }, toastErr)
      .finally(() => setBusy(false));
  };
  const reissue = (r: Rec) => setF({ customer: r.customer, machine: r.machine, students: String(r.students), never: !r.expires, expires: r.expires ?? "", notes: r.notes });
  const exportCsv = async () => {
    const path = await pickSave("licenses.csv", [{ name: "CSV", extensions: ["csv"] }]);
    if (path) invoke("licenses_csv", { path }).then(() => toast(t("rc.exported")), toastErr);
  };
  const needle = q.trim().toLowerCase();
  const shown = list.filter((r) => !needle || [r.id, r.customer, r.machine, r.notes, r.issued, r.expires ?? t("lic.never")].some((s) => s.toLowerCase().includes(needle))).reverse();
  return (
    <>
      <div className="lg-key">
        <span className="muted">{t("lg.public")}</span>
        <span className="kbd ellipsis">{k.public}</span>
        <button className="btn sm ghost" onClick={() => navigator.clipboard.writeText(k.public).then(() => toast(t("lg.copied")), toastErr)}><Copy size={13} />{t("lic.copy")}</button>
        <span className="muted small">{t("lg.pubHint")}</span>
      </div>
      <div className="lg-main">
        <div className="lg-form">
          <b>{t("lg.new")}</b>
          <label className="field">{t("lic.customer")}<input className="input" value={f.customer} onChange={(e) => up({ customer: e.target.value })} placeholder={t("lg.schoolPh")} /></label>
          <label className="field">{t("lic.machine")}<input className="input" value={f.machine} onChange={(e) => up({ machine: e.target.value.toUpperCase() })} placeholder="XXXX-XXXX-XXXX-XXXX" spellCheck={false} /></label>
          <label className="field">{t("set.students")}<input className="input" type="number" min={1} value={f.students} onChange={(e) => up({ students: e.target.value })} /></label>
          <label className="field">{t("lic.expires")}
            <div className="row">
              <input className="input grow" type="date" disabled={f.never} value={f.expires} onChange={(e) => up({ expires: e.target.value })} />
              <label className="check row"><input type="checkbox" checked={f.never} onChange={(e) => up({ never: e.target.checked })} />{t("lg.never")}</label>
            </div>
          </label>
          <label className="field">{t("lg.notes")}<textarea className="input" rows={3} style={{ height: "auto", padding: 8 }} value={f.notes} onChange={(e) => up({ notes: e.target.value })} /></label>
          {err && (f.customer || f.machine) && <div className="lg-err">{err}</div>}
          <div className="row">
            <button className="btn grow" disabled={!!err || busy} onClick={create}><FilePlus size={15} />{t("lg.createLic")}</button>
            <button className="btn ghost" onClick={() => setF(EMPTY)}>{t("dl.clear")}</button>
          </div>
        </div>
        <div className="lg-list">
          <div className="row">
            <Search size={15} className="muted" />
            <input className="input grow" placeholder={t("lg.searchPh")} value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn ghost" disabled={!list.length} onClick={exportCsv}><FileDown size={15} />{t("lg.exportCsv")}</button>
          </div>
          <div className="list grow">
            <table className="grid">
              <thead><tr><th>{t("lg.date")}</th><th>ID</th><th>{t("lic.customer")}</th><th>{t("st.computer")}</th><th>{t("set.students")}</th><th>{t("lic.expires")}</th><th>{t("lg.notes")}</th><th /></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} title={r.file}>
                    <td>{r.issued}</td><td>{r.id}</td><td>{r.customer}</td><td className="kbd">{r.machine}</td><td>{r.students}</td><td>{r.expires ?? t("lic.never")}</td>
                    <td className="ellipsis" style={{ maxWidth: 220 }}>{r.notes}</td>
                    <td><button className="btn sm ghost" title={t("lg.prefill")} onClick={() => reissue(r)}><RotateCcw size={12} />{t("lg.reissue")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!shown.length && <div className="muted" style={{ padding: 16 }}>{list.length ? t("lg.noMatch") : t("lg.none")}</div>}
          </div>
          <div className="muted small">{t("lg.count", { n: list.length })}</div>
        </div>
      </div>
    </>
  );
}

function App() {
  useLang();
  const [k, setK] = useState<KeyInfo | null>(null);
  return (
    <div className="lg">
      <div className="lg-bar">
        <KeyRound size={18} /><b>LanLab License Manager</b>
        <span className="spacer" />
        <select className="input" style={{ width: "auto" }} value={lang()} onChange={(e) => setLang(e.target.value)} aria-label={t("set.lang")}>
          {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
        </select>
        {k && <><span className="small ellipsis" style={{ maxWidth: 420 }} title={k.path}>{k.path}</span><button className="btn sm ghost" onClick={() => setK(null)}>{t("lg.closeKey")}</button></>}
      </div>
      {k ? <Manager k={k} /> : <Start onKey={setK} />}
      <Prompts />
      <Toasts />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
