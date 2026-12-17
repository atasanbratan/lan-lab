import { useEffect, useState } from "react";
import { BarChart3, CheckCheck, FileSearch, FolderOpen, Pause, PencilRuler, Printer, RefreshCw, Save, Square, ListChecks, ClipboardList } from "lucide-react";
import { Dialog, fmtTime, prompt, toast, toastErr, useInterval } from "../../shared/ui";
import { invoke, pickFile } from "../../shared/tauri";
import { answerText, letter, QTYPES } from "../../shared/exam";
import { closeDialog, displayName, openDialog, S, st, targets } from "../state";
import { beginExam, continuePending, displayAnswers, ER, loadExamFile, printPaper, recollect, saveResults, stopExam, suspendExam, wireExam } from "../examRun";
import { questionStats, scoreBands } from "../logic/examStats.ts";
import { chooseMedia } from "./media";

export const openEditor = () =>
  invoke("open_window", { o: { label: "editor", url: "editor.html", title: "Exam Editor", width: 1360, height: 860 } }).catch(toastErr);

export function ExamPanel() {
  useEffect(wireExam, []);
  const status = ER.use((s) => s.status);
  const subs = ER.use((s) => s.subs);
  const assigned = ER.use((s) => s.assigned);
  const endsAt = ER.use((s) => s.endsAt);
  const [, tick] = useState(0);
  useInterval(() => tick((n) => n + 1), status === "running" ? 1000 : null);
  const F = (icon: React.ReactNode, label: string, run: () => void, disabled = false) => (
    <button className="fbtn" onClick={run} disabled={disabled} style={disabled ? { opacity: 0.45 } : undefined}>{icon}<span>{label}</span></button>
  );
  const has = Object.keys(subs).length > 0;
  const firstExam = () => ER.get().slots.find((x) => x.exam)?.exam;
  return (
    <>
      <div className="fgrid">
        {F(<PencilRuler size={26} />, "Edit exam paper", openEditor)}
        {F(<ClipboardList size={26} />, "Exam", () => openDialog("examInfo"), status === "running")}
        {F(<FileSearch size={26} />, "Answer analysis", () => openDialog("answerAnalysis"))}
        {F(<BarChart3 size={26} />, "Score analysis", () => openDialog("scoreAnalysis"), !has)}
        {F(<ListChecks size={26} />, "Question analysis", () => openDialog("questionAnalysis"), !has)}
        {F(<CheckCheck size={26} />, "Display answer", displayAnswers, status !== "done")}
        {F(<Save size={26} />, "Save exam", saveResults, !has)}
        {F(<Printer size={26} />, "Print exam paper", () => { const e = firstExam(); e ? printPaper(e) : toast("Load a paper in Exam first", true); })}
        {F(<RefreshCw size={26} />, "Re-collect exam paper", recollect, status === "idle")}
      </div>
      {status !== "idle" && (
        <div className="card">
          <h4>{status === "running" ? "Exam in progress" : status === "suspended" ? "Exam suspended" : "Exam finished"}</h4>
          <div className="row"><span className="muted">Submitted</span><b>{Object.values(subs).filter((x) => x.final).length} / {Object.keys(assigned).length}</b>
            {status === "running" && endsAt > 0 && <><span className="spacer" /><span className="muted">Time left</span><b className="time">{fmtTime(Math.max(0, (endsAt - Date.now()) / 1000))}</b></>}</div>
          {status === "running" && (
            <div className="row">
              <button className="btn ghost grow" onClick={async () => { const n = await prompt("Suspend exam", { label: "Reason (saved with the exam so you can continue later)" }); if (n != null) suspendExam(n); }}><Pause size={14} />Suspend</button>
              <button className="btn danger grow" onClick={stopExam}><Square size={14} />Stop exam</button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export function ExamInfoDialog() {
  const [tab, setTab] = useState(0);
  const slots = ER.use((s) => s.slots);
  const media = ER.use((s) => s.media);
  const limit = ER.use((s) => s.limit);
  const minSubmit = ER.use((s) => s.minSubmit);
  const students = S.use((s) => s.students);
  const setSlot = (i: number, p: Partial<(typeof slots)[0]>) => ER.set({ slots: slots.map((x, j) => (j === i ? { ...x, ...p } : { ...x, ids: p.ids ? x.ids.filter((id) => !p.ids!.includes(id)) : x.ids })) });
  return (
    <Dialog title="Set exam information" onClose={closeDialog} width={560}
      footer={<>
        <button className="btn ghost" onClick={() => { closeDialog(); continuePending(); }}>Continue pending exam</button>
        <span className="spacer" />
        <button className="btn ghost" onClick={closeDialog}>Cancel</button>
        <button className="btn" onClick={() => { closeDialog(); wireExam(); beginExam(); }}>Exam begins</button>
      </>}>
      <div className="tabs">{["Exam papers", "Media file", "Exam duration"].map((t, i) => <button key={t} className={tab === i ? "on" : ""} onClick={() => setTab(i)}>{t}</button>)}</div>
      {tab === 0 && slots.map((s, i) => (
        <fieldset key={i}>
          <legend>Paper {letter(i)}</legend>
          <div className="row">
            <input className="input grow" readOnly value={s.exam ? `${s.exam.title || "(untitled)"} — ${s.path}` : ""} placeholder="No paper" />
            <button className="btn" onClick={async () => {
              const p = await pickFile([{ name: "Exam paper", extensions: ["lexam", "json"] }]);
              if (p) loadExamFile(p).then((exam) => setSlot(i, { path: p, exam }), toastErr);
            }}><FolderOpen size={14} />Browse</button>
          </div>
          <div className="row">
            <button className="btn ghost sm" disabled={!s.exam} onClick={() => printPaper(s.exam!)}>Preview</button>
            <button className="btn ghost sm" disabled={!s.exam} onClick={() => setSlot(i, { path: "", exam: null, ids: [] })}>Clear</button>
            <button className="btn ghost sm" disabled={!s.exam} onClick={() => setSlot(i, { ids: targets(true) })}>Specify students (selected)</button>
            <span className="muted small ellipsis">{s.ids.length ? s.ids.map((id) => (students[id] ? displayName(students[id]) : id)).join(", ") : i === 0 ? "Everyone not given another paper" : ""}</span>
          </div>
        </fieldset>
      ))}
      {tab === 1 && (
        <div className="col">
          <div className="muted">A listening file that plays on every student's computer during the exam.</div>
          <div className="row"><input className="input grow" readOnly value={media?.file.name ?? ""} placeholder="No media file" />
            <button className="btn" onClick={async () => { const f = await chooseMedia(); if (f) ER.set({ media: { file: f, at: media?.at ?? 0 } }); }}>Browse</button>
            <button className="btn ghost" onClick={() => ER.set({ media: null })}>Clear</button></div>
          <label className="row">Start playing <input className="input" style={{ width: 80 }} type="number" min={0} value={media?.at ?? 0} disabled={!media} onChange={(e) => media && ER.set({ media: { ...media, at: Math.max(0, +e.target.value) } })} /> minutes after the exam begins</label>
        </div>
      )}
      {tab === 2 && (
        <div className="col">
          <label className="check"><input type="radio" checked={limit === 0} onChange={() => ER.set({ limit: 0 })} />No time limit (you stop the exam)</label>
          <label className="check"><input type="radio" checked={limit > 0} onChange={() => ER.set({ limit: 45 })} />Time limit</label>
          {limit > 0 && <label className="row" style={{ paddingLeft: 24 }}>Duration <input className="input" style={{ width: 80 }} type="number" min={1} value={limit} onChange={(e) => ER.set({ limit: Math.max(1, +e.target.value) })} /> minutes — the exam ends and is collected automatically</label>}
          <label className="row">Allow handing in after <input className="input" style={{ width: 80 }} type="number" min={0} value={minSubmit} onChange={(e) => ER.set({ minSubmit: Math.max(0, +e.target.value) })} /> minutes</label>
        </div>
      )}
    </Dialog>
  );
}

export function ScoreAnalysisDialog() {
  const subs = Object.values(ER.get().subs);
  const bands = scoreBands(subs);
  const max = Math.max(1, ...bands.map((b) => b.n));
  const scores = subs.map((s) => s.graded.score);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  return (
    <Dialog title="Score analysis" onClose={closeDialog} width={520}>
      <div className="row"><span className="chip">Students {scores.length}</span><span className="chip">Average {avg.toFixed(1)}</span><span className="chip">Highest {Math.max(0, ...scores)}</span><span className="chip">Lowest {scores.length ? Math.min(...scores) : 0}</span></div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 14, height: 220, padding: "10px 4px", borderBottom: "1px solid var(--line)" }}>
        {bands.map((b) => (
          <div key={b.label} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, height: "100%", justifyContent: "flex-end" }}>
            <b>{b.n}</b>
            <div style={{ width: "100%", height: `${(b.n / max) * 85}%`, minHeight: 2, background: "var(--blue-500)", borderRadius: "6px 6px 0 0" }} />
          </div>
        ))}
      </div>
      <div className="row">{bands.map((b) => <span key={b.label} className="grow muted small" style={{ textAlign: "center" }}>{b.label}%</span>)}</div>
    </Dialog>
  );
}

export function QuestionAnalysisDialog() {
  const slots = ER.get().slots;
  const [slot, setSlot] = useState(Math.max(0, slots.findIndex((x) => x.exam)));
  const exam = slots[slot]?.exam;
  const rows = exam ? questionStats(exam, Object.values(ER.get().subs).filter((x) => x.slot === slot)) : [];
  return (
    <Dialog title="Question analysis" onClose={closeDialog} width={760} height="80vh">
      <div className="row">Paper <select className="input" value={slot} onChange={(e) => setSlot(+e.target.value)}>{slots.map((x, i) => x.exam && <option key={i} value={i}>{letter(i)} — {x.exam.title}</option>)}</select></div>
      <table className="grid">
        <thead><tr><th>#</th><th>Question</th><th>Type</th><th>Answers per option</th><th>Correct</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.n}><td>{r.n}</td><td className="ellipsis" style={{ maxWidth: 260 }}>{r.q.text}</td><td>{QTYPES.find((t) => t.id === r.q.type)?.label}</td>
            <td>{["choice", "wrong", "picture"].includes(r.q.type) ? r.options.map((n, k) => <span key={k} className="chip" style={{ marginRight: 4, background: r.q.answer.includes(k) ? "#dcfce7" : undefined }}>{letter(k)}: {n}</span>) : <span className="muted">{answerText(r.q)}</span>}</td>
            <td>{QTYPES.find((t) => t.id === r.q.type)?.objective ? `${r.right} / ${r.total}` : "manual"}</td></tr>
        ))}</tbody>
      </table>
    </Dialog>
  );
}

/** Load a saved results file and browse one student's answers. */
export function AnswerAnalysisDialog() {
  const [data, setData] = useState<any>(null);
  const [path, setPath] = useState("");
  const [i, setI] = useState(0);
  const r = data?.results?.[i];
  return (
    <Dialog title="Answer analysis" onClose={closeDialog} width={640}>
      <div className="row">
        <span className="muted">Please load student answers:</span>
        <input className="input grow" readOnly value={path} />
        <button className="btn" onClick={async () => {
          const p = await pickFile([{ name: "Saved answers", extensions: ["json"] }]);
          if (!p) return;
          try {
            setData(JSON.parse(await invoke<string>("read_text", { path: p })));
            setPath(p);
            setI(0);
          } catch (e) { toastErr(e); }
        }}>Browse</button>
      </div>
      {data && (
        <div className="row" style={{ alignItems: "stretch" }}>
          <div className="list" style={{ width: 200, maxHeight: 340 }}>
            {data.results.map((x: any, k: number) => <div key={k} className={"item" + (k === i ? " sel" : "")} onClick={() => setI(k)}><span className="ellipsis grow">{x.name}</span><b>{x.graded.score}</b></div>)}
          </div>
          {r && (
            <fieldset className="grow">
              <legend>Brief information</legend>
              <div className="col small">
                <div>Name: <b>{r.name}</b></div><div>Student ID: {r.sid || "—"}</div><div>IP address: {r.ip}</div>
                <div>MAC address: {(r.macs ?? []).join(", ")}</div><div>Computer name: {r.host}</div><div>User name: {r.user}</div>
                <div>Paper {r.paper} · Score <b>{r.graded.score}</b> / {r.graded.max}</div>
                <hr className="sep" />
                {Object.entries(r.answers).map(([q, a]) => <div key={q} className="ellipsis">• {Array.isArray(a) ? (a as any[]).join(", ") : String(a)}</div>)}
              </div>
            </fieldset>
          )}
        </div>
      )}
      {!data && <div className="muted small">Open the “.answers.json” file written by Save exam. {st().cfg ? "" : ""}</div>}
    </Dialog>
  );
}
