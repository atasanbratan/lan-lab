import { useEffect, useState } from "react";
import { Drama, FolderOpen, MessageSquare, Radio, Square, UserPlus } from "lucide-react";
import { MediaPlayer, toast } from "../../shared/ui";
import { isVideo } from "../../shared/tauri";
import { displayName, onlineIds, openDialog, S, send, set, setVoice, targets, tBanner } from "../state";
import { chooseMedia, MediaFile, studentSrc, teacherSrc, useMediaSync } from "./media";
import { t } from "../../shared/i18n";

/** Role play / dubbing: students voice characters over the muted clip. */
export function RolePlayPanel() {
  const [file, setFile] = useState<MediaFile | null>(null);
  const [actors, setActors] = useState<string[]>([]);
  const [playing, setPlaying] = useState(false);
  const [acting, setActing] = useState(false);
  const students = S.use((s) => s.students);
  const sync = useMediaSync(onlineIds, playing, () => ({ muted: acting }));
  useEffect(() => set({ tags: Object.fromEntries(actors.map((id, i) => [id, "R" + (i + 1)])) }), [actors]);
  const endActing = () => {
    setActing(false);
    setVoice({ kind: "none" });
    if (acting) send(actors, { t: "status", banner: "" }); // else "Your turn" stays on the actors' screens
  };
  const stopAll = () => {
    setPlaying(false);
    endActing();
    send("all", { t: "view", v: "none" });
  };
  useEffect(() => {
    window.addEventListener("lanlab-stop", stopAll);
    return () => window.removeEventListener("lanlab-stop", stopAll);
  });
  const play = () => {
    if (!file) return toast(t("rpl.chooseMedia"), true);
    send(onlineIds(), { t: "view", v: "media", url: studentSrc(file), video: isVideo(file.name), full: false, title: file.name, muted: false });
    setPlaying(true);
  };
  const act = () => {
    if (acting) return endActing();
    const ids = targets(true).length ? targets(true) : actors;
    if (!ids.length) return toast(t("rpl.selActors"), true);
    setActors(ids);
    setActing(true);
    setVoice({ kind: "roleplay", actors: ids });
    send(ids, { t: "status", ...tBanner("rpl.yourTurn") });
  };
  return (
    <>
      <MediaPlayer src={teacherSrc(file)} height={250} apiRef={sync.ref} muted={acting} extra={<button title={t("ip.openFile")} disabled={playing} onClick={async () => setFile(await chooseMedia())}><FolderOpen size={14} /></button>} />
      <div className="card">
        <div className="row"><span className="muted">{t("oe.mediaFile")}</span><span className="ellipsis grow">{file?.name ?? "—"}</span></div>
        <div className="row"><span className="muted">{t("rpl.actors")}</span><span className="ellipsis grow">{actors.map((id) => displayName(students[id])).join(", ") || "—"}</span></div>
        <div className="row wrap">
          <button className="btn ghost" onClick={() => setActors(targets(true))}><UserPlus size={14} />{t("rpl.selStudents")}</button>
          <button className="btn ghost" onClick={() => openDialog("notice", { text: t("rpl.roles") + "\n" + actors.map((id, i) => `R${i + 1} ${displayName(students[id])}: `).join("\n") })}><MessageSquare size={14} />{t("rpl.release")}</button>
        </div>
        <div className="row">
          {playing
            ? <button className="btn danger grow" onClick={stopAll}><Square size={14} />{t("common.stop")}</button>
            : <button className="btn grow" onClick={play}><Radio size={14} />{t("cin.play")}</button>}
          <button className={"btn grow" + (acting ? " on" : "")} disabled={!playing} onClick={act}><Drama size={14} />{acting ? t("rpl.stop") : t("rpl.start")}</button>
        </div>
        <div className="muted small">{t("rpl.hint")}</div>
      </div>
    </>
  );
}
