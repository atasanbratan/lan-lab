import { useEffect, useState } from "react";
import { BellRing, FileText, Mic, PenLine, Play, Square } from "lucide-react";
import { invoke, pickFile } from "../../shared/tauri";
import { letter, parseText } from "../../shared/exam";
import { toast, toastErr } from "../../shared/ui";
import { displayName, onlineIds, openDialog, patchStudent, S, send, setVoice, st } from "../state";
import { onStudentMsg } from "../hub";
import { t } from "../../shared/i18n";

type Kind = "buzz" | "choice" | "oral" | "write";
type Answer = { id: string; value: unknown; at: number };
/** A choice answer as a list of option indexes (anything else — old round, other kind, bad client — counts as none). */
const picks = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : []);

/** Class exercise: buzzer, quick choice, oral answer, short writing; answers come back live. */
export function ExercisePanel() {
  const [kind, setKind] = useState<Kind>("choice");
  const [text, setText] = useState("");
  const [n, setN] = useState(4);
  const [correct, setCorrect] = useState<number[]>([]);
  const [qs, setQs] = useState<{ text: string; options: string[]; answer: number[] }[]>([]);
  const [qi, setQi] = useState(0);
  const [live, setLive] = useState(false);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [speaker, setSpeaker] = useState<string | null>(null);
  const students = S.use((s) => s.students);

  useEffect(() => {
    const offs = [
      onStudentMsg("quiz_answer", (id, m) => setAnswers((a) => (a.some((x) => x.id === id) ? a : [...a, { id, value: m.value, at: Date.now() }]))),
      onStudentMsg("buzz", (id) => setAnswers((a) => (a.some((x) => x.id === id) ? a : [...a, { id, value: null, at: Date.now() }]))),
      onStudentMsg("uploaded", (id, m) => m.kind === "Exercise" && setAnswers((a) => [...a.filter((x) => x.id !== id), { id, value: { path: m.path }, at: Date.now() }])),
    ];
    return () => offs.forEach((f) => f());
  }, []);

  useEffect(() => {
    const q = qs[qi];
    if (q) {
      setText(q.text + "\n" + q.options.map((o, i) => `${letter(i)}. ${o}`).join("\n"));
      setN(Math.max(2, q.options.length));
      setCorrect(q.answer);
    }
  }, [qi, qs]);

  const start = () => {
    if (!onlineIds().length) return toast(t("nt.noOnline"), true);
    setAnswers([]);
    setLive(true);
    send(onlineIds(), { t: "quiz", kind, text, n, first: !!st().cfg!.settings.buzzFirstOnly });
  };
  const stop = () => {
    setLive(false);
    if (speaker) allowSpeak(null);
    send(onlineIds(), { t: "quiz_end", correct: kind === "choice" ? correct : null });
    if (kind === "choice" && correct.length)
      answers.forEach((a) => {
        const ok = JSON.stringify([...picks(a.value)].sort()) === JSON.stringify([...correct].sort());
        patchStudent(a.id, { score: ok ? "✓" : "✗" });
      });
  };
  useEffect(() => {
    window.addEventListener("lanlab-stop", stop);
    return () => window.removeEventListener("lanlab-stop", stop);
  });
  const allowSpeak = (id: string | null) => {
    setSpeaker(id);
    setVoice(id ? { kind: "demo", ids: [id] } : { kind: "none" });
  };
  const importTxt = async () => {
    const p = await pickFile([{ name: t("ia.text"), extensions: ["txt"] }]);
    if (!p) return;
    try {
      const parsed = parseText(await invoke<string>("read_text", { path: p })).filter((q) => q.options.length);
      if (!parsed.length) return toast(t("exr.noQ"), true);
      setQs(parsed.map((q) => ({ text: q.text, options: q.options, answer: q.answer })));
      setQi(0);
      setKind("choice");
      setAnswers([]);
    } catch (e) {
      toastErr(e);
    }
  };
  const counts = Array.from({ length: n }, (_, k) => answers.filter((a) => picks(a.value).includes(k)).length);
  const K = (k: Kind, icon: React.ReactNode, l: string) => <button className={"btn sm" + (kind === k ? " on" : " ghost")} disabled={live} onClick={() => { setKind(k); setAnswers([]); }}>{icon}{l}</button>;
  return (
    <>
      <div className="row wrap">{K("buzz", <BellRing size={13} />, t("exr.buzz"))}{K("choice", <FileText size={13} />, t("qt.choice"))}{K("oral", <Mic size={13} />, t("exr.oral"))}{K("write", <PenLine size={13} />, t("exr.write"))}</div>
      <div className="card">
        <textarea className="input" rows={4} value={text} disabled={live} onChange={(e) => setText(e.target.value)} placeholder={kind === "buzz" ? t("exr.phBuzz") : t("exr.ph")} />
        {kind === "choice" && (
          <>
            <div className="row wrap">{t("exr.options")} <select className="input" style={{ width: 64, flex: "none" }} value={n} disabled={live} onChange={(e) => setN(+e.target.value)}>{[2, 3, 4, 5, 6, 7, 8].map((x) => <option key={x}>{x}</option>)}</select>
              <span className="muted small">{t("exr.correct")}</span>
              {Array.from({ length: n }, (_, k) => <label key={k} className="check"><input type="checkbox" checked={correct.includes(k)} onChange={(e) => setCorrect(e.target.checked ? [...correct, k] : correct.filter((x) => x !== k))} />{letter(k)}</label>)}
            </div>
            <div className="row">
              <button className="btn ghost sm" disabled={live} onClick={importTxt}>{t("exr.import")}</button>
              {qs.length > 0 && <><button className="btn ghost sm" disabled={live || qi === 0} onClick={() => setQi(qi - 1)}>{t("exr.prev")}</button><span className="small">{qi + 1}/{qs.length}</span><button className="btn ghost sm" disabled={live || qi >= qs.length - 1} onClick={() => setQi(qi + 1)}>{t("exr.next")}</button></>}
            </div>
          </>
        )}
      </div>
      {live
        ? <button className="btn danger" onClick={stop}><Square size={14} />{t("exr.end")}</button>
        : <button className="btn" onClick={start}><Play size={14} />{t("exr.start")}</button>}
      {(live || answers.length > 0) && (
        <div className="card">
          <h4>{t("exr.answers", { n: answers.length, total: onlineIds().length })}</h4>
          {kind === "choice" && <div className="row wrap">{counts.map((c, k) => <span key={k} className="chip" style={{ background: correct.includes(k) ? "#dcfce7" : undefined }}>{letter(k)}: {c}</span>)}</div>}
          <div className="list" style={{ maxHeight: 260 }}>
            {answers.map((a, i) => (
              <div key={a.id} className="item">
                <span className="chip">{i + 1}</span>
                <span className="ellipsis grow">{students[a.id] ? displayName(students[a.id]) : a.id}
                  {kind === "choice" && <b> — {picks(a.value).map(letter).join(",")}</b>}
                  {kind === "write" && <span className="muted"> — {String(a.value ?? "")}</span>}</span>
                {kind === "oral" && (a.value as any)?.path && <button className="btn sm ghost" onClick={() => openDialog("player", { path: (a.value as any).path })}>{t("ui.play")}</button>}
                {(kind === "buzz" || kind === "oral") && <button className={"btn sm" + (speaker === a.id ? " on" : " ghost")} onClick={() => allowSpeak(speaker === a.id ? null : a.id)}><Mic size={12} />{speaker === a.id ? t("common.stop") : t("exr.speak")}</button>}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
