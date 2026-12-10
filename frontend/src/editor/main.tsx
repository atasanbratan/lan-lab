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

const FILTER = [{ name: "LanLab exam", extensions: ["lexam"] }];

function App() {
  const [exam, setExam] = useState<Exam>(newExam);
  const [path, setPath] = useState<string | null>(null);
  const [cur, setCur] = useState(0);
  const [dirty, setDirty] = useState(false);
  const q = exam.questions[cur];
  useEffect(() => {
    document.title = `Exam Editor — ${path ? baseName(path) : "untitled"}${dirty ? " *" : ""}`;
  }, [path, dirty]);

  const edit = (e: Exam) => { setExam(e); setDirty(true); };
  const upQ = (p: Partial<Question>) => edit({ ...exam, questions: exam.questions.map((x, i) => (i === cur ? { ...x, ...p } : x)) });
  const go = (i: number) => setCur(Math.max(0, Math.min(exam.questions.length - 1, i)));
  const guard = async () => !dirty || (await confirm("Unsaved changes", "Discard the changes to this exam?"));

  const save = async (as = false) => {
    let p = path;
    if (!p || as) p = await pickSave(`${exam.title || "exam"}.lexam`, FILTER);
    if (!p) return;
    if (!/\.lexam$/i.test(p)) p += ".lexam";
    await invoke("write_text", { path: p, text: JSON.stringify(exam, null, 1) }).then(() => { setPath(p); setDirty(false); toast("Saved"); }, (e) => toast(String(e), true));
  };
  const open = async () => {
    if (!(await guard())) return;
    const p = await pickFile([...FILTER, { name: "JSON", extensions: ["json"] }]);
    if (!p) return;
    try {
      const e = JSON.parse(await invoke<string>("read_text", { path: p }));
      if (!Array.isArray(e.questions)) throw new Error("not an exam file");
      setExam({ ...newExam(), ...e });
      setPath(p);
      setCur(0);
      setDirty(false);
    } catch (e) { toast(String(e), true); }
  };
  const importText = async () => {
    const p = await pickFile([{ name: "Text or Word", extensions: ["txt", "docx"] }]);
    if (!p) return;
    const qs = parseText(await invoke<string>("read_text", { path: p }).catch((e) => (toast(String(e), true), "")));
    if (!qs.length) return toast("No numbered questions found. Format: “1. Question”, “A. option”, “Answer: B”.", true);
    const base = exam.questions.length === 1 && !exam.questions[0].text ? [] : exam.questions;
    edit({ ...exam, questions: [...base, ...qs] });
    toast(`Imported ${qs.length} questions`);
  };
  const exportText = async () => {
    const p = await pickSave(`${exam.title || "exam"}.txt`, [{ name: "Text", extensions: ["txt"] }]);
    if (!p) return;
    const txt = exam.questions.map((q, i) => [`${i + 1}. ${q.text}`, ...(["choice", "wrong", "picture"].includes(q.type) ? q.options.map((o, k) => `${letter(k)}. ${o}`) : []),
      `Answer: ${["choice", "wrong", "picture"].includes(q.type) ? q.answer.map(letter).join("") : q.type === "fill" ? q.blanks.join("; ") : q.key}`].join("\r\n")).join("\r\n\r\n");
    invoke("write_text", { path: p, text: txt }).then(() => toast("Exported"), (e) => toast(String(e), true));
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
    const v = await prompt("Score settings", { label: `Total points to spread evenly over ${exam.questions.length} questions (current total ${maxScore(exam)})`, value: "100" });
    if (v && +v > 0) edit(equalScores(exam, +v));
  };
  const addGroup = async () => {
    const title = await prompt("Add question group", { label: "Group title (e.g. “Reading passage 1”)" });
    if (!title) return;
    const text = (await prompt("Group text", { label: "Shared text shown above every question in the group (optional)", multiline: true })) ?? "";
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
        {T(<FilePlus size={18} />, "New", async () => { if (await guard()) { setExam(newExam()); setPath(null); setCur(0); setDirty(false); } })}
        {T(<FolderOpen size={18} />, "Open", open)}
        {T(<Upload size={18} />, "Import exam", importText)}
        {T(<Save size={18} />, "Save", () => save())}
        {T(<SaveAll size={18} />, "Save As", () => save(true))}
        <span className="sep" />
        {T(<Scale size={18} />, "Score settings", scores)}
        {T(<Paperclip size={18} />, "Attach files", async () => { const ps = await pickFiles({ multiple: true }); if (ps.length) edit({ ...exam, attach: [...exam.attach, ...ps] }); })}
        {T(<Printer size={18} />, "Preview / Print", () => printPaper(exam))}
        {T(<Download size={18} />, "Export text", exportText)}
      </div>
      <div className="ed-head">
        <label className="field grow">Title<input className="input" value={exam.title} onChange={(e) => edit({ ...exam, title: e.target.value })} placeholder="e.g. Unit 3 listening test" /></label>
        <label className="check"><input type="checkbox" checked={exam.random} onChange={(e) => edit({ ...exam, random: e.target.checked })} />Random question order</label>
        <span className="chip">{exam.questions.length} questions · {maxScore(exam)} points</span>
      </div>
      {exam.attach.length > 0 && <div className="ed-att">Exam attachments: {exam.attach.map((a, i) => <span key={i} className="chip">{baseName(a)}<button onClick={() => edit({ ...exam, attach: exam.attach.filter((_, j) => j !== i) })}>×</button></span>)}</div>}
      <div className="ed-main">
        <div className="ed-list">
          {exam.questions.map((x, i) => (
            <div key={x.id} className={"item" + (i === cur ? " sel" : "")} onClick={() => setCur(i)}>
              <b>{i + 1}</b><span className="ellipsis grow">{x.text || <i className="muted">(empty)</i>}</span><span className="muted small">{x.score}</span>
            </div>
          ))}
          <div className="row" style={{ padding: 8 }}>
            <button className="btn sm grow" onClick={() => insert(exam.questions.length)}><Plus size={13} />New question</button>
            <button className="btn sm ghost" title="Insert before current" onClick={() => insert(cur)}><ListPlus size={13} /></button>
          </div>
        </div>
        {q && (
          <div className="ed-q">
            <div className="row wrap">
              <button className="btn icon ghost" title="Back 10" onClick={() => go(cur - 10)}><ChevronsLeft size={15} /></button>
              <button className="btn icon ghost" title="Previous" onClick={() => go(cur - 1)}><ChevronLeft size={15} /></button>
              <b>Question {cur + 1} / {exam.questions.length}</b>
              <button className="btn icon ghost" title="Next" onClick={() => go(cur + 1)}><ChevronRight size={15} /></button>
              <button className="btn icon ghost" title="Forward 10" onClick={() => go(cur + 10)}><ChevronsRight size={15} /></button>
              <span className="spacer" />
              <select className="input" value={q.type} onChange={(e) => setType(e.target.value as QType)}>{QTYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
              <label className="row">Points <input className="input" style={{ width: 70 }} type="number" min={0} value={q.score} onChange={(e) => upQ({ score: Math.max(0, +e.target.value) })} /></label>
              <button className="btn ghost sm" onClick={del}><Trash size={13} />Delete question</button>
            </div>
            <div className="row wrap">
              <button className="btn ghost sm" onClick={async () => { const ps = await pickFiles({ multiple: true }); if (ps.length) upQ({ attach: [...q.attach, ...ps] }); }}><Paperclip size={13} />Attach file to question</button>
              {q.attach.map((a, i) => <span key={i} className="chip">{baseName(a)}<button onClick={() => upQ({ attach: q.attach.filter((_, j) => j !== i) })}>×</button></span>)}
              <span className="spacer" />
              {group ? <><span className="chip">Group: {group.title}</span><button className="btn ghost sm" onClick={delGroup}>Delete question group</button></>
                : <>
                  {exam.groups.length > 0 && <select className="input" value="" onChange={(e) => upQ({ group: e.target.value || undefined })}><option value="">Put in group…</option>{exam.groups.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select>}
                  <button className="btn ghost sm" onClick={addGroup}>Add question group</button>
                </>}
            </div>
            {group && <textarea className="input" rows={3} value={group.text} onChange={(e) => edit({ ...exam, groups: exam.groups.map((g) => (g.id === group.id ? { ...g, text: e.target.value } : g)) })} placeholder="Shared group text" />}
            <label className="field">Question<textarea className="input" rows={4} value={q.text} onChange={(e) => upQ({ text: e.target.value })} autoFocus /></label>

            {isChoice && (
              <div className="col">
                <div className="small muted">{q.type === "wrong" ? "Tick the wrong statement(s) — that is what students must pick." : "Tick the correct option(s). More than one tick = multiple answers."}</div>
                {q.options.map((o, i) => (
                  <div key={i} className="row">
                    <input type="checkbox" checked={q.answer.includes(i)} onChange={(e) => upQ({ answer: e.target.checked ? [...q.answer, i].sort() : q.answer.filter((x) => x !== i) })} aria-label={`Option ${letter(i)} correct`} />
                    <b style={{ width: 16 }}>{letter(i)}</b>
                    {q.type === "picture" ? (
                      <>
                        {o ? <img className="pic" alt="" src={convertFileSrc(o)} /> : <span className="muted grow">No picture</span>}
                        <button className="btn sm ghost" onClick={async () => { const p = await pickFile([{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }]); if (p) upQ({ options: q.options.map((x, j) => (j === i ? p : x)) }); }}><Image size={13} />Choose</button>
                      </>
                    ) : <input className="input grow" value={o} onChange={(e) => upQ({ options: q.options.map((x, j) => (j === i ? e.target.value : x)) })} />}
                    <button className="btn icon ghost" title="Remove option" disabled={q.options.length <= 2} onClick={() => upQ({ options: q.options.filter((_, j) => j !== i), answer: q.answer.filter((x) => x !== i).map((x) => (x > i ? x - 1 : x)) })}><Trash size={13} /></button>
                  </div>
                ))}
                <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} disabled={q.options.length >= 8} onClick={() => upQ({ options: [...q.options, ""] })}><Plus size={13} />Add option</button>
              </div>
            )}
            {q.type === "fill" && (
              <div className="col">
                <div className="small muted">One line per blank. Accept several answers with “|”, e.g. <span className="kbd">colour|color</span>. Case and extra spaces are ignored.</div>
                {q.blanks.map((b, i) => (
                  <div key={i} className="row"><b style={{ width: 70 }}>Blank {i + 1}</b><input className="input grow" value={b} onChange={(e) => upQ({ blanks: q.blanks.map((x, j) => (j === i ? e.target.value : x)) })} />
                    <button className="btn icon ghost" disabled={q.blanks.length <= 1} onClick={() => upQ({ blanks: q.blanks.filter((_, j) => j !== i) })}><Trash size={13} /></button></div>
                ))}
                <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => upQ({ blanks: [...q.blanks, ""] })}><Plus size={13} />Add blank</button>
              </div>
            )}
            {q.type === "match" && (
              <div className="col">
                <div className="small muted">Correct pairs. Students see the right column shuffled and connect each left item to one on the right.</div>
                {q.pairs.map(([l, r], i) => (
                  <div key={i} className="row">
                    <input className="input grow" value={l} placeholder="Left" onChange={(e) => upQ({ pairs: q.pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)) })} />→
                    <input className="input grow" value={r} placeholder="Right" onChange={(e) => upQ({ pairs: q.pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)) })} />
                    <button className="btn icon ghost" disabled={q.pairs.length <= 2} onClick={() => upQ({ pairs: q.pairs.filter((_, j) => j !== i) })}><Trash size={13} /></button>
                  </div>
                ))}
                <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => upQ({ pairs: [...q.pairs, ["", ""]] })}><Plus size={13} />Add pair</button>
              </div>
            )}
            {["essay", "subjective", "oral"].includes(q.type) && (
              <label className="field">Reference answer (for you; not shown to students){q.type === "oral" ? " — students record a spoken answer" : ""}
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
