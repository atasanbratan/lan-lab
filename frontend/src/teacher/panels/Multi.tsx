import { useEffect, useState } from "react";
import { FolderOpen, Headphones, Radio, Square, UserPlus } from "lucide-react";
import { MediaPlayer, toast } from "../../shared/ui";
import { isVideo } from "../../shared/tauri";
import { send, set, st, targets } from "../state";
import { chooseMedia, MediaFile, studentSrc, teacherSrc, useMediaSync } from "./media";

type Grp = { file: MediaFile | null; ids: string[] };
const N = 4;

function GroupCard({ i, g, live, onChange }: { i: number; g: Grp; live: boolean; onChange: (g: Grp) => void }) {
  const [preview, setPreview] = useState(false);
  const [join, setJoin] = useState(false);
  const sync = useMediaSync(() => g.ids, live && !!g.file);
  return (
    <div className="card" style={{ background: "#111827", color: "#e5e7eb", borderColor: "#111827" }}>
      <div className="row"><b>Group {i + 1}</b><span className="ellipsis grow muted">{g.file?.name ?? "No file selected"}</span><span className="chip">{g.ids.length} students</span></div>
      <div className="row">
        <button className="btn sm" disabled={live} onClick={async () => { const f = await chooseMedia(); if (f) onChange({ ...g, file: f }); }}><FolderOpen size={13} />Browse</button>
        <button className="btn sm" disabled={live} onClick={() => {
          const ids = targets(true);
          if (!ids.length) return toast("Select students in the student area first", true);
          onChange({ ...g, ids });
        }}><UserPlus size={13} />Specify students</button>
        <button className="btn sm ghost" disabled={!g.file} onClick={() => setPreview(!preview)}>{preview ? "Hide" : "Preview"}</button>
        {live && <button className={"btn sm" + (join ? " on" : "")} onClick={() => { setJoin(!join); setPreview(true); }}><Headphones size={13} />Teacher join</button>}
      </div>
      {(preview || live) && g.file && <MediaPlayer src={teacherSrc(g.file)} height={preview ? 230 : 96} muted={live && !join} apiRef={sync.ref} />}
    </div>
  );
}

export function MultiPanel() {
  const [groups, setGroups] = useState<Grp[]>(() => Array.from({ length: N }, () => ({ file: null, ids: [] })));
  const [live, setLive] = useState(false);
  useEffect(() => {
    const tags: Record<string, string> = {};
    groups.forEach((g, i) => g.ids.forEach((id) => (tags[id] = String(i + 1))));
    set({ tags });
  }, [groups]);
  const stop = () => {
    groups.forEach((g) => send(g.ids, { t: "view", v: "none" }));
    setLive(false);
  };
  useEffect(() => {
    window.addEventListener("lanlab-stop", stop);
    return () => window.removeEventListener("lanlab-stop", stop);
  });
  const start = () => {
    const ready = groups.filter((g) => g.file && g.ids.length);
    if (!ready.length) return toast("Give at least one group a file and students", true);
    ready.forEach((g, i) => send(g.ids, { t: "view", v: "media", url: studentSrc(g.file!), video: isVideo(g.file!.name), full: isVideo(g.file!.name), title: `Group ${i + 1}: ${g.file!.name}`, autoplay: true }));
    setLive(true);
  };
  return (
    <>
      {groups.map((g, i) => <GroupCard key={i} i={i} g={g} live={live} onChange={(n) => setGroups(groups.map((x, j) => (j === i ? n : { ...x, ids: x.ids.filter((id) => !n.ids.includes(id)) })))} />)}
      <div className="row">
        {live
          ? <button className="btn danger grow" onClick={stop}><Square size={14} />Stop broadcasting</button>
          : <button className="btn grow" onClick={start}><Radio size={15} />Start broadcasting</button>}
      </div>
      <div className="muted small">Each group hears its own file. Up to four groups; a student belongs to one group at a time{st().sel.length ? "" : " — select students, then Specify students"}.</div>
    </>
  );
}
