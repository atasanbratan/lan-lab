import { useEffect, useRef, useState } from "react";
import { Paperclip, Play, Plus, Send, Square, UserPlus } from "lucide-react";
import { baseName, pickFiles } from "../../shared/tauri";
import { toast } from "../../shared/ui";
import { displayName, G, onlineIds, S, send, set, setVoice, share, st, targets } from "../state";
import { onStudentMsg } from "../hub";

type Topic = { title: string; files: { name: string; url: string }[]; ids: string[] };
type Line = { topic: number; who: string; text: string };

/** Topic discussion: students get the topic + materials and a group text (optionally voice) chat. */
export function TopicPanel() {
  const [topics, setTopics] = useState<Topic[]>([{ title: "", files: [], ids: [] }]);
  const [cur, setCur] = useState(0);
  const [live, setLive] = useState(false);
  const [log, setLog] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const students = S.use((s) => s.students);
  const tRef = useRef(topics);
  tRef.current = topics;
  const t = topics[cur];
  const upd = (p: Partial<Topic>) => setTopics(topics.map((x, i) => (i === cur ? { ...x, ...p } : x)));
  useEffect(() => set({ tags: Object.fromEntries(topics.flatMap((x, i) => x.ids.map((id) => [id, "T" + (i + 1)]))) }), [topics]);

  const relay = (topic: number, who: string, text: string) => {
    setLog((l) => [...l, { topic, who, text }]);
    send(tRef.current[topic]?.ids ?? [], { t: "topic_msg", who, text });
  };
  useEffect(() => onStudentMsg("topic_msg", (id, m) => {
    const i = tRef.current.findIndex((x) => x.ids.includes(id));
    const max = st().cfg!.settings.topicMaxChars ?? 1000;
    if (i >= 0) relay(i, displayName(st().students[id]), String(m.text).slice(0, max));
  }), []);

  const start = () => {
    const ready = topics.filter((x) => x.title.trim() && x.ids.length);
    if (!ready.length) return toast("Give a topic a title and assign students", true);
    const s = st().cfg!.settings;
    topics.forEach((x, i) => send(x.ids, { t: "view", v: "topic", n: i + 1, title: x.title, files: x.files, maxChars: s.topicMaxChars ?? 1000, voice: !!s.topicVoice }));
    if (s.topicVoice) setVoice({ kind: "groups", groups: topics.map((x) => x.ids), listen: null, join: null });
    setLive(true);
  };
  const stop = () => {
    send(topics.flatMap((x) => x.ids), { t: "view", v: "none" });
    if (st().voice.kind === "groups") setVoice({ kind: "none" });
    setLive(false);
  };
  useEffect(() => {
    window.addEventListener("lanlab-stop", stop);
    return () => window.removeEventListener("lanlab-stop", stop);
  });
  return (
    <>
      <div className="card">
        <div className="row">
          <select className="input grow" value={cur} onChange={(e) => setCur(+e.target.value)}>
            {topics.map((x, i) => <option key={i} value={i}>Topic {i + 1}{x.title ? ` — ${x.title}` : ""}</option>)}
          </select>
          <button className="btn icon ghost" title="Add topic" disabled={live} onClick={() => { setTopics([...topics, { title: "", files: [], ids: [] }]); setCur(topics.length); }}><Plus size={15} /></button>
        </div>
        <textarea className="input" rows={3} placeholder="Discussion topic…" value={t.title} disabled={live} onChange={(e) => upd({ title: e.target.value })} />
        <div className="row wrap">
          <button className="btn ghost sm" disabled={live} onClick={async () => {
            const ps = await pickFiles({ multiple: true, title: "Materials" });
            upd({ files: [...t.files, ...(await Promise.all(ps.map(async (p) => ({ name: baseName(p), url: await share(p) }))))] });
          }}><Paperclip size={13} />Load material</button>
          <button className="btn ghost sm" disabled={live} onClick={() => {
            const ids = targets(true);
            if (!ids.length) return toast("Drag-select students in the student area first", true);
            setTopics(topics.map((x, i) => (i === cur ? { ...x, ids } : { ...x, ids: x.ids.filter((id) => !ids.includes(id)) })));
          }}><UserPlus size={13} />Assign students</button>
        </div>
        {t.files.length > 0 && <div className="small muted">Materials: {t.files.map((f) => f.name).join(", ")}</div>}
        <div className="small muted">Students: {t.ids.map((id) => displayName(students[id])).join(", ") || "none"}</div>
      </div>
      {live && (
        <div className="card" style={{ flex: 1, minHeight: 200 }}>
          <h4>Discussion — topic {cur + 1}</h4>
          <div className="list grow" style={{ padding: 8 }}>
            {log.filter((l) => l.topic === cur).map((l, i) => <div key={i} style={{ padding: "3px 0" }}><b>{l.who}:</b> {l.text}</div>)}
          </div>
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (text.trim()) relay(cur, "Teacher", text.trim()); setText(""); }}>
            <input className="input grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Write to this topic…" />
            <button className="btn icon"><Send size={14} /></button>
          </form>
        </div>
      )}
      {live
        ? <button className="btn danger" onClick={stop}><Square size={14} />End discussion</button>
        : <button className="btn" onClick={start} disabled={!onlineIds().length}><Play size={14} />Start discussion</button>}
      <div className="muted small">Voice chat per topic: Settings → Topic discussion. Group voice uses channel group {G.FIRST_GROUP}+.</div>
    </>
  );
}
