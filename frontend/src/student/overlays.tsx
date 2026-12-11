import { useEffect, useRef, useState } from "react";
import { BellRing, Circle, Crown, MessageSquare, Mic, MonitorUp, Send, Square, X } from "lucide-react";
import { invoke, pickFile } from "../shared/tauri";
import { letter } from "../shared/exam";
import { toast, useInterval } from "../shared/ui";
import { S, set, st, toTeacher } from "./state";

/** Pop-ups that can appear over any view. */
export function Overlays() {
  return <><Notice /><Chat /><Quiz /><RollCall /><Logon /><Leader /></>;
}

function Pop({ title, icon, onClose, children }: { title: string; icon?: React.ReactNode; onClose?: () => void; children: React.ReactNode }) {
  return (
    <div className="s-pop">
      <header>{icon}<b className="grow">{title}</b>{onClose && <button className="x" onClick={onClose} aria-label="Close"><X size={16} /></button>}</header>
      <div className="body">{children}</div>
    </div>
  );
}

function Notice() {
  const n = S.use((s) => s.notice);
  const [, tick] = useState(0);
  useInterval(() => {
    tick((x) => x + 1);
    if (n?.secs && Date.now() - n.at > n.secs * 1000) set({ notice: null });
  }, n ? 1000 : null);
  if (!n) return null;
  const left = n.secs ? Math.ceil(n.secs - (Date.now() - n.at) / 1000) : 0;
  return (
    <div className="s-modal">
      <Pop title="Notice from your teacher" icon={<BellRing size={16} />} onClose={() => set({ notice: null })}>
        <div style={{ whiteSpace: "pre-wrap", fontSize: 16 }}>{n.text}</div>
        <div className="row"><span className="muted small">{left > 0 ? `Closes in ${left} s` : ""}</span><span className="spacer" /><button className="btn" onClick={() => set({ notice: null })}>OK</button></div>
      </Pop>
    </div>
  );
}

function Chat() {
  const open = S.use((s) => s.chatOpen);
  const log = S.use((s) => s.chat);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView(); }, [log, open]);
  if (!open) return null;
  const go = () => {
    const t = text.trim();
    if (!t) return;
    toTeacher({ t: "chat", text: t });
    set((s) => ({ chat: [...s.chat, { me: true, from: "Me", text: t, ts: Date.now() }] }));
    setText("");
  };
  return (
    <div className="s-dock">
      <Pop title="Messages" icon={<MessageSquare size={16} />} onClose={() => set({ chatOpen: false })}>
        <div className="list" style={{ height: 180, padding: 8 }}>
          {log.map((m, i) => <div key={i} style={{ textAlign: m.me ? "right" : "left", margin: "3px 0" }}><span className={"bubble" + (m.me ? " me" : "")}>{!m.me && <b>{m.from}: </b>}{m.text}</span></div>)}
          <div ref={end} />
        </div>
        <form className="row" onSubmit={(e) => (e.preventDefault(), go())}>
          <input className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Message your teacher…" autoFocus />
          <button className="btn" disabled={!st().teacher}><Send size={14} /></button>
        </form>
      </Pop>
    </div>
  );
}

function Quiz() {
  const q = S.use((s) => s.quiz);
  const res = S.use((s) => s.quizResult);
  const [sel, setSel] = useState<number[]>([]);
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const [rec, setRec] = useState<string | null>(null);
  useEffect(() => {
    setSel([]);
    setText("");
    setSent(false);
  }, [q]);
  if (!q) return null;
  const answer = (value: unknown) => {
    toTeacher({ t: "quiz_answer", value });
    setSent(true);
  };
  const title = { buzz: "Buzzer", choice: "Quick question", oral: "Oral answer", write: "Write your answer" }[q.kind as string] ?? "Exercise";
  return (
    <div className="s-modal">
      <Pop title={title} icon={<BellRing size={16} />}>
        {q.text && <div style={{ whiteSpace: "pre-wrap", fontSize: 15 }}>{q.text}</div>}
        {res ? (
          <div className="s-card">{res.correct?.length ? <>Correct answer: <b>{res.correct.map(letter).join(", ")}</b>{sent && <> — you answered <b>{sel.map(letter).join(", ") || "—"}</b> {JSON.stringify([...sel].sort()) === JSON.stringify([...res.correct].sort()) ? "✓" : "✗"}</>}</> : "Time is up."}</div>
        ) : sent ? <div className="s-card">✓ Answer sent</div>
          : q.kind === "buzz" ? <button className="btn buzz" onClick={() => { toTeacher({ t: "buzz" }); setSent(true); }}>BUZZ!</button>
          : q.kind === "choice" ? (
            <>
              <div className="row wrap">{Array.from({ length: q.n ?? 4 }, (_, i) => <button key={i} className={"btn big" + (sel.includes(i) ? "" : " ghost")} onClick={() => setSel(sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i])}>{letter(i)}</button>)}</div>
              <button className="btn" disabled={!sel.length} onClick={() => answer(sel)}><Send size={14} />Send</button>
            </>
          ) : q.kind === "write" ? (
            <>
              <textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
              <button className="btn" disabled={!text.trim()} onClick={() => answer(text.trim())}><Send size={14} />Send</button>
            </>
          ) : (
            <div className="row">
              {rec ? <button className="btn danger" onClick={async () => {
                await invoke("rec_stop");
                const p = rec;
                setRec(null);
                invoke("upload", { path: p, kind: "Exercise", meta: {} }).then(() => setSent(true), (e) => toast(String(e), true));
              }}><Square size={14} />Stop and send</button>
                : <button className="btn" onClick={async () => setRec(await invoke<string>("rec_start", { name: `exercise-${Date.now()}.wav` }).catch(() => null))}><Circle size={14} />Record answer</button>}
            </div>
          )}
      </Pop>
    </div>
  );
}

function RollCall() {
  const r = S.use((s) => s.rollcall);
  const svc = S.use((s) => s.svc);
  const [name, setName] = useState("");
  const [sid, setSid] = useState("");
  useEffect(() => setName(svc?.name ?? ""), [r]);
  useInterval(() => r && Date.now() - r.at > r.secs * 1000 && set({ rollcall: null }), r ? 1000 : null);
  if (!r) return null;
  return (
    <div className="s-modal">
      <Pop title="Roll call — sign in">
        <form className="col" onSubmit={(e) => { e.preventDefault(); toTeacher({ t: "rollcall", name, sid }); toTeacher({ t: "login", name, sid }); set({ rollcall: null }); }}>
          <label className="field">Name<input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <label className="field">Student ID<input className="input" value={sid} onChange={(e) => setSid(e.target.value)} /></label>
          <button className="btn" disabled={!name.trim()}>I'm here</button>
        </form>
      </Pop>
    </div>
  );
}

function Logon() {
  const on = S.use((s) => s.logon);
  const [name, setName] = useState(st().svc?.name ?? "");
  const [sid, setSid] = useState("");
  if (!on) return null;
  return (
    <div className="s-modal">
      <Pop title="Sign in to the class" onClose={() => set({ logon: false })}>
        <form className="col" onSubmit={(e) => { e.preventDefault(); toTeacher({ t: "login", name, sid }); set({ logon: false, offline: false }); }}>
          <label className="field">Name<input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <label className="field">Student ID<input className="input" value={sid} onChange={(e) => setSid(e.target.value)} /></label>
          <button className="btn" disabled={!name.trim()}>Sign in</button>
        </form>
      </Pop>
    </div>
  );
}

/** Group leader tools (permissions from the teacher). */
function Leader() {
  const l = S.use((s) => s.leader);
  const [cast, setCast] = useState(false);
  const [voice, setVoice] = useState(false);
  const [text, setText] = useState("");
  if (!l) return null;
  const can = (p: string) => l.perms.includes(p);
  return (
    <div className="s-dock left">
      <Pop title={`Group leader — ${l.name}`} icon={<Crown size={16} />}>
        <div className="row wrap">
          {can("screen") && <button className={"btn sm" + (cast ? " on" : " ghost")} onClick={() => { toTeacher({ t: "leader_cast", on: !cast }); setCast(!cast); }}><MonitorUp size={13} />{cast ? "Stop showing screen" : "Show my screen"}</button>}
          {can("voice") && <button className={"btn sm" + (voice ? " on" : " ghost")} onClick={() => { toTeacher({ t: "leader_voice", on: !voice }); setVoice(!voice); }}><Mic size={13} />{voice ? "Stop talking" : "Talk to group"}</button>}
          {can("files") && <button className="btn sm ghost" onClick={async () => { const p = await pickFile(); if (p) invoke("upload", { path: p, kind: "Group", meta: {} }).then(() => toast("Sent to your group"), (e) => toast(String(e), true)); }}>Send file</button>}
        </div>
        {can("message") && (
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (text.trim()) toTeacher({ t: "leader_msg", text: text.trim() }); setText(""); }}>
            <input className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Message your group…" />
            <button className="btn sm"><Send size={13} /></button>
          </form>
        )}
      </Pop>
    </div>
  );
}
