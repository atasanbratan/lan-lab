import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Crown, Play, Settings, Square } from "lucide-react";
import { invoke, labUrl } from "../../shared/tauri";
import { toast, useInterval } from "../../shared/ui";
import { displayName, G, openDialog, S, saveCfg, send, st, tBanner } from "../state";
import { onStudentMsg } from "../hub";
import { t } from "../../shared/i18n";

export const LEADER_PERMS = (): [string, string][] => [
  ["screen", t("gt.permScreen")],
  ["voice", t("gt.permVoice")],
  ["message", t("gt.permMsg")],
  ["files", t("gt.permFiles")],
];

/** Group teaching: saved groups each get a leader with permissions; the teacher rotates through leaders' desktops. */
export function GroupTeachPanel() {
  const groups = S.use((s) => s.cfg!.groups);
  const students = S.use((s) => s.students);
  const [sel, setSel] = useState(0);
  const [live, setLive] = useState(false);
  const [show, setShow] = useState(0);
  const g = groups[sel];
  const liveRef = useRef(live);
  liveRef.current = live;

  const leaders = groups.map((x) => x.leader).filter((x): x is string => !!x && !!students[x]?.online);
  const current = leaders[show % Math.max(1, leaders.length)];
  useInterval(() => setShow((n) => n + 1), live ? (st().cfg!.settings.leaderCycle ?? 10) * 1000 : null);
  useEffect(() => {
    if (!live || !current) return;
    send([current], { t: "thumbs", ms: 1000, w: 640, q: 50 });
    return () => void send([current], { t: "thumbs", ms: 0 });
  }, [live, current]);

  // relay leader actions to their group
  useEffect(() => {
    const groupOf = (id: string) => st().cfg!.groups.findIndex((x) => x.leader === id);
    const perm = (i: number, p: string) => (st().cfg!.groups[i].perms ?? []).includes(p);
    const members = (i: number) => st().cfg!.groups[i].members.filter((m) => m !== st().cfg!.groups[i].leader);
    const offs = [
      onStudentMsg("leader_cast", (id, m) => {
        const i = groupOf(id);
        if (i < 0 || !liveRef.current || !perm(i, "screen")) return;
        send([id], { t: "cast", on: !!m.on, group: G.FIRST_GROUP + i, fps: 5 });
        send(members(i), { t: "video", groups: m.on ? [G.FIRST_GROUP + i] : [] });
        send(members(i), m.on ? { t: "view", v: "screen", g: G.FIRST_GROUP + i, full: false, title: t("dl.whoScreen", { who: displayName(st().students[id]) }) } : { t: "view", v: "none" });
      }),
      onStudentMsg("leader_voice", (id, m) => {
        const i = groupOf(id);
        if (i < 0 || !liveRef.current || !perm(i, "voice")) return;
        send([id], { t: "audio", listen: [], talk: m.on ? [G.FIRST_GROUP + i] : [] });
        send(members(i), { t: "audio", listen: m.on ? [G.FIRST_GROUP + i] : [], talk: [] });
      }),
      onStudentMsg("leader_msg", (id, m) => {
        const i = groupOf(id);
        if (i >= 0 && liveRef.current && perm(i, "message")) send(members(i), { t: "chat", from: displayName(st().students[id]), text: String(m.text ?? "") });
      }),
      onStudentMsg("uploaded", (id, m) => {
        const i = groupOf(id);
        if (m.kind === "Group" && i >= 0 && liveRef.current && perm(i, "files")) invoke("send_files", { ids: members(i), paths: [m.path], dest: "", open: false });
      }),
    ];
    return () => offs.forEach((f) => f());
  }, []);

  const start = () => {
    const ready = groups.filter((x) => x.leader);
    if (!ready.length) return toast(t("gt.needLeader"), true);
    groups.forEach((x, i) => {
      const names = x.members.map((m) => displayName(st().students[m] ?? { id: m, info: { name: m } } as any));
      send(x.members, { t: "status", group: i + 1, members: names, ...tBanner("gt.banner", { name: x.name }) });
      if (x.leader) send([x.leader], { t: "leader", on: true, group: i + 1, name: x.name, perms: x.perms ?? [] });
    });
    setLive(true);
  };
  const stop = () => {
    groups.forEach((x, i) => {
      if (x.leader) {
        send([x.leader], { t: "leader", on: false });
        send([x.leader], { t: "cast", on: false });
      }
      send(x.members, { t: "status", group: null, members: [], banner: "" });
      send(x.members, { t: "video", groups: [] });
      send(x.members, { t: "audio", listen: [], talk: [] });
      send(x.members.filter((m) => m !== x.leader), { t: "view", v: "none" });
      void i;
    });
    setLive(false);
  };
  useEffect(() => {
    window.addEventListener("lanlab-stop", stop);
    return () => window.removeEventListener("lanlab-stop", stop);
  });
  const setGroup = (p: Partial<(typeof groups)[0]>) => saveCfg({ groups: groups.map((x, i) => (i === sel ? { ...x, ...p } : x)) });

  return (
    <>
      {!groups.length && <div className="card"><div className="muted">{t("gt.noGroups")}</div><button className="btn" onClick={() => openDialog("groups")}><Settings size={14} />{t("tool.groupMgmt")}</button></div>}
      {groups.length > 0 && (
        <div className="card">
          <div className="list" style={{ maxHeight: 160 }}>
            {groups.map((x, i) => (
              <div key={i} className={"item" + (i === sel ? " sel" : "")} onClick={() => setSel(i)}>
                <b>{x.name}</b><span className="muted ellipsis grow">{t("gt.members", { count: x.members.length })}</span>
                {x.leader && <span className="chip"><Crown size={11} />{displayName(students[x.leader] ?? ({ id: x.leader, info: { name: "?" } } as any))}</span>}
              </div>
            ))}
          </div>
          {g && (
            <>
              <label className="field">{t("gt.leader")}
                <select className="input" value={g.leader ?? ""} disabled={live} onChange={(e) => setGroup({ leader: e.target.value || undefined })}>
                  <option value="">{t("gt.none")}</option>
                  {g.members.map((m) => <option key={m} value={m}>{students[m] ? displayName(students[m]) : m}</option>)}
                </select>
              </label>
              <div className="small muted">{t("gt.perms")}</div>
              {LEADER_PERMS().map(([k, l]) => (
                <label key={k} className="check"><input type="checkbox" disabled={live} checked={(g.perms ?? []).includes(k)}
                  onChange={(e) => setGroup({ perms: e.target.checked ? [...(g.perms ?? []), k] : (g.perms ?? []).filter((p) => p !== k) })} />{l}</label>
              ))}
              <button className="btn ghost sm" disabled={live} onClick={() => setGroup({ perms: LEADER_PERMS().map((p) => p[0]) })}>{t("gt.allowAll")}</button>
            </>
          )}
        </div>
      )}
      {live && (
        <div className="card">
          <h4>{t("gt.desktops")}</h4>
          <div className="row">
            <button className="btn icon ghost" onClick={() => setShow(show - 1 + leaders.length)}><ChevronLeft size={15} /></button>
            <b className="grow" style={{ textAlign: "center" }}>{current ? displayName(students[current]) : "—"}</b>
            <button className="btn icon ghost" onClick={() => setShow(show + 1)}><ChevronRight size={15} /></button>
          </div>
          {current && <img alt="" style={{ width: "100%", borderRadius: 8, background: "#000", aspectRatio: "16/10", objectFit: "contain" }} src={labUrl(`thumb/${current}?${students[current]?.thumbAt ?? 0}`)} />}
        </div>
      )}
      {live
        ? <button className="btn danger" onClick={stop}><Square size={14} />{t("gc.endAll")}</button>
        : <button className="btn" onClick={start} disabled={!groups.length}><Play size={14} />{t("gc.startAll")}</button>}
    </>
  );
}
