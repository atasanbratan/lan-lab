import { useEffect, useRef, useState } from "react";
import { Hand, Lock, Mic, MonitorOff, TriangleAlert } from "lucide-react";
import { invoke, labUrl, pickFile, pickSave } from "../shared/tauri";
import { confirm, prompt, toast, toastErr, useInterval } from "../shared/ui";
import { displayName, openDialog, patchStudent, S, saveCfg, send, set, setVoice, st, Student, talkingIds, targets } from "./state";
import { lockInput, lockScreen } from "./Toolbar";

type Ctx = { x: number; y: number; id?: string };

export function Stage() {
  const view = S.use((s) => s.view);
  const panel = S.use((s) => s.panel);
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const wall = panel === "monitor";
  return (
    <div className="stage" onContextMenu={(e) => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY }); }}>
      {wall ? <Thumbs wall /> : view === "list" ? <ListView onCtx={setCtx} /> : view === "thumbs" ? <Thumbs /> : <Icons onCtx={setCtx} />}
      {ctx && <ContextMenu at={ctx} onClose={() => setCtx(null)} />}
    </div>
  );
}

function Badges({ s, talking }: { s: Student; talking: boolean }) {
  const tag = S.use((x) => x.tags[s.id]);
  return (
    <>
      {tag && <span className="tag">{tag}</span>}
      <span className="badges">
        {s.hand && <span className="badge hand" title="Asking for help"><Hand size={12} /></span>}
        {talking && <span className="badge talk" title="Speaking"><Mic size={12} /></span>}
        {s.locked && <span className="badge lock" title="Locked"><Lock size={11} /></span>}
        {s.score != null && <span className="badge score" title="Score">{s.score}</span>}
        {s.wayland && <span className="badge" title={"Wayland session: screen view, broadcast and locking don't work.\nOn this computer, log out and pick 'Ubuntu on Xorg' at the login screen."}><TriangleAlert size={11} /></span>}
      </span>
    </>
  );
}

function Icons({ onCtx }: { onCtx: (c: Ctx) => void }) {
  const students = S.use((s) => s.students);
  const order = S.use((s) => s.order);
  const sel = S.use((s) => s.sel);
  const layout = S.use((s) => s.cfg!.layout);
  const locked = S.use((s) => !!s.cfg!.lockIcons);
  S.use((s) => s.voice);
  const talking = talkingIds();
  const [rubber, setRubber] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);
  const [, force] = useState(0);
  const canvas = useRef<HTMLDivElement>(null);

  const pos = (e: React.MouseEvent | MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const down = (e: React.MouseEvent, id?: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = pos(e);
    if (!id) {
      if (!e.ctrlKey && !e.shiftKey) set({ sel: [] });
      setRubber({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      return;
    }
    if (e.ctrlKey) set({ sel: sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id] });
    else if (e.shiftKey) set({ sel: [...new Set([...sel, id])] });
    else if (!sel.includes(id)) set({ sel: [id] });
    const l = layout[id];
    if (!locked && l) drag.current = { id, dx: p.x - l.x, dy: p.y - l.y, moved: false };
  };

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!canvas.current) return;
      const p = pos(e);
      if (drag.current) {
        const d = drag.current;
        const l = st().cfg!.layout[d.id];
        l.x = Math.max(0, Math.round((p.x - d.dx) / 8) * 8);
        l.y = Math.max(0, Math.round((p.y - d.dy) / 8) * 8);
        d.moved = true;
        force((n) => n + 1);
      } else if (rubber) setRubber({ ...rubber, x1: p.x, y1: p.y });
    };
    const up = () => {
      if (drag.current?.moved) saveCfg({ layout: st().cfg!.layout });
      drag.current = null;
      if (rubber) {
        const [x0, x1] = [Math.min(rubber.x0, rubber.x1), Math.max(rubber.x0, rubber.x1)];
        const [y0, y1] = [Math.min(rubber.y0, rubber.y1), Math.max(rubber.y0, rubber.y1)];
        if (x1 - x0 > 4 || y1 - y0 > 4) {
          const hit = order.filter((id) => {
            const l = layout[id];
            return l && l.x + 104 > x0 && l.x < x1 && l.y + 96 > y0 && l.y < y1;
          });
          set((s) => ({ sel: [...new Set([...s.sel, ...hit])] }));
        }
        setRubber(null);
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [rubber, layout, order]);

  const rename = async (s: Student) => {
    if (st().cfg!.settings.allowRename === false) return;
    const n = await prompt("Nickname", { label: `Display name for ${s.info.host}`, value: displayName(s) });
    if (n == null) return;
    const lay = { ...st().cfg!.layout, [s.id]: { ...st().cfg!.layout[s.id], nick: n.trim() || undefined } };
    saveCfg({ layout: lay });
  };

  const maxY = Math.max(0, ...order.map((id) => layout[id]?.y ?? 0)) + 140;
  const maxX = Math.max(0, ...order.map((id) => layout[id]?.x ?? 0)) + 140;
  return (
    <div className="canvas" ref={canvas} style={{ width: maxX, height: maxY }} onMouseDown={(e) => down(e)}>
      {order.length === 0 && (
        <div className="hint"><div><b>Waiting for students…</b>Install LanLab Student on each PC, then connect them once with<br /><b>Add computers</b> in the status bar. Students appear here automatically.</div></div>
      )}
      {order.map((id) => {
        const s = students[id];
        const l = layout[id];
        if (!s || !l) return null;
        return (
          <div key={id} className={"tile" + (sel.includes(id) ? " sel" : "") + (s.online && !s.offline ? "" : " off")}
            style={{ left: l.x, top: l.y }} onMouseDown={(e) => down(e, id)} onDoubleClick={() => rename(s)}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!sel.includes(id)) set({ sel: [id] }); onCtx({ x: e.clientX, y: e.clientY, id }); }}
            title={`${displayName(s)}\n${s.info.host} · ${s.info.ip}\n${s.info.os}`}>
            <div className="pc">
              <div className="scr">{!s.online && <MonitorOff size={18} color="#8b93a3" />}</div>
              <div className="stand" />
              <Badges s={s} talking={talking.has(id)} />
            </div>
            <div className="name">{displayName(s)}</div>
          </div>
        );
      })}
      {rubber && <div className="rubber" style={{ left: Math.min(rubber.x0, rubber.x1), top: Math.min(rubber.y0, rubber.y1), width: Math.abs(rubber.x1 - rubber.x0), height: Math.abs(rubber.y1 - rubber.y0) }} />}
    </div>
  );
}

function ListView({ onCtx }: { onCtx: (c: Ctx) => void }) {
  const students = S.use((s) => s.students);
  const order = S.use((s) => s.order);
  const sel = S.use((s) => s.sel);
  const tags = S.use((s) => s.tags);
  return (
    <div className="stage-list">
      <table className="grid">
        <thead><tr><th>Name</th><th>Computer</th><th>User</th><th>IP</th><th>Status</th><th>Group</th><th>Score</th><th>OS</th></tr></thead>
        <tbody>
          {order.map((id) => {
            const s = students[id];
            return (
              <tr key={id} className={sel.includes(id) ? "sel" : ""}
                onMouseDown={(e) => set({ sel: e.ctrlKey ? (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]) : [id] })}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onCtx({ x: e.clientX, y: e.clientY, id }); }}>
                <td>{displayName(s)}</td><td>{s.info.host}</td><td>{s.info.user}</td><td>{s.info.ip}</td>
                <td>{s.online ? (s.offline ? "Logged out" : s.hand ? "✋ Help" : "Online") : "Offline"}</td>
                <td>{tags[id] ?? ""}</td><td>{s.score ?? ""}</td><td className="muted">{s.info.os}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Live screen thumbnails; `wall` = Screen Monitoring (paged, optionally rotating). */
export function Thumbs({ wall }: { wall?: boolean }) {
  const students = S.use((s) => s.students);
  const order = S.use((s) => s.order);
  const sel = S.use((s) => s.sel);
  const mon = S.use((s) => s.cfg!.settings);
  const per = wall ? mon.monCount ?? 4 : 999;
  const cols = wall ? Math.ceil(Math.sqrt(per)) : 0;
  const pool = (wall && sel.length ? sel : order).filter((id) => students[id]?.online);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(pool.length / per));
  const shown = pool.slice((page % pages) * per, (page % pages) * per + per);
  useInterval(() => setPage((p) => p + 1), wall && mon.monCycle ? (mon.monInterval ?? 10) * 1000 : null);
  const key = shown.join(",");
  useEffect(() => {
    const big = wall && per <= 4;
    send(shown, { t: "thumbs", ms: wall ? 1000 : 3000, w: big ? 960 : 480, q: 50 });
    return () => void send(shown, { t: "thumbs", ms: 0 });
  }, [key, wall]);
  return (
    <div className="thumbs" style={{ gridTemplateColumns: wall ? `repeat(${cols}, 1fr)` : "repeat(auto-fill, minmax(240px, 1fr))" }}>
      {shown.map((id) => {
        const s = students[id];
        return (
          <div key={id} className={"thumb" + (sel.includes(id) ? " sel" : "")} onMouseDown={() => set({ sel: [id] })} onDoubleClick={() => set({ control: id })}>
            <div className="img" style={{ backgroundImage: s.thumbAt ? `url(${labUrl(`thumb/${id}?${s.thumbAt}`)})` : undefined }}>{!s.thumbAt && "Waiting for screen…"}</div>
            <div className="cap">{s.hand && <Hand size={12} color="#fb923c" />}{s.locked && <Lock size={12} color="#f87171" />}<span className="ellipsis">{displayName(s)}</span><span className="spacer" /><span className="muted">{s.info.ip}</span></div>
          </div>
        );
      })}
      {!shown.length && <div className="muted" style={{ color: "#8b93a3" }}>No online students to show.</div>}
    </div>
  );
}

// ---------------- context menu ----------------

function ContextMenu({ at, onClose }: { at: Ctx; onClose: () => void }) {
  useEffect(() => {
    const c = () => onClose();
    setTimeout(() => window.addEventListener("click", c, { once: true }));
    return () => window.removeEventListener("click", c);
  }, [onClose]);
  const one = at.id;
  const items: ([string, () => void] | "-")[] = [
    ...(one ? ([
      ["View submitted files", () => openDialog("submitted")],
      ["Student demo (show their screen)", () => openDialog("studentDemo", { id: one })],
      ["Intercom (talk with student)", () => setVoice({ kind: "intercom", id: one, listenIn: !!st().cfg!.settings.listenIn })],
      ["Remote control", () => set({ control: one })],
      ["Send message", () => openDialog("chat", { ids: targets(true) })],
      ["Transfer files", () => openDialog("transfer")],
      "-",
      ["Lock screen", () => lockScreen(true)],
      ["Unlock screen", () => lockScreen(false)],
      ["Lock keyboard and mouse", () => lockInput(true)],
      ["Unlock keyboard and mouse", () => lockInput(false)],
      ["Change student channel…", changeChannel],
      ["Student details", () => openDialog("studentInfo", { id: one })],
      "-",
    ] as [string, () => void][]) : []),
    ["Select all", () => set({ sel: st().order.filter((id) => st().students[id].online) })],
    ["Clear offline students", clearOffline],
    ["Clear raised hands", () => Object.values(st().students).forEach((s) => s.hand && patchStudent(s.id, { hand: false }))],
    ["Synchronize system time", () => send("all", { t: "time", ms: Date.now() })],
    "-",
    ["Arrange by name", () => arrange("name")],
    ["Arrange by status", () => arrange("status")],
    ["Align icons", () => arrange("align")],
    [st().cfg!.lockIcons ? "Unlock icon positions" : "Lock icon positions", () => saveCfg({ lockIcons: !st().cfg!.lockIcons })],
    "-",
    ["Save class model…", saveModel],
    ["Load class model…", loadModel],
    ["Reset class model", resetModel],
  ];
  return (
    <div className="menu" style={{ left: Math.min(at.x, innerWidth - 240), top: Math.min(at.y, innerHeight - items.length * 31 - 20), maxHeight: "90vh", overflow: "auto" }}>
      {items.map((m, i) => (m === "-" ? <div key={i} className="sep" /> : <button key={i} onClick={() => { onClose(); m[1](); }}>{m[0]}</button>))}
    </div>
  );
}

async function changeChannel() {
  const ids = targets(true);
  const v = await prompt("Change student channel", { label: `New channel (1-255) for ${ids.length} student(s). They will leave this class.`, value: String(st().cfg!.channel) });
  const ch = Number(v);
  if (v && ch >= 1 && ch <= 255) send(ids, { t: "channel", ch });
}

function clearOffline() {
  set((s) => {
    const students = Object.fromEntries(Object.entries(s.students).filter(([, x]) => x.online));
    return { students, order: s.order.filter((id) => students[id]), sel: s.sel.filter((id) => students[id]) };
  });
}

function arrange(how: "name" | "status" | "align") {
  const s = st();
  const lay = { ...s.cfg!.layout };
  let ids = [...s.order];
  if (how === "align") {
    ids.forEach((id) => lay[id] && (lay[id] = { ...lay[id], x: Math.round(lay[id].x / 120) * 120 + 24, y: Math.round(lay[id].y / 118) * 118 + 24 }));
  } else {
    if (how === "name") ids.sort((a, b) => displayName(s.students[a]).localeCompare(displayName(s.students[b]), undefined, { numeric: true }));
    else ids.sort((a, b) => Number(s.students[b].online) - Number(s.students[a].online));
    const perRow = Math.max(1, Math.floor((innerWidth - 400) / 120));
    ids.forEach((id, i) => (lay[id] = { ...lay[id], x: (i % perRow) * 120 + 24, y: Math.floor(i / perRow) * 118 + 24 }));
  }
  saveCfg({ layout: lay });
}

async function saveModel() {
  const p = await pickSave("classroom.lanlab-class.json", [{ name: "Class model", extensions: ["json"] }]);
  if (!p) return;
  const s = st();
  const model = { layout: s.cfg!.layout, students: Object.fromEntries(s.order.map((id) => [id, { host: s.students[id].info.host, sid: s.students[id].sid, login: s.students[id].login }])) };
  await invoke("write_text", { path: p, text: JSON.stringify(model, null, 2) }).then(() => toast("Class model saved"), toastErr);
}

async function loadModel() {
  const p = await pickFile([{ name: "Class model", extensions: ["json"] }]);
  if (!p) return;
  try {
    const m = JSON.parse(await invoke<string>("read_text", { path: p }));
    await saveCfg({ layout: { ...st().cfg!.layout, ...m.layout } });
    Object.entries(m.students ?? {}).forEach(([id, x]: [string, any]) => patchStudent(id, { sid: x.sid, login: x.login }));
    toast("Class model loaded");
  } catch (e) {
    toastErr(e);
  }
}

async function resetModel() {
  if (!(await confirm("Reset class model", "Clear student numbers, logins and scores shown in the student area?"))) return;
  Object.keys(st().students).forEach((id) => patchStudent(id, { sid: undefined, login: undefined, score: undefined }));
}
