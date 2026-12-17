// Exam Editor window: build .lexam papers (JSON) used by Exam → Set exam information.
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import {
  ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Download, FilePlus, FolderOpen, Image, ListPlus, Paperclip, Plus, Printer, Save, SaveAll, Scale, Trash, Upload,
} from "lucide-react";
import "../shared/styles.css";
import "./editor.css";
import { baseName, convertFileSrc, invoke, pickFile, pickFiles, pickSave } from "../shared/tauri";
import { confirm, prompt, Prompts, toast, Toasts } from "../shared/ui";
import { equalScores, Exam, letter, maxScore, newExam, newQuestion, parseText, QGroup, QTYPES, QType, Question, uid } from "../shared/exam";
import { printPaper } from "../shared/print";
import { useLang } from "../shared/i18n";
import { t } from "../shared/i18n";

const FILTER = () => [{ name: t("ed.filter"), extensions: ["lexam"] }];

function App() {
  useLang();
  const [exam, setExam] = useState<Exam>(newExam);
  const [path, setPath] = useState<string | null>(null);
  const [cur, setCur] = useState(0);
  const [dirty, setDirty] = useState(false);
  const q = exam.questions[cur];
  useEffect(() => {
    document.title = `${t("ex.editorTitle")} — ${path ? baseName(path) : t("ed.untitled")}${dirty ? " *" : ""}`;
  }, [path, dirty]);

  const edit = (e: Exam) => { setExam(e); setDirty(true); };
  const upQ = (p: Partial<Question>) => edit({ ...exam, questions: exam.questions.map((x, i) => (i === cur ? { ...x, ...p } : x)) });
  const go = (i: number) => setCur(Math.max(0, Math.min(exam.questions.length - 1, i)));
  const guard = async () => !dirty || (await confirm(t("ed.unsaved"), t("ed.discardQ")));

  const save = async (as = false) => {
    let p = path;
    if (!p || as) p = await pickSave(`${exam.title || "exam"}.lexam`, FILTER());
    if (!p) return;
    if (!/\.lexam$/i.test(p)) p += ".lexam";
    await invoke("write_text", { path: p, text: JSON.stringify(exam, null, 1) }).then(() => { setPath(p); setDirty(false); toast(t("set.saved")); }, (e) => toast(String(e), true));
  };
  const open = async () => {
    if (!(await guard())) return;
    const p = await pickFile([...FILTER(), { name: "JSON", extensions: ["json"] }]);
    if (!p) return;
    try {
      const e = JSON.parse(await invoke<string>("read_text", { path: p }));
      if (!Array.isArray(e.questions)) throw new Error(t("er.notPaper"));
      setExam({ ...newExam(), ...e });
      setPath(p);
      setCur(0);
      setDirty(false);
    } catch (e) { toast(String(e), true); }
  };
  const importText = async () => {
    const p = await pickFile([{ name: t("ed.textWord"), extensions: ["txt", "docx"] }]);
    if (!p) return;
    const qs = parseText(await invoke<string>("read_text", { path: p }).catch((e) => (toast(String(e), true), "")));
    if (!qs.length) return toast(t("ed.noQ"), true);
    const base = exam.questions.length === 1 && !exam.questions[0].text ? [] : exam.questions;
    edit({ ...exam, questions: [...base, ...qs] });
    toast(t("ed.imported", { count: qs.length }));
  };
  const exportText = async () => {
    const p = await pickSave(`${exam.title || "exam"}.txt`, [{ name: t("ia.text"), extensions: ["txt"] }]);
    if (!p) return;
    const txt = exam.questions.map((q, i) => [`${i + 1}. ${q.text}`, ...(["choice", "wrong", "picture"].includes(q.type) ? q.options.map((o, k) => `${letter(k)}. ${o}`) : []),
      `Answer: ${["choice", "wrong", "picture"].includes(q.type) ? q.answer.map(letter).join("") : q.type === "fill" ? q.blanks.join("; ") : q.key}`].join("\r\n")).join("\r\n\r\n");
    invoke("write_text", { path: p, text: txt }).then(() => toast(t("rc.exported")), (e) => toast(String(e), true));
  };
  const insert = (at: number) => {
    const qs = [...exam.questions];
    qs.splice(at, 0, { ...newQuestion(q?.type ?? "choice"), score: q?.score ?? 0, group: q?.group });
    edit({ ...exam, questions: qs });
    setCur(at);
  };
  const del = () => {
    if (exam.questions.length <= 1) return edit({ ...exam, questions: [newQuestion()] });
    edit({ ...exam, questions: exam.questions.filter((_, i) => i !== cur) });
    go(cur - 1 < 0 ? 0 : cur >= exam.questions.length - 1 ? cur - 1 : cur);
  };
  const scores = async () => {
    const v = await prompt(t("ed.scores"), { label: t("ed.scoresLabel", { n: exam.questions.length, total: maxScore(exam) }), value: "100" });
    if (v && +v > 0) edit(equalScores(exam, +v));
  };
  const addGroup = async () => {
    const title = await prompt(t("ed.addGroup"), { label: t("ed.groupTitle") });
    if (!title) return;
    const text = (await prompt(t("ed.groupText"), { label: t("ed.groupTextLabel"), multiline: true })) ?? "";
    const g: QGroup = { id: uid(), title, text, attach: [] };
    edit({ ...exam, groups: [...exam.groups, g], questions: exam.questions.map((x, i) => (i === cur ? { ...x, group: g.id } : x)) });
  };
  const delGroup = () => q?.group && edit({ ...exam, groups: exam.groups.filter((g) => g.id !== q.group), questions: exam.questions.map((x) => (x.group === q.group ? { ...x, group: undefined } : x)) });
  const setType = (t: QType) => upQ({ type: t, answer: [], options: q.options.length >= 2 ? q.options : ["", "", "", ""] });

  const T = (icon: React.ReactNode, label: string, run: () => void) => <button onClick={run}>{icon}<span>{label}</span></button>;
  const group = exam.groups.find((g) => g.id === q?.group);
  const isChoice = q && ["choice", "wrong", "picture"].includes(q.type);
  return (
    <div className="ed">
      <div className="ed-bar">
        {T(<FilePlus size={18} />, t("grp.newBtn"), async () => { if (await guard()) { setExam(newExam()); setPath(null); setCur(0); setDirty(false); } })}
        {T(<FolderOpen size={18} />, t("dl.open"), open)}
        {T(<Upload size={18} />, t("ed.import"), importText)}
        {T(<Save size={18} />, t("dl.save"), () => save())}
        {T(<SaveAll size={18} />, t("ed.saveAs"), () => save(true))}
        <span className="sep" />
        {T(<Scale size={18} />, t("ed.scores"), scores)}
        {T(<Paperclip size={18} />, t("ed.attach"), async () => { const ps = await pickFiles({ multiple: true }); if (ps.length) edit({ ...exam, attach: [...exam.attach, ...ps] }); })}
        {T(<Printer size={18} />, t("ed.print"), () => printPaper(exam))}
        {T(<Download size={18} />, t("ed.export"), exportText)}
      </div>
      <div className="ed-head">
        <label className="field grow">{t("ed.title")}<input className="input" value={exam.title} onChange={(e) => edit({ ...exam, title: e.target.value })} placeholder={t("ed.titlePh")} /></label>
        <label className="check"><input type="checkbox" checked={exam.random} onChange={(e) => edit({ ...exam, random: e.target.checked })} />{t("ed.random")}</label>
        <span className="chip">{t("ed.count", { count: exam.questions.length })} · {t("ed.points", { count: maxScore(exam) })}</span>
      </div>
      {exam.attach.length > 0 && <div className="ed-att">{t("ed.attachments")} {exam.attach.map((a, i) => <span key={i} className="chip">{baseName(a)}<button onClick={() => edit({ ...exam, attach: exam.attach.filter((_, j) => j !== i) })}>×</button></span>)}</div>}
      <div className="ed-main">
        <div className="ed-list">
          {exam.questions.map((x, i) => (
            <div key={x.id} className={"item" + (i === cur ? " sel" : "")} onClick={() => setCur(i)}>
              <b>{i + 1}</b><span className="ellipsis grow">{x.text || <i className="muted">{t("ed.empty")}</i>}</span><span className="muted small">{x.score}</span>
            </div>
          ))}
          <div className="row" style={{ padding: 8 }}>
            <button className="btn sm grow" onClick={() => insert(exam.questions.length)}><Plus size={13} />{t("ed.newQ")}</button>
            <button className="btn sm ghost" title={t("ed.insertBefore")} onClick={() => insert(cur)}><ListPlus size={13} /></button>
          </div>
        </div>
        {q && (
          <div className="ed-q">
            <div className="row wrap">
              <button className="btn icon ghost" title={t("ed.back10")} onClick={() => go(cur - 10)}><ChevronsLeft size={15} /></button>
              <button className="btn icon ghost" title={t("ed.prev")} onClick={() => go(cur - 1)}><ChevronLeft size={15} /></button>
              <b>{t("ed.qN", { n: cur + 1, total: exam.questions.length })}</b>
              <button className="btn icon ghost" title={t("ed.next")} onClick={() => go(cur + 1)}><ChevronRight size={15} /></button>
              <button className="btn icon ghost" title={t("ed.fwd10")} onClick={() => go(cur + 10)}><ChevronsRight size={15} /></button>
              <span className="spacer" />
              <select className="input" value={q.type} onChange={(e) => setType(e.target.value as QType)}>{QTYPES.map((x) => <option key={x.id} value={x.id}>{t("qt." + x.id)}</option>)}</select>
              <label className="row">{t("er.points")} <input className="input" style={{ width: 70 }} type="number" min={0} value={q.score} onChange={(e) => upQ({ score: Math.max(0, +e.target.value) })} /></label>
              <button className="btn ghost sm" onClick={del}><Trash size={13} />{t("ed.delQ")}</button>
            </div>
            <div className="row wrap">
              <button className="btn ghost sm" onClick={async () => { const ps = await pickFiles({ multiple: true }); if (ps.length) upQ({ attach: [...q.attach, ...ps] }); }}><Paperclip size={13} />{t("ed.attachQ")}</button>
              {q.attach.map((a, i) => <span key={i} className="chip">{baseName(a)}<button onClick={() => upQ({ attach: q.attach.filter((_, j) => j !== i) })}>×</button></span>)}
              <span className="spacer" />
              {group ? <><span className="chip">{t("ed.groupIs", { title: group.title })}</span><button className="btn ghost sm" onClick={delGroup}>{t("ed.delGroup")}</button></>
                : <>
                  {exam.groups.length > 0 && <select className="input" value="" onChange={(e) => upQ({ group: e.target.value || undefined })}><option value="">{t("ed.putIn")}</option>{exam.groups.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select>}
                  <button className="btn ghost sm" onClick={addGroup}>{t("ed.addGroup")}</button>
                </>}
            </div>
            {group && <textarea className="input" rows={3} value={group.text} onChange={(e) => edit({ ...exam, groups: exam.groups.map((g) => (g.id === group.id ? { ...g, text: e.target.value } : g)) })} placeholder={t("ed.sharedPh")} />}
            <label className="field">{t("ex.question")}<textarea className="input" rows={4} value={q.text} onChange={(e) => upQ({ text: e.target.value })} autoFocus /></label>

            {isChoice && (
              <div className="col">
                <div className="small muted">{q.type === "wrong" ? t("ed.tickWrong") : t("ed.tickRight")}</div>
                {q.options.map((o, i) => (
                  <div key={i} className="row">
                    <input type="checkbox" checked={q.answer.includes(i)} onChange={(e) => upQ({ answer: e.target.checked ? [...q.answer, i].sort() : q.answer.filter((x) => x !== i) })} aria-label={t("ed.optCorrect", { l: letter(i) })} />
                    <b style={{ width: 16 }}>{letter(i)}</b>
                    {q.type === "picture" ? (
                      <>
                        {o ? <img className="pic" alt="" src={convertFileSrc(o)} /> : <span className="muted grow">{t("ed.noPic")}</span>}
                        <button className="btn sm ghost" onClick={async () => { const p = await pickFile([{ name: t("ed.images"), extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }]); if (p) upQ({ options: q.options.map((x, j) => (j === i ? p : x)) }); }}><Image size={13} />{t("ed.choose")}</button>
                      </>
                    ) : <input className="input grow" value={o} onChange={(e) => upQ({ options: q.options.map((x, j) => (j === i ? e.target.value : x)) })} />}
                    <button className="btn icon ghost" title={t("ed.removeOpt")} disabled={q.options.length <= 2} onClick={() => upQ({ options: q.options.filter((_, j) => j !== i), answer: q.answer.filter((x) => x !== i).map((x) => (x > i ? x - 1 : x)) })}><Trash size={13} /></button>
                  </div>
                ))}
                <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} disabled={q.options.length >= 8} onClick={() => upQ({ options: [...q.options, ""] })}><Plus size={13} />{t("ed.addOpt")}</button>
              </div>
            )}
            {q.type === "fill" && (
              <div className="col">
                <div className="small muted">{t("ed.blankHint1")} <span className="kbd">colour|color</span>. {t("ed.blankHint2")}</div>
                {q.blanks.map((b, i) => (
                  <div key={i} className="row"><b style={{ width: 70 }}>{t("ed.blankN", { n: i + 1 })}</b><input className="input grow" value={b} onChange={(e) => upQ({ blanks: q.blanks.map((x, j) => (j === i ? e.target.value : x)) })} />
                    <button className="btn icon ghost" disabled={q.blanks.length <= 1} onClick={() => upQ({ blanks: q.blanks.filter((_, j) => j !== i) })}><Trash size={13} /></button></div>
                ))}
                <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => upQ({ blanks: [...q.blanks, ""] })}><Plus size={13} />{t("ed.addBlank")}</button>
              </div>
            )}
            {q.type === "match" && (
              <div className="col">
                <div className="small muted">{t("ed.pairsHint")}</div>
                {q.pairs.map(([l, r], i) => (
                  <div key={i} className="row">
                    <input className="input grow" value={l} placeholder={t("ed.left")} onChange={(e) => upQ({ pairs: q.pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)) })} />→
                    <input className="input grow" value={r} placeholder={t("ed.right")} onChange={(e) => upQ({ pairs: q.pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)) })} />
                    <button className="btn icon ghost" disabled={q.pairs.length <= 2} onClick={() => upQ({ pairs: q.pairs.filter((_, j) => j !== i) })}><Trash size={13} /></button>
                  </div>
                ))}
                <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => upQ({ pairs: [...q.pairs, ["", ""]] })}><Plus size={13} />{t("ed.addPair")}</button>
              </div>
            )}
            {["essay", "subjective", "oral"].includes(q.type) && (
              <label className="field">{t("ed.ref")}{q.type === "oral" ? " " + t("ed.refOral") : ""}
                <textarea className="input" rows={4} value={q.key} onChange={(e) => upQ({ key: e.target.value })} /></label>
            )}
          </div>
        )}
      </div>
      <Prompts />
      <Toasts />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
