// ePointer: draw over the screen (transparent), over a frozen screenshot, or on a white board.
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Circle, Eraser, Highlighter, Image, Minus, Pen, Save, Snowflake, Square, Trash, Type, Undo2, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "../shared/styles.css";
import { invoke, labUrl, pickSave } from "../shared/tauri";
import { useLang } from "../shared/i18n";
import { t } from "../shared/i18n";

type Tool = "pen" | "marker" | "line" | "arrow" | "rect" | "ellipse" | "text" | "eraser";
type Shape = { tool: Tool; color: string; width: number; pts: [number, number][]; text?: string };
type Bg = "none" | "shot" | "white";
const COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#111827", "#ffffff"];

function draw(c: CanvasRenderingContext2D, s: Shape) {
  c.save();
  c.strokeStyle = c.fillStyle = s.color;
  c.lineWidth = s.tool === "marker" ? s.width * 4 : s.tool === "eraser" ? s.width * 6 : s.width;
  c.lineCap = c.lineJoin = "round";
  if (s.tool === "marker") c.globalAlpha = 0.35;
  if (s.tool === "eraser") c.globalCompositeOperation = "destination-out";
  const [a, b] = [s.pts[0], s.pts[s.pts.length - 1]];
  c.beginPath();
  switch (s.tool) {
    case "pen": case "marker": case "eraser":
      s.pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.stroke();
      break;
    case "line": case "arrow":
      c.moveTo(a[0], a[1]);
      c.lineTo(b[0], b[1]);
      c.stroke();
      if (s.tool === "arrow") {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), h = 10 + s.width * 3;
        c.beginPath();
        c.moveTo(b[0], b[1]);
        c.lineTo(b[0] - h * Math.cos(ang - 0.45), b[1] - h * Math.sin(ang - 0.45));
        c.lineTo(b[0] - h * Math.cos(ang + 0.45), b[1] - h * Math.sin(ang + 0.45));
        c.closePath();
        c.fill();
      }
      break;
    case "rect":
      c.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
      break;
    case "ellipse":
      c.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, Math.PI * 2);
      c.stroke();
      break;
    case "text":
      c.font = `${12 + s.width * 6}px system-ui, sans-serif`;
      c.textBaseline = "top";
      c.fillText(s.text ?? "", a[0], a[1]);
      break;
  }
  c.restore();
}

function App() {
  useLang();
  const cv = useRef<HTMLCanvasElement>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [live, setLive] = useState<Shape | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(4);
  const [bg, setBg] = useState<Bg>("none");
  const [shotAt, setShotAt] = useState(0);
  const [typing, setTyping] = useState<{ x: number; y: number; text: string } | null>(null);

  useEffect(() => {
    const c = cv.current!;
    c.width = innerWidth * devicePixelRatio;
    c.height = innerHeight * devicePixelRatio;
    const g = c.getContext("2d")!;
    g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    g.clearRect(0, 0, innerWidth, innerHeight);
    [...shapes, ...(live ? [live] : [])].forEach((s) => draw(g, s));
  }, [shapes, live]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (typing) return;
      if (e.key === "Escape") getCurrentWindow().close();
      if (e.ctrlKey && e.key === "z") setShapes((s) => s.slice(0, -1));
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [typing]);

  const freeze = async () => {
    if (bg === "shot") return setBg("none");
    const w = getCurrentWindow();
    await w.hide(); // don't capture ourselves
    await new Promise((r) => setTimeout(r, 250));
    await invoke("screenshot").catch(() => {});
    await w.show();
    setShotAt(Date.now());
    setBg("shot");
  };
  const save = async () => {
    const p = await pickSave(`board-${Date.now()}.png`, [{ name: "PNG", extensions: ["png"] }]);
    if (!p) return;
    const out = document.createElement("canvas");
    out.width = cv.current!.width;
    out.height = cv.current!.height;
    const g = out.getContext("2d")!;
    if (bg === "white") { g.fillStyle = "#fff"; g.fillRect(0, 0, out.width, out.height); }
    if (bg === "shot") {
      const img = new window.Image();
      img.crossOrigin = "anonymous";
      img.src = labUrl(`shot?${shotAt}`);
      await img.decode().catch(() => {});
      g.drawImage(img, 0, 0, out.width, out.height);
    }
    g.drawImage(cv.current!, 0, 0);
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, "image/png"));
    if (blob) await invoke("write_blob", new Uint8Array(await blob.arrayBuffer()), { headers: { path: encodeURIComponent(p) } });
  };

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (tool === "text") {
      e.preventDefault(); // else the click's default focus change blurs the new input at once, which drops it
      return setTyping({ x: e.clientX, y: e.clientY, text: "" });
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    setLive({ tool, color, width, pts: [[e.clientX, e.clientY]] });
  };
  const move = (e: React.PointerEvent) => {
    if (!live) return;
    const p: [number, number] = [e.clientX, e.clientY];
    setLive({ ...live, pts: ["pen", "marker", "eraser"].includes(live.tool) ? [...live.pts, p] : [live.pts[0], p] });
  };
  const up = () => {
    if (live) setShapes((s) => [...s, live]);
    setLive(null);
  };
  const commitText = () => {
    if (typing?.text.trim()) setShapes((s) => [...s, { tool: "text", color, width, pts: [[typing.x, typing.y]], text: typing.text }]);
    setTyping(null);
  };

  const T = (x: Tool, icon: React.ReactNode, label: string) => <button title={label} className={tool === x ? "on" : ""} onClick={() => setTool(x)}>{icon}</button>;
  return (
    <div className="wb" style={{ background: bg === "white" ? "#fff" : bg === "shot" ? `#000 url(${labUrl(`shot?${shotAt}`)}) center/100% 100% no-repeat` : "rgba(0,0,0,0.004)" }}>
      <canvas ref={cv} onPointerDown={down} onPointerMove={move} onPointerUp={up} style={{ cursor: tool === "text" ? "text" : "crosshair" }} />
      {typing && (
        <input className="wb-text" autoFocus value={typing.text} style={{ left: typing.x, top: typing.y, color, fontSize: 12 + width * 6 }}
          onChange={(e) => setTyping({ ...typing, text: e.target.value })} onBlur={commitText} onKeyDown={(e) => { if (e.key === "Enter") commitText(); if (e.key === "Escape") setTyping(null); }} />
      )}
      <div className="wb-bar" data-tauri-drag-region>
        {T("pen", <Pen size={17} />, t("wb.pen"))}{T("marker", <Highlighter size={17} />, t("wb.marker"))}{T("line", <Minus size={17} />, t("wb.line"))}
        {T("arrow", <ArrowUpRight size={17} />, t("wb.arrow"))}{T("rect", <Square size={17} />, t("wb.rect"))}{T("ellipse", <Circle size={17} />, t("wb.ellipse"))}
        {T("text", <Type size={17} />, t("wb.text"))}{T("eraser", <Eraser size={17} />, t("wb.eraser"))}
        <span className="sep" />
        {COLORS.map((c) => <button key={c} title={c} className={"dot" + (color === c ? " on" : "")} style={{ background: c }} onClick={() => setColor(c)} />)}
        <input type="range" min={1} max={12} value={width} onChange={(e) => setWidth(+e.target.value)} title={t("wb.width")} />
        <span className="sep" />
        <button title={t("wb.freeze")} className={bg === "shot" ? "on" : ""} onClick={freeze}><Snowflake size={17} /></button>
        <button title={t("wb.board")} className={bg === "white" ? "on" : ""} onClick={() => setBg(bg === "white" ? "none" : "white")}><Image size={17} /></button>
        <button title={t("wb.undo")} onClick={() => setShapes((s) => s.slice(0, -1))}><Undo2 size={17} /></button>
        <button title={t("dl.clear")} onClick={() => setShapes([])}><Trash size={17} /></button>
        <button title={t("wb.save")} onClick={save}><Save size={17} /></button>
        <button title={t("wb.close")} onClick={() => getCurrentWindow().close()}><X size={17} /></button>
      </div>
    </div>
  );
}

const css = document.createElement("style");
css.textContent = `
html, body, #root { background: transparent !important; }
.wb { position: fixed; inset: 0; }
.wb canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
.wb-text { position: absolute; background: rgba(255,255,255,.85); border: 1px dashed #3b82f6; outline: none; font-family: system-ui; min-width: 120px; }
.wb-bar { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 4px; padding: 6px 8px; background: #161a22ee; border-radius: 14px; box-shadow: 0 8px 30px #0006; color: #e5e7eb; }
.wb-bar button { width: 34px; height: 34px; border: 0; border-radius: 9px; background: transparent; color: inherit; display: grid; place-items: center; cursor: pointer; }
.wb-bar button:hover { background: #ffffff1f; }
.wb-bar button.on { background: #2563eb; }
.wb-bar button.dot { width: 22px; height: 22px; border-radius: 50%; border: 2px solid #ffffff55; }
.wb-bar button.dot.on { border-color: #fff; transform: scale(1.15); }
.wb-bar .sep { width: 1px; height: 22px; background: #ffffff33; margin: 0 4px; }
.wb-bar input[type=range] { width: 80px; accent-color: #3b82f6; }`;
document.head.appendChild(css);

createRoot(document.getElementById("root")!).render(<App />);
