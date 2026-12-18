import { useEffect, useState } from "react";
import { Ear, FolderOpen, Mic, Play, Square } from "lucide-react";
import { baseName, convertFileSrc, invoke, isVideo, pickDir, pickFiles } from "../../shared/tauri";
import { Dialog, MediaPlayer, RecordingPlayer, toast, toastErr } from "../../shared/ui";
import { closeDialog, displayName, onlineIds, S, send, setVoice, share, st, targets } from "../state";
import { onStudentMsg } from "../hub";
import { chooseMedia, MediaFile, studentSrc, teacherSrc, useMediaSync } from "../panels/media";
import { t } from "../../shared/i18n";

const MODES = () => ({
  store: { title: t("tool.storeVoice"), text: t("ot.storeText") },
  repeat: { title: t("tool.repeat"), text: t("ot.repeatText") },
  sound: { title: t("tool.soundPractice"), text: t("ot.soundText") },
  compare: { title: t("tool.compare"), text: t("ot.compareText") },
});

/** Oral training ▾ — all four modes share one dialog. */
export function OralTrainingDialog({ mode }: { mode: keyof ReturnType<typeof MODES> }) {
  const [file, setFile] = useState<MediaFile | null>(null);
  const [live, setLive] = useState(false);
  const [monitor, setMonitor] = useState<string | null>(null);
  const voice = S.use((s) => s.voice);
  const m = MODES()[mode];
  const useLast = async () => {
    const p = st().lastRecording;
    if (!p) return toast(t("ot.nothingRec"), true);
    setFile({ name: baseName(p), path: p, url: await share(p) });
  };
  const start = () => {
    if (!file) return toast(t("ot.chooseFile"), true);
    const ids = targets();
    if (mode === "store") {
      send(ids, { t: "study_add", url: studentSrc(file), name: file.name });
      toast(t("ot.stored", { name: file.name, count: ids.length }));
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
      if (!id && !monitor) toast(t("ot.selListen"), true);
      return;
    }
    setMonitor(id);
    setVoice({ kind: "monitor", id });
  };
  return (
    <Dialog title={m.title} onClose={() => { if (live) stop(); closeDialog(); }} width={560}
      footer={<>
        {live && <button className={"btn" + (monitor ? " on" : " ghost")} onClick={listen}><Ear size={14} />{monitor ? t("ot.listening", { who: displayName(st().students[monitor]) }) : t("ot.listenSel")}</button>}
        <span className="spacer" />
        {live ? <button className="btn danger" onClick={stop}><Square size={14} />{t("ot.end")}</button>
          : <button className="btn" onClick={start}><Play size={14} />{t((mode === "store" ? "ot.store" : "ot.start") + (st().sel.length ? "Sel" : "All"))}</button>}
      </>}>
      <div className="muted">{m.text}</div>
      <div className="row">
        <input className="input grow" readOnly value={file?.name ?? ""} placeholder={t("ot.noFile")} />
        <button className="btn" disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} />{t("ot.browse")}</button>
        <button className="btn ghost" disabled={live} onClick={useLast}><Mic size={14} />{t("ot.last")}</button>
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
    if (!file) return toast(t("ot.chooseVideo"), true);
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
    <Dialog title={t("cin.title")} onClose={() => { if (live) stop(); closeDialog(); }} width={820}
      footer={<>
        <label className="check"><input type="checkbox" checked={full} disabled={live} onChange={(e) => setFull(e.target.checked)} />{t("cin.full")}</label>
        <span className="spacer" />
        {live ? <button className="btn danger" onClick={stop}><Square size={14} />{t("common.stop")}</button> : <button className="btn" onClick={start}><Play size={14} />{t("cin.play")}</button>}
      </>}>
      <MediaPlayer src={teacherSrc(file)} height={440} apiRef={sync.ref} extra={<button title={t("dl.open")} disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} /></button>} />
      <div className="muted small">{t("cin.hint")}</div>
    </Dialog>
  );
}

export function OralExamDialog() {
  const [minutes, setMinutes] = useState(0);
  const [dir, setDir] = useState("");
  const [file, setFile] = useState<MediaFile | null>(null);
  const [source, setSource] = useState<"file" | "device">("file");
  const [tip, setTip] = useState(t("oe.tipDefault"));
  const [sentence, setSentence] = useState(t("oe.sentenceDefault"));
  const [live, setLive] = useState(false);
  const [res, setRes] = useState<Record<string, string>>({});
  const [play, setPlay] = useState("");
  const students = S.use((s) => s.students);
  useEffect(() => {
    invoke<string>("default_dir", { kind: "OralExam" }).then((d) => setDir((x) => x || d));
    return onStudentMsg("uploaded", (id, m) => m.kind === "Oral" && setRes((r) => ({ ...r, [id]: m.path })));
  }, []);
  // default texts go as nothing, so each student reads them in its own language
  const own = (v: string, key: string) => (v === t(key) ? undefined : v);
  const begin = async () => {
    if (source === "file" && !file) return toast(t("oe.pickFile"), true);
    await invoke("set_upload_dir", { kind: "Oral", dir });
    setRes({});
    send(onlineIds(), { t: "view", v: "oral", id: Date.now(), tip: own(tip, "oe.tipDefault"), url: source === "file" && file ? studentSrc(file) : "", secs: minutes * 60 });
    if (source === "device") setVoice({ kind: "broadcast" });
    setLive(true);
  };
  const end = () => {
    send(onlineIds(), { t: "oral_stop" });
    if (st().voice.kind === "broadcast") setVoice({ kind: "none" });
    setLive(false);
  };
  return (
    <Dialog title={t("tool.oralExam")} onClose={() => { if (live) end(); closeDialog(); }} width={860} height="82vh"
      footer={<>
        <button className="btn ghost" disabled={live} onClick={() => send(onlineIds(), { t: "view", v: "oral", id: Date.now(), test: true, sentence: own(sentence, "oe.sentenceDefault") })}><Mic size={14} />{t("oe.testRec")}</button>
        <span className="spacer" />
        {live ? <button className="btn danger" onClick={end}><Square size={14} />{t("oe.endCollect")}</button> : <button className="btn" onClick={begin}><Play size={14} />{t("oe.begin")}</button>}
        <button className="btn ghost" onClick={() => invoke("open_path", { path: dir }).catch(toastErr)}><FolderOpen size={14} />{t("oe.openResults")}</button>
      </>}>
      <div className="muted small" style={{ whiteSpace: "pre-line" }}>{t("oe.help")}</div>
      <div className="row" style={{ alignItems: "stretch", flex: 1, minHeight: 0 }}>
        <div className="col" style={{ width: 240 }}>
          <b>{t("oe.resultAll")}</b>
          <div className="list grow">
            {onlineIds().map((id) => (
              <div key={id} className="item" onClick={() => res[id] && setPlay(res[id])}>
                <span className="ellipsis grow">{displayName(students[id])}</span><span className={res[id] ? "chip" : "muted small"}>{res[id] ? t("oe.received") : live ? t("oe.recording") : "—"}</span>
              </div>
            ))}
          </div>
          <div className="muted small">{t("oe.clickPlay")}</div>
          {play && <RecordingPlayer key={play} url={convertFileSrc(play)} />}
        </div>
        <div className="col grow">
          <MediaPlayer src={teacherSrc(file)} height={150} extra={<button title={t("dl.open")} disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} /></button>} />
          <fieldset><legend>{t("tool.exam")}</legend>
            <label className="row">{t("oe.duration")} <input className="input" style={{ width: 70 }} type="number" min={0} value={minutes} onChange={(e) => setMinutes(Math.max(0, +e.target.value))} /> {t("oe.minutes")}</label>
            <label className="row">{t("oe.source")}
              <label className="check"><input type="radio" checked={source === "file"} onChange={() => setSource("file")} />{t("oe.mediaFile")}</label>
              <label className="check"><input type="radio" checked={source === "device"} onChange={() => setSource("device")} />{t("oe.teacherVoice")}</label></label>
            <label className="row">{t("oe.saveTo")} <input className="input grow" value={dir} onChange={(e) => setDir(e.target.value)} /><button className="btn ghost sm" onClick={async () => { const d = await pickDir(); if (d) setDir(d); }}>{t("ot.browse")}</button></label>
          </fieldset>
          <label className="field">{t("oe.tip")}<textarea className="input" rows={2} value={tip} onChange={(e) => setTip(e.target.value)} /></label>
          <label className="field">{t("oe.sentence")}<textarea className="input" rows={2} value={sentence} onChange={(e) => setSentence(e.target.value)} /></label>
        </div>
      </div>
    </Dialog>
  );
}

/** Self-learning: give students a set of materials they can open and keep. */
export function StudyDialog() {
  const [items, setItems] = useState<{ name: string; path: string }[]>([]);
  const start = async () => {
    if (!items.length) return toast(t("st2.addFirst"), true);
    try {
      const shared = await Promise.all(items.map(async (x) => ({ name: x.name, url: await share(x.path) })));
      send(targets(), { t: "view", v: "study", items: shared });
      toast(t("sl.started", { count: targets().length }));
      closeDialog();
    } catch (e) {
      toastErr(e);
    }
  };
  return (
    <Dialog title={t("tool.study")} onClose={closeDialog} width={560}
      footer={<><button className="btn ghost" onClick={() => send(targets(), { t: "view", v: "none" })}>{t("sl.end")}</button><span className="spacer" /><button className="btn" onClick={start}><Play size={14} />{st().sel.length ? t("ot.startSel") : t("ot.startAll")}</button></>}>
      <div className="muted">{t("sl.hint")}</div>
      <button className="btn ghost" onClick={async () => setItems([...items, ...(await pickFiles({ multiple: true })).map((p) => ({ name: baseName(p), path: p }))])}><FolderOpen size={14} />{t("sl.add")}</button>
      <div className="list" style={{ minHeight: 120, maxHeight: 260 }}>
        {items.map((x, i) => <div key={i} className="item"><span className="ellipsis grow">{x.name}</span><button className="btn sm ghost" onClick={() => setItems(items.filter((_, j) => j !== i))}>{t("grp.remove")}</button></div>)}
      </div>
    </Dialog>
  );
}
