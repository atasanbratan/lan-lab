import { useEffect, useState } from "react";
import { FolderOpen, MessageCircle, Play, Square, Volume2 } from "lucide-react";
import { MediaPlayer, toast } from "../../shared/ui";
import { isVideo } from "../../shared/tauri";
import { displayName, onlineIds, S, send, set, setVoice, st, targets } from "../state";
import { chooseMedia, MediaFile, studentSrc, teacherSrc, useMediaSync } from "./media";

/** Simultaneous interpretation: one student interprets the clip live for everyone else. */
export function InterpretPanel() {
  const [file, setFile] = useState<MediaFile | null>(null);
  const [translator, setTranslator] = useState<string | null>(null);
  const [teacherSource, setTS] = useState(false);
  const [comment, setComment] = useState(false);
  const students = S.use((s) => s.students);
  const live = !!translator;
  // per-student mute is set by the view message; syncs only carry position
  const sync = useMediaSync(onlineIds, live && !!file);

  const apply = (tr: string, ts: boolean, cm: boolean) => setVoice({ kind: "interpret", translator: tr, teacherSource: ts, comment: cm });
  const begin = () => {
    const id = targets(true)[0];
    if (!id) return toast("Select the student who will interpret", true);
    if (!file && !teacherSource) return toast("Choose a media file, or use the teacher's speech as the soundtrack", true);
    setTranslator(id);
    set({ tags: { [id]: "T" } });
    const name = displayName(st().students[id]);
    const others = onlineIds().filter((x) => x !== id);
    if (file) {
      const base = { t: "view", v: "media", url: studentSrc(file), video: isVideo(file.name), full: false, title: file.name };
      send([id], { ...base, muted: false, banner: "Please interpret" });
      send(others, { ...base, muted: true, banner: `Interpreter: ${name}`, allowOriginal: true });
    } else {
      send([id], { t: "status", banner: "Please interpret the teacher" });
      send(others, { t: "status", banner: `Interpreter: ${name}` });
    }
    apply(id, teacherSource, false);
  };
  const stop = () => {
    setTranslator(null);
    setComment(false);
    set({ tags: {} });
    send("all", { t: "view", v: "none" });
    send("all", { t: "status", banner: "" });
    setVoice({ kind: "none" });
  };
  useEffect(() => {
    window.addEventListener("lanlab-stop", stop);
    return () => window.removeEventListener("lanlab-stop", stop);
  });
  return (
    <>
      <MediaPlayer src={teacherSrc(file)} height={260} apiRef={sync.ref} extra={<button title="Open file" disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} /></button>} />
      <div className="card">
        <div className="row"><span className="muted">Interpreter:</span><b>{translator ? displayName(students[translator]) : "— select a student —"}</b></div>
        <label className="check"><input type="checkbox" checked={teacherSource} onChange={(e) => {
          setTS(e.target.checked);
          if (translator) {
            send([translator], { t: "media", muted: e.target.checked });
            apply(translator, e.target.checked, comment);
          }
        }} /><Volume2 size={14} />Use the teacher's speech as the soundtrack</label>
        <div className="row">
          {live
            ? <button className="btn danger grow" onClick={stop}><Square size={14} />Stop interpreting</button>
            : <button className="btn grow" onClick={begin}><Play size={14} />Interpretation begins</button>}
          <button className={"btn" + (comment ? " on" : " ghost")} disabled={!live} onClick={() => {
            const c = !comment;
            setComment(c);
            if (c) sync.el.current?.pause();
            apply(translator!, teacherSource, c);
          }}><MessageCircle size={14} />{comment ? "End comments" : "Teacher comments"}</button>
        </div>
        <div className="muted small">Only you and the interpreter hear the original. Everyone else hears the interpreter (students may switch the original on quietly). "Teacher comments" pauses the clip so the class hears you.</div>
      </div>
    </>
  );
}
