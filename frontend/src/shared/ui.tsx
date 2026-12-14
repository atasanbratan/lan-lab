import { Component, ReactNode, useEffect, useRef, useState } from "react";
import { FastForward, Film, Pause, Play, Rewind, Square, Volume2, VolumeX, X } from "lucide-react";
import { createStore } from "./store";
import { t } from "./i18n";

// ---------- dialog ----------

export function Dialog(p: { title: ReactNode; icon?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number | string; height?: number | string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && p.onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [p.onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="dialog" style={{ width: p.width ?? 520, height: p.height }} role="dialog" aria-label={typeof p.title === "string" ? p.title : undefined}>
        <header>
          {p.icon}
          <span>{p.title}</span>
          <button className="x" onClick={p.onClose} aria-label={t("common.close")}><X size={16} /></button>
        </header>
        <div className="body" style={{ flex: p.height ? 1 : undefined }}>{p.children}</div>
        {p.footer && <footer>{p.footer}</footer>}
      </div>
    </div>
  );
}

// ---------- crash guard ----------

/** Around an app root: a render error shows a reload panel instead of a blank window. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
  }
  render() {
    if (this.state.error == null) return this.props.children;
    return (
      <div style={{ padding: 24, font: "14px system-ui" }} role="alert">
        <p><b>{t("ui.crashed")}</b></p>
        <p className="muted small">{String(this.state.error)}</p>
        <button className="btn" onClick={() => window.location.reload()}>{t("ui.reload")}</button>
      </div>
    );
  }
}

// ---------- toasts ----------

const toastStore = createStore<{ items: { id: number; text: string; err?: boolean }[] }>({ items: [] });
let toastId = 0;
export function toast(text: string, err = false) {
  const id = ++toastId;
  toastStore.set((s) => ({ items: [...s.items, { id, text, err }].slice(-5) })); // only the newest few: a chatty student must not bury the screen
  setTimeout(() => toastStore.set((s) => ({ items: s.items.filter((t) => t.id !== id) })), err ? 6000 : 3500);
}
export const toastErr = (e: unknown) => toast(String(e), true);
export function Toasts() {
  const items = toastStore.use((s) => s.items);
  return <div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={"toast" + (t.err ? " err" : "")}>{t.text}</div>)}</div>;
}

// ---------- prompt / confirm ----------

type Ask = { title: string; label?: string; value?: string; password?: boolean; multiline?: boolean; confirmOnly?: boolean; resolve: (v: string | null) => void };
const askStore = createStore<{ ask: Ask | null }>({ ask: null });
export function prompt(title: string, opts: { label?: string; value?: string; password?: boolean; multiline?: boolean } = {}): Promise<string | null> {
  return new Promise((resolve) => askStore.set({ ask: { title, ...opts, resolve } }));
}
export async function confirm(title: string, label?: string): Promise<boolean> {
  return new Promise((resolve) => askStore.set({ ask: { title, label, confirmOnly: true, resolve: (v) => resolve(v !== null) } }));
}
export function Prompts() {
  const ask = askStore.use((s) => s.ask);
  const [v, setV] = useState("");
  useEffect(() => setV(ask?.value ?? ""), [ask]);
  if (!ask) return null;
  const done = (r: string | null) => {
    askStore.set({ ask: null });
    ask.resolve(r);
  };
  return (
    <Dialog title={ask.title} onClose={() => done(null)} width={420}
      footer={<><button className="btn ghost" onClick={() => done(null)}>{t("common.cancel")}</button><button className="btn" onClick={() => done(v)}>{t("common.ok")}</button></>}>
      {ask.label && <div className="muted">{ask.label}</div>}
      {!ask.confirmOnly && (ask.multiline
        ? <textarea className="input" rows={5} autoFocus value={v} onChange={(e) => setV(e.target.value)} />
        : <input className="input" autoFocus type={ask.password ? "password" : "text"} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && done(v)} />)}
    </Dialog>
  );
}

// ---------- helpers ----------

export function useInterval(f: () => void, ms: number | null) {
  const ref = useRef(f);
  ref.current = f;
  useEffect(() => {
    if (ms == null) return;
    const t = setInterval(() => ref.current(), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function fmtTime(s: number): string {
  if (!isFinite(s)) s = 0;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(x).padStart(2, "0");
}

export function fmtBytes(n: number): string {
  if (n < 1024) return t("unit.bytes", { n });
  if (n < 1 << 20) return t("unit.kb", { n: (n / 1024).toFixed(0) });
  if (n < 1 << 30) return t("unit.mb", { n: (n / (1 << 20)).toFixed(1) });
  return t("unit.gb", { n: (n / (1 << 30)).toFixed(2) });
}

export function Vu({ level }: { level: number }) {
  return <div className="vu"><div style={{ width: Math.min(100, level * 140) + "%" }} /></div>;
}

// ---------- media player ----------

export type PlayerApi = { el: HTMLVideoElement | null };

/** Video/audio player with the transport bar used across panels. */
export function MediaPlayer(p: {
  src?: string; height?: number | string; onState?: (s: { pos: number; playing: boolean; muted: boolean; vol: number }) => void;
  apiRef?: (el: HTMLVideoElement | null) => void; muted?: boolean; extra?: ReactNode; autoPlay?: boolean; loopAB?: [number, number] | null;
}) {
  const v = useRef<HTMLVideoElement | null>(null);
  const [tm, setT] = useState({ pos: 0, dur: 0, playing: false, muted: !!p.muted, vol: 1 });
  const report = () => {
    const e = v.current;
    if (!e) return;
    const s = { pos: e.currentTime, dur: e.duration || 0, playing: !e.paused, muted: e.muted, vol: e.volume };
    setT(s);
    p.onState?.(s);
  };
  useEffect(() => {
    if (v.current) v.current.muted = !!p.muted;
  }, [p.muted]);
  const e = () => v.current!;
  return (
    <div className="player" style={{ height: p.height }}>
      <div className="screen">
        {p.src
          ? <video ref={(el) => { v.current = el; p.apiRef?.(el); }} src={p.src} autoPlay={p.autoPlay} onTimeUpdate={() => {
              report();
              const ab = p.loopAB;
              if (ab && v.current && v.current.currentTime >= ab[1]) v.current.currentTime = ab[0];
            }} onPlay={report} onPause={report} onVolumeChange={report} onLoadedMetadata={report} onSeeked={report} />
          : <div className="empty"><Film size={42} strokeWidth={1.2} /><span>{t("ui.noMedia")}</span></div>}
      </div>
      <input className="seek" type="range" min={0} max={tm.dur || 0} step={0.1} value={tm.pos} disabled={!p.src}
        onChange={(x) => { if (v.current) v.current.currentTime = +x.target.value; }} aria-label={t("ui.seek")} />
      <div className="bar">
        <span className="time">{fmtTime(tm.pos)} / {fmtTime(tm.dur)}</span>
        <span className="spacer" />
        <button title={t("common.stop")} disabled={!p.src} onClick={() => { e().pause(); e().currentTime = 0; }}><Square size={13} /></button>
        <button title={t("ui.back10")} disabled={!p.src} onClick={() => (e().currentTime -= 10)}><Rewind size={14} /></button>
        <button title={tm.playing ? t("ui.pause") : t("ui.play")} disabled={!p.src} onClick={() => (e().paused ? e().play() : e().pause())}>{tm.playing ? <Pause size={14} /> : <Play size={14} />}</button>
        <button title={t("ui.fwd10")} disabled={!p.src} onClick={() => (e().currentTime += 10)}><FastForward size={14} /></button>
        {p.extra}
        <span className="spacer" />
        <button title={tm.muted ? t("ui.unmute") : t("ui.mute")} className={tm.muted ? "lit" : ""} disabled={!p.src} onClick={() => (e().muted = !e().muted)}>{tm.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}</button>
        <input type="range" min={0} max={1} step={0.05} value={tm.vol} style={{ width: 80 }} onChange={(x) => { if (v.current) v.current.volume = +x.target.value; }} aria-label={t("ui.volume")} />
      </div>
    </div>
  );
}

// ---------- waveform ----------

/** Decode an audio URL into a min/max envelope for drawing. */
export async function loadPeaks(url: string, buckets = 800): Promise<{ peaks: Float32Array; duration: number }> {
  const buf = await (await fetch(url)).arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const audio = await ctx.decodeAudioData(buf);
  const d = audio.getChannelData(0);
  const step = Math.max(1, Math.floor(d.length / buckets));
  const peaks = new Float32Array(buckets * 2);
  for (let i = 0; i < buckets; i++) {
    let lo = 0, hi = 0;
    for (let j = i * step; j < Math.min(d.length, (i + 1) * step); j++) {
      if (d[j] < lo) lo = d[j];
      if (d[j] > hi) hi = d[j];
    }
    peaks[i * 2] = lo;
    peaks[i * 2 + 1] = hi;
  }
  return { peaks, duration: audio.duration };
}

export function Waveform({ tracks, pos, duration, onSeek }: { tracks: { peaks: Float32Array; color: string }[]; pos: number; duration: number; onSeek?: (t: number) => void }) {
  const c = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = c.current;
    if (!cv) return;
    const w = (cv.width = cv.clientWidth * devicePixelRatio), h = (cv.height = cv.clientHeight * devicePixelRatio);
    const g = cv.getContext("2d")!;
    g.fillStyle = "#05070b";
    g.fillRect(0, 0, w, h);
    const lane = h / Math.max(1, tracks.length);
    tracks.forEach((t, k) => {
      const n = t.peaks.length / 2, mid = lane * k + lane / 2;
      g.strokeStyle = "#1f2633";
      g.beginPath(); g.moveTo(0, mid); g.lineTo(w, mid); g.stroke();
      g.fillStyle = t.color;
      for (let i = 0; i < n; i++) {
        const x = (i / n) * w, lo = t.peaks[i * 2], hi = t.peaks[i * 2 + 1];
        g.fillRect(x, mid - hi * lane * 0.46, Math.max(1, w / n), (hi - lo) * lane * 0.46 || 1);
      }
    });
    if (duration > 0) {
      g.fillStyle = "#f8fafc";
      g.fillRect((pos / duration) * w, 0, Math.max(1, devicePixelRatio), h);
    }
  }, [tracks, pos, duration]);
  return <canvas ref={c} className="wave" onClick={(e) => {
    const r = e.currentTarget.getBoundingClientRect();
    onSeek?.(((e.clientX - r.left) / r.width) * duration);
  }} />;
}

/** "Recording track": play a WAV with its waveform (teacher Play button, quiz review, oral exam). */
export function RecordingPlayer({ url }: { url: string }) {
  const [wave, setWave] = useState<{ peaks: Float32Array; duration: number } | null>(null);
  const [pos, setPos] = useState(0);
  const a = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    loadPeaks(url).then(setWave).catch(() => setWave(null));
  }, [url]);
  return (
    <div className="col">
      <div style={{ height: 160, borderRadius: 10, overflow: "hidden" }}>
        <Waveform tracks={wave ? [{ peaks: wave.peaks, color: "#3b82f6" }] : []} pos={pos} duration={wave?.duration ?? 0} onSeek={(t) => a.current && (a.current.currentTime = t)} />
      </div>
      <MediaPlayer src={url} height={88} autoPlay apiRef={(el) => {
        a.current = el;
        if (el) el.ontimeupdate = () => setPos(el.currentTime);
      }} />
    </div>
  );
}
