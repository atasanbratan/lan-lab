import { useEffect, useState } from "react";
import { FolderOpen, MessageCircle, Play, Square, Volume2 } from "lucide-react";
import { MediaPlayer, toast } from "../../shared/ui";
import { isVideo } from "../../shared/tauri";
import { displayName, onlineIds, S, send, set, setVoice, st, targets, tBanner } from "../state";
import { chooseMedia, MediaFile, studentSrc, teacherSrc, useMediaSync } from "./media";
import { t } from "../../shared/i18n";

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
    if (!id) return toast(t("ip.selStudent"), true);
    if (!file && !teacherSource) return toast(t("ip.chooseMedia"), true);
    setTranslator(id);
    set({ tags: { [id]: "T" } });
    const name = displayName(st().students[id]);
    const others = onlineIds().filter((x) => x !== id);
    if (file) {
      const base = { t: "view", v: "media", url: studentSrc(file), video: isVideo(file.name), full: false, title: file.name };
      send([id], { ...base, muted: false, ...tBanner("ip.please") });
      send(others, { ...base, muted: true, ...tBanner("ip.interpreterIs", { name }), allowOriginal: true });
    } else {
      send([id], { t: "status", ...tBanner("ip.pleaseTeacher") });
      send(others, { t: "status", ...tBanner("ip.interpreterIs", { name }) });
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
      <MediaPlayer src={teacherSrc(file)} height={260} apiRef={sync.ref} extra={<button title={t("ip.openFile")} disabled={live} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} /></button>} />
      <div className="card">
        <div className="row"><span className="muted">{t("ip.interpreter")}</span><b>{translator ? displayName(students[translator]) : t("ip.selectOne")}</b></div>
        <label className="check"><input type="checkbox" checked={teacherSource} onChange={(e) => {
          setTS(e.target.checked);
          if (translator) {
            send([translator], { t: "media", muted: e.target.checked });
            apply(translator, e.target.checked, comment);
          }
        }} /><Volume2 size={14} />{t("ip.teacherSpeech")}</label>
        <div className="row wrap">
          {live
            ? <button className="btn danger grow" onClick={stop} style={{ flex: "1 1 auto" }}><Square size={14} />{t("ip.stop")}</button>
            : <button className="btn grow" onClick={begin} style={{ flex: "1 1 auto" }}><Play size={14} />{t("ip.begin")}</button>}
          <button className={"btn" + (comment ? " on" : " ghost")} disabled={!live} onClick={() => {
            const c = !comment;
            setComment(c);
            if (c) sync.el.current?.pause();
            apply(translator!, teacherSource, c);
          }}><MessageCircle size={14} />{comment ? t("ip.endComments") : t("ip.comments")}</button>
        </div>
        <div className="muted small">{t("ip.hint")}</div>
      </div>
    </>
  );
}
