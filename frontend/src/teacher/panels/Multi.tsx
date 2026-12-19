import { useEffect, useState } from "react";
import { FolderOpen, Headphones, Radio, Square, UserPlus } from "lucide-react";
import { MediaPlayer, toast } from "../../shared/ui";
import { isVideo } from "../../shared/tauri";
import { send, set, st, targets } from "../state";
import { chooseMedia, MediaFile, studentSrc, teacherSrc, useMediaSync } from "./media";
import { t } from "../../shared/i18n";

type Grp = { file: MediaFile | null; ids: string[] };
const N = 4;

function GroupCard({ i, g, live, onChange }: { i: number; g: Grp; live: boolean; onChange: (g: Grp) => void }) {
  const [preview, setPreview] = useState(false);
  const [join, setJoin] = useState(false);
  const sync = useMediaSync(() => g.ids, live && !!g.file);
  return (
    <div className="card" style={{ background: "#111827", color: "#e5e7eb", borderColor: "#111827" }}>
      <div className="row"><b>{t("grp.groupN", { n: i + 1 })}</b><span className="ellipsis grow muted">{g.file?.name ?? t("mb.noFile")}</span><span className="chip">{t("mb.nStudents", { count: g.ids.length })}</span></div>
      <div className="row wrap">
        <button className="btn sm" disabled={live} onClick={async () => { const f = await chooseMedia(); if (f) onChange({ ...g, file: f }); }}><FolderOpen size={13} />{t("ot.browse")}</button>
        <button className="btn sm" disabled={live} onClick={() => {
          const ids = targets(true);
          if (!ids.length) return toast(t("tb.needStudents"), true);
          onChange({ ...g, ids });
        }}><UserPlus size={13} />{t("mb.specify")}</button>
        <button className="btn sm ghost" disabled={!g.file} onClick={() => setPreview(!preview)}>{preview ? t("mb.hide") : t("mb.preview")}</button>
        {live && g.file && <button className={"btn sm" + (join ? " on" : "")} onClick={() => { setJoin(!join); setPreview(true); }}><Headphones size={13} />{t("mb.join")}</button>}
      </div>
      {(preview || live) && g.file && <MediaPlayer src={teacherSrc(g.file)} height={preview ? 230 : 96} muted={live && !join} apiRef={sync.ref} autoPlay={live} />}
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
    if (!groups.some((g) => g.file && g.ids.length)) return toast(t("mb.giveFile"), true);
    groups.forEach((g, i) => g.file && g.ids.length && send(g.ids, { t: "view", v: "media", url: studentSrc(g.file!), video: isVideo(g.file!.name), full: isVideo(g.file!.name), title: t("mb.groupTitle", { n: i + 1, name: g.file!.name }), autoplay: true }));
    setLive(true);
  };
  return (
    <>
      {groups.map((g, i) => <GroupCard key={i} i={i} g={g} live={live} onChange={(n) => setGroups(groups.map((x, j) => (j === i ? n : { ...x, ids: x.ids.filter((id) => !n.ids.includes(id)) })))} />)}
      <div className="row">
        {live
          ? <button className="btn danger grow" onClick={stop}><Square size={14} />{t("mb.stop")}</button>
          : <button className="btn grow" onClick={start}><Radio size={15} />{t("mb.start")}</button>}
      </div>
      <div className="muted small">{st().sel.length ? t("mb.hint") : t("mb.hintNoSel")}</div>
    </>
  );
}
