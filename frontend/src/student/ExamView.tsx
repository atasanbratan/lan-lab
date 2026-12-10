import { useEffect, useRef, useState } from "react";
import { Circle, Send, Square } from "lucide-react";
import { invoke } from "../shared/tauri";
import { Answers, letter, Paper, PaperQ } from "../shared/exam";
import { confirm, fmtTime, toast, useInterval } from "../shared/ui";
import { abs, Msg, S, set, toTeacher } from "./state";

const Att = ({ list }: { list: { name: string; url: string }[] }) => (
  <>{list.map((a) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(a.name) ? <img key={a.url} className="att-img" alt={a.name} src={abs(a.url)} />
    : /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(a.name) ? <audio key={a.url} controls src={abs(a.url)} />
    : /\.(mp4|webm|m4v|mov)$/i.test(a.name) ? <video key={a.url} controls src={abs(a.url)} style={{ maxWidth: "100%", maxHeight: 280 }} />
    : <a key={a.url} href={abs(a.url)} target="_blank">{a.name}</a>)}</>
);

function OralAnswer({ q, done, onDone, disabled }: { q: PaperQ; done: boolean; onDone: () => void; disabled: boolean }) {
  const [rec, setRec] = useState<string | null>(null);
  const start = async () => setRec(await invoke<string>("rec_start", { name: `exam-q${q.n}-${Date.now()}.wav` }).catch((e) => (toast(String(e), true), null)));
  const stop = async () => {
    await invoke("rec_stop");
    const p = rec;
    setRec(null);
    if (p) invoke("upload", { path: p, kind: "ExamOral", meta: { q: q.id } }).then(onDone, (e) => toast(String(e), true));
  };
  return (
    <div className="row">
      {rec ? <button className="btn danger" onClick={stop}><Square size={14} />Stop and hand in recording</button>
        : <button className="btn" disabled={disabled} onClick={start}><Circle size={14} />{done ? "Record again" : "Record answer"}</button>}
      {done && !rec && <span className="chip">✓ recording handed in</span>}
    </div>
  );
}

function Question({ q, a, set: put, ro, correct }: { q: PaperQ; a: unknown; set: (v: unknown) => void; ro: boolean; correct?: string }) {
  const sel = (a as number[]) ?? [];
  const pick = (i: number) => put(q.multi ? (sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i]) : [i]);
  return (
    <div className="q">
      {q.group && <div className="qgroup"><b>{q.group.title}</b><div>{q.group.text}</div><Att list={q.group.attach} /></div>}
      <div className="qtext"><b>{q.n}.</b> {q.text} <span className="muted small">({q.score} pts{q.multi ? ", choose all that apply" : ""}{q.type === "wrong" ? ", choose the wrong one" : ""})</span></div>
      <Att list={q.attach} />
      {["choice", "wrong", "picture"].includes(q.type) && (
        <div className={q.type === "picture" ? "opts pics" : "opts"}>
          {q.options.map((o, i) => (
            <label key={i} className={"opt" + (sel.includes(i) ? " on" : "")}>
              <input type={q.multi ? "checkbox" : "radio"} disabled={ro} checked={sel.includes(i)} onChange={() => pick(i)} />
              <b>{letter(i)}</b>{q.type === "picture" ? (o ? <img alt={letter(i)} src={abs(o)} /> : null) : <span>{o}</span>}
            </label>
          ))}
        </div>
      )}
      {q.type === "fill" && (
        <div className="row wrap">{Array.from({ length: q.blanks }, (_, i) => (
          <input key={i} className="input" style={{ width: 180 }} disabled={ro} placeholder={`Blank ${i + 1}`} value={((a as string[]) ?? [])[i] ?? ""}
            onChange={(e) => { const v = [...((a as string[]) ?? [])]; v[i] = e.target.value; put(v); }} />
        ))}</div>
      )}
      {q.type === "match" && (
        <div className="col">{q.left.map((l, i) => (
          <div key={i} className="row"><span style={{ minWidth: 160 }}>{l}</span>→
            <select className="input" disabled={ro} value={((a as string[]) ?? [])[i] ?? ""} onChange={(e) => { const v = [...((a as string[]) ?? [])]; v[i] = e.target.value; put(v); }}>
              <option value="">—</option>{q.right.map((r) => <option key={r} value={r}>{r}</option>)}
            </select></div>
        ))}</div>
      )}
      {(q.type === "essay" || q.type === "subjective") && <textarea className="input" rows={q.type === "essay" ? 8 : 4} disabled={ro} value={(a as string) ?? ""} onChange={(e) => put(e.target.value)} />}
      {correct != null && <div className="answer">Answer: {correct}</div>}
    </div>
  );
}

export function ExamView({ v }: { v: Msg }) {
  const paper: Paper = v.paper;
  const ev = S.use((s) => s.examEvent);
  const [answers, setAnswers] = useState<Answers>(v.answers ?? {});
  const [oral, setOral] = useState<Record<string, boolean>>({});
  const [state, setState] = useState<"open" | "handed" | "closed" | "suspended">(v.review ? "closed" : "open");
  const [now, setNow] = useState(Date.now());
  const [media, setMedia] = useState<string | null>(null);
  const dirty = useRef(false);
  const ro = state !== "open";
  useInterval(() => setNow(Date.now()), 1000);
  const submit = (final: boolean) => {
    toTeacher({ t: "exam_submit", answers, final });
    dirty.current = false;
  };
  // autosave so a crash or suspend loses nothing
  useInterval(() => dirty.current && state === "open" && submit(false), 15000);
  useEffect(() => {
    if (!ev) return;
    if (ev.t === "exam_media") setMedia(ev.url);
    if (ev.t === "exam_stop" && state === "open") { submit(true); setState("closed"); }
    if (ev.t === "exam_suspend") { submit(false); setState("suspended"); }
    if (ev.t === "exam_recollect") submit(state !== "open");
  }, [ev]);
  const put = (id: string) => (val: unknown) => {
    setAnswers((x) => ({ ...x, [id]: val }));
    dirty.current = true;
  };
  const left = v.endsAt ? Math.max(0, (v.endsAt - now) / 1000) : null;
  const canHand = !v.minSubmitAt || now >= v.minSubmitAt;
  const hand = async () => {
    const missing = paper.questions.filter((q) => q.type !== "oral" && (answers[q.id] == null || answers[q.id] === "" || (Array.isArray(answers[q.id]) && !(answers[q.id] as unknown[]).length))).length;
    if (!(await confirm("Hand in", missing ? `${missing} question(s) are unanswered. Hand in anyway?` : "Hand in your exam? You cannot change it afterwards."))) return;
    submit(true);
    setState("handed");
  };
  const per = v.graded?.per ?? {};
  return (
    <div className="s-exam">
      <div className="s-title">
        <b className="grow ellipsis">{v.title || paper.title}{v.slot ? ` — paper ${v.slot}` : ""}</b>
        {v.review && v.graded && <span className="chip">Score {v.graded.score} / {v.graded.max}</span>}
        {left != null && state === "open" && <span className={"time big" + (left < 60 ? " warn" : "")}>{fmtTime(left)}</span>}
        {state === "open" && <button className="btn" disabled={!canHand} title={canHand ? "" : "Not yet allowed"} onClick={hand}><Send size={14} />Hand in</button>}
        {(state === "closed" || v.review) && <button className="btn ghost" onClick={() => set({ view: { v: "none" } })}>Close</button>}
      </div>
      {state === "handed" && <div className="s-banner">Handed in — wait for your teacher.</div>}
      {state === "suspended" && <div className="s-banner">The exam is paused by your teacher.{ev?.note ? ` (${ev.note})` : ""}</div>}
      {state === "closed" && !v.review && <div className="s-banner">The exam has ended. Your answers were collected.</div>}
      {media && <audio src={abs(media)} autoPlay controls={false} />}
      <div className="paper">
        <Att list={paper.attach} />
        {paper.questions.map((q) => (
          <div key={q.id} className={v.review && per[q.id] != null ? (per[q.id] >= q.score ? "graded ok" : "graded bad") : ""}>
            <Question q={q} a={answers[q.id]} set={put(q.id)} ro={ro} correct={v.review ? q.answerText : undefined} />
            {q.type === "oral" && !v.review && <OralAnswer q={q} done={!!oral[q.id]} disabled={ro} onDone={() => setOral((o) => ({ ...o, [q.id]: true }))} />}
          </div>
        ))}
      </div>
    </div>
  );
}
