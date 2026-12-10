import { useEffect, useState } from "react";
import { Ear, FolderOpen, Mic, Play, Square } from "lucide-react";
import { baseName, convertFileSrc, invoke, isVideo, pickDir, pickFiles } from "../../shared/tauri";
import { Dialog, MediaPlayer, RecordingPlayer, toast, toastErr } from "../../shared/ui";
import { closeDialog, displayName, lanUrl, onlineIds, S, send, setVoice, share, st, targets } from "../state";
import { onStudentMsg } from "../hub";
import { chooseMedia, MediaFile, studentSrc, teacherSrc, useMediaSync } from "../panels/media";

const MODES = {
  store: { title: "Store voice", text: "Copies audio into the students' practice library so they can practise later on their own." },
  repeat: { title: "Repeat practice", text: "Students practise with the clip on their own: A-B repeat, bookmarks, waveform, and recording themselves." },
  sound: { title: "Sound practice", text: "Students listen sentence by sentence and record themselves imitating the speaker." },
  compare: { title: "Voice compare", text: "Students record themselves and compare their waveform with the original." },
};

/** Oral training ▾ — all four modes share one dialog. */
export function OralTrainingDialog({ mode }: { mode: keyof typeof MODES }) {
  const [file, setFile] = useState<MediaFile | null>(null);
  const [live, setLive] = useState(false);
  const [monitor, setMonitor] = useState<string | null>(null);
  const voice = S.use((s) => s.voice);
  const m = MODES[mode];
  const useLast = async () => {
    const p = st().lastRecording;
    if (!p) return toast("Nothing recorded yet — use Record in the audio dock", true);
    setFile({ name: baseName(p), path: p, url: await share(p) });
  };
  const start = () => {
    if (!file) return toast("Choose an audio or video file first", true);
    const ids = targets();
    if (mode === "store") {
      send(ids, { t: "study_add", url: studentSrc(file), name: file.name });
      toast(`Stored “${file.name}” on ${ids.length} computers`);
      return closeDialog();
    }
    send(ids, { t: "view", v: mode === "compare" ? "compare" : "repeat", url: studentSrc(file), name: file.name, sound: mode === "sound" });
    setLive(true);
  };
  const stop = () => {
    send(targets(), { t: "view", v: "none" });
    if (voice.kind === "monitor") setVoice({ kind: "none" });
    setLive(false);
  };
  const listen = () => {
    const id = targets(true)[0];
    if (monitor || !id) {
      setMonitor(null);
      setVoice({ kind: "none" });
      if (!id && !monitor) toast("Select a student to listen to", true);
      return;
    }
    setMonitor(id);
    setVoice({ kind: "monitor", id });
  };
  return (
    <Dialog title={m.title} onClose={() => { if (live) stop(); closeDialog(); }} width={560}
      footer={<>
        {live && <button className={"btn" + (monitor ? " on" : " ghost")} onClick={listen}><Ear size={14} />{monitor ? `Listening to ${displayName(st().students[monitor])}` : "Listen to selected student"}</button>}
        <span className="spacer" />
        {live ? <button className="btn danger" onClick={stop}><Square size={14} />End practice</button>
          : <button className="btn" onClick={start}><Play size={14} />{mode === "store" ? "Store" : "Start"} for {st().sel.length ? "selected" : "all"}</button>}
      </>}>
      <div className="muted">{m.text}</div>
      <div className="row">
        <input className="input grow" readOnly value={file?.name ?? ""} placeholder="No file" />
        <button className="btn" disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} />Browse</button>
        <button className="btn ghost" disabled={live} onClick={useLast}><Mic size={14} />Last recording</button>
      </div>
      {file && <MediaPlayer src={teacherSrc(file)} height={isVideo(file.name) ? 260 : 90} />}
    </Dialog>
  );
}

/** Network cinema: play a video on all students' screens, synced to the teacher's player. */
export function CinemaDialog() {
  const [file, setFile] = useState<MediaFile | null>(null);
  const [live, setLive] = useState(false);
  const [full, setFull] = useState(true);
  const sync = useMediaSync(onlineIds, live);
  const start = () => {
    if (!file) return toast("Choose a video first", true);
    send(onlineIds(), { t: "view", v: "media", url: studentSrc(file), video: isVideo(file.name), full, title: file.name, lock: true });
    setLive(true);
  };
  const stop = () => {
    send("all", { t: "view", v: "none" });
    setLive(false);
  };
  useEffect(() => {
    window.addEventListener("lanlab-stop", stop);
    return () => window.removeEventListener("lanlab-stop", stop);
  });
  return (
    <Dialog title="Video — network cinema" onClose={() => { if (live) stop(); closeDialog(); }} width={820}
      footer={<>
        <label className="check"><input type="checkbox" checked={full} disabled={live} onChange={(e) => setFull(e.target.checked)} />Full screen on students</label>
        <span className="spacer" />
        {live ? <button className="btn danger" onClick={stop}><Square size={14} />Stop</button> : <button className="btn" onClick={start}><Play size={14} />Play to students</button>}
      </>}>
      <MediaPlayer src={teacherSrc(file)} height={440} apiRef={sync.ref} extra={<button title="Open" disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} /></button>} />
      <div className="muted small">Play, pause and seek here — students follow. Formats: MP4 (H.264), WebM, MP3, WAV, OGG.</div>
    </Dialog>
  );
}

export function OralExamDialog() {
  const [minutes, setMinutes] = useState(0);
  const [dir, setDir] = useState("");
  const [file, setFile] = useState<MediaFile | null>(null);
  const [source, setSource] = useState<"file" | "device">("file");
  const [tip, setTip] = useState("Listen to the question, then answer after the beep.");
  const [sentence, setSentence] = useState("Hello, my name is … and I am testing my microphone.");
  const [live, setLive] = useState(false);
  const [res, setRes] = useState<Record<string, string>>({});
  const [play, setPlay] = useState("");
  const students = S.use((s) => s.students);
  useEffect(() => {
    invoke<string>("default_dir", { kind: "OralExam" }).then((d) => setDir((x) => x || d));
    return onStudentMsg("uploaded", (id, m) => m.kind === "Oral" && setRes((r) => ({ ...r, [id]: m.path })));
  }, []);
  const begin = async () => {
    await invoke("set_upload_dir", { kind: "Oral", dir });
    setRes({});
    send(onlineIds(), { t: "view", v: "oral", tip, url: source === "file" && file ? studentSrc(file) : "", secs: minutes * 60 });
    if (source === "device") setVoice({ kind: "broadcast" });
    setLive(true);
  };
  const end = () => {
    send(onlineIds(), { t: "oral_stop" });
    if (st().voice.kind === "broadcast") setVoice({ kind: "none" });
    setLive(false);
  };
  return (
    <Dialog title="Oral exam" onClose={() => { if (live) end(); closeDialog(); }} width={860} height="82vh"
      footer={<>
        <button className="btn ghost" disabled={live} onClick={() => send(onlineIds(), { t: "view", v: "oral", test: true, tip: "Read the sentence aloud to test your microphone:", sentence })}><Mic size={14} />Test record</button>
        <span className="spacer" />
        {live ? <button className="btn danger" onClick={end}><Square size={14} />End and collect</button> : <button className="btn" onClick={begin}><Play size={14} />Exam begins</button>}
        <button className="btn ghost" onClick={() => invoke("open_path", { path: dir }).catch(toastErr)}><FolderOpen size={14} />Open results folder</button>
      </>}>
      <div className="row" style={{ alignItems: "stretch", flex: 1, minHeight: 0 }}>
        <div className="col" style={{ width: 240 }}>
          <b>Result — all students</b>
          <div className="list grow">
            {onlineIds().map((id) => (
              <div key={id} className="item" onClick={() => res[id] && setPlay(res[id])}>
                <span className="ellipsis grow">{displayName(students[id])}</span><span className={res[id] ? "chip" : "muted small"}>{res[id] ? "✓ received" : live ? "recording…" : "—"}</span>
              </div>
            ))}
          </div>
          <div className="muted small">Click a received answer to play it.</div>
          {play && <RecordingPlayer key={play} url={convertFileSrc(play)} />}
        </div>
        <div className="col grow">
          <MediaPlayer src={teacherSrc(file)} height={150} extra={<button title="Open" disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} /></button>} />
          <fieldset><legend>Exam</legend>
            <label className="row">Duration <input className="input" style={{ width: 70 }} type="number" min={0} value={minutes} onChange={(e) => setMinutes(Math.max(0, +e.target.value))} /> minutes (0 = until you end it)</label>
            <label className="row">Question source
              <label className="check"><input type="radio" checked={source === "file"} onChange={() => setSource("file")} />Media file</label>
              <label className="check"><input type="radio" checked={source === "device"} onChange={() => setSource("device")} />Teacher's voice (broadcast)</label></label>
            <label className="row">Save answers to <input className="input grow" value={dir} onChange={(e) => setDir(e.target.value)} /><button className="btn ghost sm" onClick={async () => { const d = await pickDir(); if (d) setDir(d); }}>Browse</button></label>
          </fieldset>
          <label className="field">Tip text shown to students<textarea className="input" rows={2} value={tip} onChange={(e) => setTip(e.target.value)} /></label>
          <label className="field">Test record sentence<textarea className="input" rows={2} value={sentence} onChange={(e) => setSentence(e.target.value)} /></label>
        </div>
      </div>
    </Dialog>
  );
}

/** Self-learning: give students a set of materials they can open and keep. */
export function StudyDialog() {
  const [items, setItems] = useState<{ name: string; path: string }[]>([]);
  const start = async () => {
    if (!items.length) return toast("Add materials first", true);
    try {
      const shared = await Promise.all(items.map(async (x) => ({ name: x.name, url: lanUrl(await share(x.path)) })));
      send(targets(), { t: "view", v: "study", items: shared });
      toast(`Self-learning started on ${targets().length} computers`);
      closeDialog();
    } catch (e) {
      toastErr(e);
    }
  };
  return (
    <Dialog title="Self-learning" onClose={closeDialog} width={560}
      footer={<><button className="btn ghost" onClick={() => send(targets(), { t: "view", v: "none" })}>End self-learning</button><span className="spacer" /><button className="btn" onClick={start}><Play size={14} />Start for {st().sel.length ? "selected" : "all"}</button></>}>
      <div className="muted">Students get a library of these files to open at their own pace; they can save copies to their own study folder.</div>
      <button className="btn ghost" onClick={async () => setItems([...items, ...(await pickFiles({ multiple: true })).map((p) => ({ name: baseName(p), path: p }))])}><FolderOpen size={14} />Add materials</button>
      <div className="list" style={{ minHeight: 120, maxHeight: 260 }}>
        {items.map((x, i) => <div key={i} className="item"><span className="ellipsis grow">{x.name}</span><button className="btn sm ghost" onClick={() => setItems(items.filter((_, j) => j !== i))}>Remove</button></div>)}
      </div>
    </Dialog>
  );
}
