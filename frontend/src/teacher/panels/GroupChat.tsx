import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Play, Square } from "lucide-react";
import { toast, useInterval } from "../../shared/ui";
import { displayName, onlineIds, S, send, set, setVoice, st, tBanner, Voice } from "../state";
import { How, makeGroups } from "../logic/groups.ts";
import { t } from "../../shared/i18n";

export function GroupChatPanel() {
  const [how, setHow] = useState<How>("row");
  const [size, setSize] = useState(4);
  const [groups, setGroups] = useState<string[][]>([]);
  const [cur, setCur] = useState(0);
  const [mode, setMode] = useState<"none" | "listen" | "join">("none");
  const [cycle, setCycle] = useState(false);
  const voice = S.use((s) => s.voice);
  const students = S.use((s) => s.students);
  const live = voice.kind === "groups";

  useEffect(() => set({ tags: Object.fromEntries(groups.flatMap((g, i) => g.map((id) => [id, String(i + 1)]))) }), [groups]);
  const apply = (c: number, m: typeof mode) => {
    const v: Voice = { kind: "groups", groups, listen: m === "listen" ? c : null, join: m === "join" ? c : null };
    setVoice(v);
  };
  useEffect(() => {
    if (live) apply(cur, mode);
  }, [cur, mode]);
  useInterval(() => setCur((c) => (c + 1) % Math.max(1, groups.length)), live && cycle ? (st().cfg!.settings.groupCycle ?? 15) * 1000 : null);
  useEffect(() => {
    if (cycle && mode === "none") setMode("listen");
  }, [cycle]);

  const group = () => {
    const g = makeGroups(how, size, onlineIds(), st().cfg!.layout, st().cfg!.groups);
    if (!g.length) return toast(how === "fixed" ? t("gc.noSaved") : t("nt.noOnline"), true);
    setGroups(g);
    setCur(0);
  };
  const start = () => {
    if (!groups.length) return toast(t("gc.makeFirst"), true);
    groups.forEach((g, i) => g.forEach((id) => send([id], { t: "status", group: i + 1, members: g.filter((x) => x !== id).map((x) => displayName(st().students[x])), ...tBanner("gc.banner", { n: i + 1 }) })));
    apply(cur, mode);
  };
  const stop = () => {
    setVoice({ kind: "none" });
    send("all", { t: "status", group: null, members: [], banner: "" });
  };
  const go = (n: number) => setCur(Math.max(0, Math.min(groups.length - 1, n)));
  return (
    <>
      <div className="card">
        <h4>{t("gc.how")}</h4>
        {([["row", t("gc.byRow")], ["column", t("gc.byCol")], ["fixed", t("gc.fixed")], ["random", t("gc.random")]] as [How, string][]).map(([k, l]) => (
          <label key={k} className="check"><input type="radio" name="how" checked={how === k} onChange={() => setHow(k)} disabled={live} />{l}</label>
        ))}
        {how === "random" && <label className="row">{t("grp.perGroup")} <input className="input" style={{ width: 70 }} type="number" min={2} max={30} value={size} onChange={(e) => setSize(Math.min(30, Math.max(2, +e.target.value)))} /></label>}
        <button className="btn ghost" disabled={live} onClick={group}>{t("gc.make")}</button>
      </div>
      {groups.length > 0 && (
        <div className="card">
          <h4>{t("gc.groups", { n: groups.length })}</h4>
          <div className="row">
            <button className="btn icon ghost" title={t("gc.first")} onClick={() => go(0)}><ChevronsLeft size={15} /></button>
            <button className="btn icon ghost" title={t("gc.prev")} onClick={() => go(cur - 1)}><ChevronLeft size={15} /></button>
            <b className="grow" style={{ textAlign: "center", color: mode !== "none" && live ? "#ca8a04" : undefined }}>{t("grp.groupN", { n: cur + 1 })}</b>
            <button className="btn icon ghost" title={t("gc.next")} onClick={() => go(cur + 1)}><ChevronRight size={15} /></button>
            <button className="btn icon ghost" title={t("gc.last")} onClick={() => go(groups.length - 1)}><ChevronsRight size={15} /></button>
          </div>
          <div className="list" style={{ maxHeight: 180 }}>
            {groups.map((g, i) => (
              <div key={i} className={"item" + (i === cur ? " sel" : "")} onClick={() => setCur(i)}>
                <span className="chip">{i + 1}</span><span className="ellipsis">{g.map((id) => displayName(students[id])).join(", ")}</span>
              </div>
            ))}
          </div>
          <label className="check"><input type="checkbox" checked={mode === "listen"} onChange={(e) => setMode(e.target.checked ? "listen" : "none")} disabled={!live} />{t("gc.monitor")}</label>
          <label className="check"><input type="checkbox" checked={mode === "join"} onChange={(e) => setMode(e.target.checked ? "join" : "none")} disabled={!live} />{t("gc.join")}</label>
          <label className="check"><input type="checkbox" checked={cycle} onChange={(e) => setCycle(e.target.checked)} disabled={!live} />{t("gc.cycle")}</label>
        </div>
      )}
      {live
        ? <button className="btn danger" onClick={stop}><Square size={14} />{t("gc.endAll")}</button>
        : <button className="btn" onClick={start}><Play size={14} />{t("gc.startAll")}</button>}
    </>
  );
}
