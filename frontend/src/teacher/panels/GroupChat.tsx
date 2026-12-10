import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Play, Square } from "lucide-react";
import { toast, useInterval } from "../../shared/ui";
import { displayName, onlineIds, S, send, set, setVoice, st, Voice } from "../state";

type How = "row" | "col" | "fixed" | "random";

/** Cluster online students into groups by seat row/column, saved groups, or at random. */
export function makeGroups(how: How, size: number): string[][] {
  const ids = onlineIds();
  const lay = st().cfg!.layout;
  if (how === "fixed") return st().cfg!.groups.map((g) => g.members.filter((id) => ids.includes(id))).filter((g) => g.length);
  if (how === "random") {
    const r = [...ids].sort(() => Math.random() - 0.5);
    const out: string[][] = [];
    for (let i = 0; i < r.length; i += size) out.push(r.slice(i, i + size));
    if (out.length > 1 && out[out.length - 1].length === 1) out[out.length - 2].push(...out.pop()!);
    return out;
  }
  const key = (id: string) => (how === "row" ? lay[id]?.y : lay[id]?.x) ?? 0;
  const sorted = [...ids].sort((a, b) => key(a) - key(b));
  const out: string[][] = [];
  for (const id of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(key(last[0]) - key(id)) < 60) last.push(id);
    else out.push([id]);
  }
  return out;
}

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
    const g = makeGroups(how, size);
    if (!g.length) return toast(how === "fixed" ? "No saved groups — use Group teaching → Group management" : "No online students", true);
    setGroups(g);
    setCur(0);
  };
  const start = () => {
    if (!groups.length) return toast("Make groups first", true);
    groups.forEach((g, i) => g.forEach((id) => send([id], { t: "status", group: i + 1, members: g.filter((x) => x !== id).map((x) => displayName(st().students[x])), banner: `Group chat — group ${i + 1}` })));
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
        <h4>How to group</h4>
        {([["row", "By row (seat layout)"], ["col", "By column (seat layout)"], ["fixed", "Use fixed groups (Group management)"], ["random", "Random"]] as [How, string][]).map(([k, l]) => (
          <label key={k} className="check"><input type="radio" name="how" checked={how === k} onChange={() => setHow(k)} disabled={live} />{l}</label>
        ))}
        {how === "random" && <label className="row">Students per group <input className="input" style={{ width: 70 }} type="number" min={2} max={30} value={size} onChange={(e) => setSize(Math.min(30, Math.max(2, +e.target.value)))} /></label>}
        <button className="btn ghost" disabled={live} onClick={group}>Make groups</button>
      </div>
      {groups.length > 0 && (
        <div className="card">
          <h4>Groups ({groups.length})</h4>
          <div className="row">
            <button className="btn icon ghost" title="First group" onClick={() => go(0)}><ChevronsLeft size={15} /></button>
            <button className="btn icon ghost" title="Previous group" onClick={() => go(cur - 1)}><ChevronLeft size={15} /></button>
            <b className="grow" style={{ textAlign: "center", color: mode !== "none" && live ? "#ca8a04" : undefined }}>Group {cur + 1}</b>
            <button className="btn icon ghost" title="Next group" onClick={() => go(cur + 1)}><ChevronRight size={15} /></button>
            <button className="btn icon ghost" title="Last group" onClick={() => go(groups.length - 1)}><ChevronsRight size={15} /></button>
          </div>
          <div className="list" style={{ maxHeight: 180 }}>
            {groups.map((g, i) => (
              <div key={i} className={"item" + (i === cur ? " sel" : "")} onClick={() => setCur(i)}>
                <span className="chip">{i + 1}</span><span className="ellipsis">{g.map((id) => displayName(students[id])).join(", ")}</span>
              </div>
            ))}
          </div>
          <label className="check"><input type="checkbox" checked={mode === "listen"} onChange={(e) => setMode(e.target.checked ? "listen" : "none")} disabled={!live} />Monitor current group (they can't hear you)</label>
          <label className="check"><input type="checkbox" checked={mode === "join"} onChange={(e) => setMode(e.target.checked ? "join" : "none")} disabled={!live} />Join current group</label>
          <label className="check"><input type="checkbox" checked={cycle} onChange={(e) => setCycle(e.target.checked)} disabled={!live} />Cycle through groups</label>
        </div>
      )}
      {live
        ? <button className="btn danger" onClick={stop}><Square size={14} />End all groups</button>
        : <button className="btn" onClick={start}><Play size={14} />Start all groups</button>}
    </>
  );
}
