import { useEffect, useRef, useState } from "react";
import { Hand, Lock, Mic, MonitorOff, TriangleAlert } from "lucide-react";
import { invoke, labUrl, pickFile, pickSave } from "../shared/tauri";
import { confirm, prompt, toast, toastErr, useInterval } from "../shared/ui";
import { displayName, openDialog, patchStudent, S, saveCfg, send, set, setVoice, st, Student, talkingIds, targets } from "./state";
import { lockInput, lockScreen } from "./Toolbar";
import { t } from "../shared/i18n";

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
        {s.hand && <span className="badge hand" title={t("st.hand")}><Hand size={12} /></span>}
        {talking && <span className="badge talk" title={t("st.speaking")}><Mic size={12} /></span>}
        {s.locked && <span className="badge lock" title={t("st.locked")}><Lock size={11} /></span>}
        {s.score != null && <span className="badge score" title={t("st.score")}>{s.score}</span>}
        {s.wayland && <span className="badge" title={t("st.wayland")}><TriangleAlert size={11} /></span>}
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
      // the button was released outside the window (or the mouseup got lost): end the drag instead of dragging a released icon
      if (!(e.buttons & 1) && (drag.current || rubber)) return up();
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
    const n = await prompt(t("st.nick"), { label: t("st.nickFor", { host: s.info.host }), value: displayName(s) });
    if (n == null) return;
    const lay = { ...st().cfg!.layout, [s.id]: { ...st().cfg!.layout[s.id], nick: n.trim() || undefined } };
    saveCfg({ layout: lay });
  };

  const maxY = Math.max(0, ...order.map((id) => layout[id]?.y ?? 0)) + 140;
  const maxX = Math.max(0, ...order.map((id) => layout[id]?.x ?? 0)) + 140;
  return (
    <div className="canvas" ref={canvas} style={{ width: maxX, height: maxY }} onMouseDown={(e) => down(e)}>
      {order.length === 0 && (
        <div className="hint"><div><b>{t("st.waiting")}</b>{t("st.waitHint1")}<br /><b>{t("app.addComputers")}</b> {t("st.waitHint2")}</div></div>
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
        <thead><tr><th>{t("st.name")}</th><th>{t("st.computer")}</th><th>{t("st.user")}</th><th>IP</th><th>{t("st.status")}</th><th>{t("st.group")}</th><th>{t("st.score")}</th><th>{t("st.os")}</th></tr></thead>
        <tbody>
          {order.map((id) => {
            const s = students[id];
            return (
              <tr key={id} className={sel.includes(id) ? "sel" : ""}
                onMouseDown={(e) => set({ sel: e.ctrlKey ? (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]) : [id] })}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onCtx({ x: e.clientX, y: e.clientY, id }); }}>
                <td>{displayName(s)}</td><td>{s.info.host}</td><td>{s.info.user}</td><td>{s.info.ip}</td>
                <td>{s.online ? (s.offline ? t("st.loggedOut") : s.hand ? t("st.help") : t("app.online")) : t("st.offline")}</td>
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
            <div className="img" style={{ backgroundImage: s.thumbAt ? `url(${labUrl(`thumb/${id}?${s.thumbAt}`)})` : undefined }}>{!s.thumbAt && t("st.waitScreen")}</div>
            <div className="cap">{s.hand && <Hand size={12} color="#fb923c" />}{s.locked && <Lock size={12} color="#f87171" />}<span className="ellipsis">{displayName(s)}</span><span className="spacer" /><span className="muted">{s.info.ip}</span></div>
          </div>
        );
      })}
      {!shown.length && <div className="muted" style={{ color: "#8b93a3" }}>{t("st.noOnline")}</div>}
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
      [t("tool.submitted"), () => openDialog("submitted")],
      [t("st.ctxDemo"), () => openDialog("studentDemo", { id: one })],
      [t("st.ctxIntercom"), () => setVoice({ kind: "intercom", id: one, listenIn: !!st().cfg!.settings.listenIn })],
      [t("st.ctxRemote"), () => set({ control: one })],
      [t("tool.sendMsg"), () => openDialog("chat", { ids: targets(true) })],
      [t("st.ctxTransfer"), () => openDialog("transfer")],
      "-",
      [t("tool.lockScreen"), () => lockScreen(true)],
      [t("tool.unlockScreen"), () => lockScreen(false)],
      [t("tool.lockInput"), () => lockInput(true)],
      [t("tool.unlockInput"), () => lockInput(false)],
      [t("st.ctxDetails"), () => openDialog("studentInfo", { id: one })],
      "-",
    ] as [string, () => void][]) : []),
    [t("st.selAll"), () => set({ sel: st().order.filter((id) => st().students[id].online) })],
    [t("st.clearOffline"), clearOffline],
    [t("st.clearHands"), () => Object.values(st().students).forEach((s) => s.hand && patchStudent(s.id, { hand: false }))],
    [t("st.syncTime"), () => send("all", { t: "time", ms: Date.now() })],
    "-",
    [t("st.byName"), () => arrange("name")],
    [t("st.byStatus"), () => arrange("status")],
    [t("st.align"), () => arrange("align")],
    [st().cfg!.lockIcons ? t("st.unlockIcons") : t("st.lockIcons"), () => saveCfg({ lockIcons: !st().cfg!.lockIcons })],
    "-",
    [t("st.saveModel"), saveModel],
    [t("st.loadModel"), loadModel],
    [t("st.resetModel"), resetModel],
  ];
  return (
    <div className="menu" style={{ left: Math.min(at.x, innerWidth - 240), top: Math.min(at.y, innerHeight - items.length * 31 - 20), maxHeight: "90vh", overflow: "auto" }}>
      {items.map((m, i) => (m === "-" ? <div key={i} className="sep" /> : <button key={i} onClick={() => { onClose(); m[1](); }}>{m[0]}</button>))}
    </div>
  );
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
  const p = await pickSave("classroom.lanlab-class.json", [{ name: t("st.modelFilter"), extensions: ["json"] }]);
  if (!p) return;
  const s = st();
  const model = { layout: s.cfg!.layout, students: Object.fromEntries(s.order.map((id) => [id, { host: s.students[id].info.host, sid: s.students[id].sid, login: s.students[id].login }])) };
  await invoke("write_text", { path: p, text: JSON.stringify(model, null, 2) }).then(() => toast(t("st.modelSaved")), toastErr);
}

async function loadModel() {
  const p = await pickFile([{ name: t("st.modelFilter"), extensions: ["json"] }]);
  if (!p) return;
  try {
    const m = JSON.parse(await invoke<string>("read_text", { path: p }));
    await saveCfg({ layout: { ...st().cfg!.layout, ...m.layout } });
    Object.entries(m.students ?? {}).forEach(([id, x]: [string, any]) => patchStudent(id, { sid: x.sid, login: x.login }));
    toast(t("st.modelLoaded"));
  } catch (e) {
    toastErr(e);
  }
}

async function resetModel() {
  if (!(await confirm(t("st.resetModel"), t("st.resetQ")))) return;
  Object.keys(st().students).forEach((id) => patchStudent(id, { sid: undefined, login: undefined, score: undefined }));
}
