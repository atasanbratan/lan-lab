import { useEffect, useRef, useState } from "react";
import { Bookmark, Circle, Download, FileText, Lock, Play, Repeat, Send, Square } from "lucide-react";
import { convertFileSrc, invoke, isVideo, labUrl, listen } from "../shared/tauri";
import { fmtTime, loadPeaks, MediaPlayer, toast, useInterval, Vu, Waveform } from "../shared/ui";
import { abs, bannerOf, Msg, pathOf, recStart, S, set, toTeacher } from "./state";
import { ExamView } from "./ExamView";
import { t } from "../shared/i18n";

export function Views() {
  const v = S.use((s) => s.view);
  const banner = S.use((s) => s.status.banner);
  const body = (() => {
    switch (v.v) {
      case "screen": return <ScreenView v={v} />;
      case "lock": return <LockView v={v} />;
      case "media": return <MediaView v={v} />;
      case "repeat": return <PracticeView v={v} compare={false} />;
      case "compare": return <PracticeView v={v} compare />;
      case "topic": return <TopicView v={v} />;
      case "study": return <StudyView v={v} />;
      case "oral": return <OralView key={String(v.id)} v={v} />;
      case "exam": return <ExamView key={v.seq} v={v} />;
      default: return <div className="s-empty">{t("sp.waiting")}</div>;
    }
  })();
  return (
    <div className={"s-view s-" + v.v}>
      {banner && v.v !== "lock" && v.v !== "screen" && <div className="s-banner">{banner}</div>}
      {body}
    </div>
  );
}

const Title = ({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) => (
  <div className="s-title"><span className="grow ellipsis">{children}</span>{right}</div>
);

// ---------- teacher / student screen broadcast ----------

function ScreenView({ v }: { v: Msg }) {
  const [ts, setTs] = useState(0);
  useEffect(() => {
    const un = listen<number>("frame", ({ payload }) => payload === v.g && setTs(Date.now()));
    return () => void un.then((f) => f());
  }, [v.g]);
  return (
    <div className="s-screen">
      {!v.full && <Title>{v.titleKey ? t(v.titleKey) : v.title ?? t("hub.teacherScreen")}</Title>}
      <div className="img">{ts ? <img alt="" src={labUrl(`frame/${v.g}?${ts}`)} /> : <span>{t("sv.waitPic")}</span>}</div>
    </div>
  );
}

function LockView({ v }: { v: Msg }) {
  return (
    // no wrapper: the view root is already .s-lock
    <>
      {v.image ? <img alt="" src={abs(v.image)} /> : <Lock size={64} strokeWidth={1.4} />}
      <div className="text">{v.text || t("tb.lockText")}</div>
    </>
  );
}

// ---------- media (cinema, multi broadcast, interpretation, role play) ----------

/** Apply the teacher's position/play/mute syncs to a <video>. */
function useFollow(el: React.RefObject<HTMLVideoElement | null>) {
  const m = S.use((s) => s.lastMedia);
  useEffect(() => {
    const e = el.current;
    if (!e || !m) return;
    if (typeof m.pos === "number" && Math.abs(e.currentTime - m.pos) > 0.8) e.currentTime = m.pos;
    if (typeof m.rate === "number") e.playbackRate = m.rate;
    if (typeof m.muted === "boolean") e.muted = m.muted;
    if (m.playing === true && e.paused) e.play().catch(() => {});
    if (m.playing === false && !e.paused) e.pause();
  }, [m]);
}

function MediaView({ v }: { v: Msg }) {
  const el = useRef<HTMLVideoElement | null>(null);
  const [original, setOriginal] = useState(false);
  useFollow(el);
  useEffect(() => {
    if (el.current) el.current.muted = !!v.muted && !original;
    if (el.current) el.current.volume = original ? 0.25 : 1;
  }, [v.muted, original]);
  const video = v.video ?? isVideo(v.url);
  return (
    <div className="s-media">
      {!v.full && <Title right={v.allowOriginal && <label className="check small"><input type="checkbox" checked={original} onChange={(e) => setOriginal(e.target.checked)} />{t("sv.original")}</label>}>{v.title}</Title>}
      {v.banner && <div className="s-banner">{bannerOf(v)}</div>}
      <div className="s-video">
        <video ref={el} muted={!!v.muted && !original} src={abs(v.url)} autoPlay={v.autoplay} controls={!v.lock && !v.full} style={{ display: video ? undefined : "none" }} />
        {!video && <div className="s-audio"><Play size={40} /><span>{v.title}</span></div>}
      </div>
    </div>
  );
}

// ---------- repeat / sound practice / voice compare ----------

function useRecorder() {
  const [rec, setRec] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  useInterval(() => invoke<number>("rec_level").then(setLevel), rec ? 120 : null);
  const start = async (name: string) => {
    setRec(await recStart(`${name}-${Date.now()}.wav`));
  };
  const stop = async () => {
    await invoke("rec_stop").catch(() => {});
    setPath(rec);
    setRec(null);
  };
  useEffect(() => () => void (rec && invoke("rec_stop")), [rec]);
  return { rec, path, level, start, stop };
}

function PracticeView({ v, compare }: { v: Msg; compare: boolean }) {
  const url = abs(v.url);
  const el = useRef<HTMLVideoElement | null>(null);
  const mine = useRef<HTMLAudioElement | null>(null);
  const [pos, setPos] = useState(0);
  const [orig, setOrig] = useState<{ peaks: Float32Array; duration: number } | null>(null);
  const [own, setOwn] = useState<{ peaks: Float32Array; duration: number } | null>(null);
  const [ab, setAb] = useState<[number, number] | null>(null);
  const [a, setA] = useState<number | null>(null);
  const [tags, setTags] = useState<(number | null)[]>(Array(compare ? 5 : 10).fill(null));
  const r = useRecorder();
  useEffect(() => {
    loadPeaks(url).then(setOrig).catch(() => setOrig(null));
  }, [url]);
  useEffect(() => {
    if (r.path) loadPeaks(convertFileSrc(r.path)).then(setOwn).catch(() => setOwn(null));
  }, [r.path]);
  const seek = (t: number) => el.current && (el.current.currentTime = t);
  const tag = (i: number, clear: boolean) => {
    if (clear) return setTags(tags.map((x, j) => (j === i ? null : x)));
    if (tags[i] == null) setTags(tags.map((x, j) => (j === i ? pos : x)));
    else seek(tags[i]!);
  };
  const abBtn = () => {
    if (ab) return setAb(null), setA(null);
    if (a == null) return setA(pos);
    setAb([Math.min(a, pos), Math.max(a, pos)]);
    setA(null);
  };
  return (
    <div className="s-practice">
      <Title>{compare ? t("tool.compare") : v.sound ? t("tool.soundPractice") : t("tool.repeat")} — {v.name}</Title>
      <div className="wave">
        <Waveform tracks={[...(orig ? [{ peaks: orig.peaks, color: "#3b82f6" }] : []), ...(own && compare ? [{ peaks: own.peaks, color: "#f59e0b" }] : [])]} pos={pos} duration={orig?.duration ?? 0} onSeek={seek} />
      </div>
      <MediaPlayer src={url} height={isVideo(v.name ?? "") ? 300 : 90} loopAB={ab} apiRef={(e) => { el.current = e; if (e) e.ontimeupdate = () => setPos(e.currentTime); }}
        extra={<button title={t("sv.ab")} className={ab || a != null ? "lit" : ""} onClick={abBtn}><Repeat size={14} /></button>} />
      <div className="row wrap">
        <span className="small muted"><Bookmark size={12} /> {t("sv.bookmarks")}</span>
        {tags.map((tg, i) => <button key={i} className={"btn sm" + (tg == null ? " ghost" : "")} title={tg == null ? t("sv.setHere") : fmtTime(tg)} onClick={() => tag(i, false)} onContextMenu={(e) => (e.preventDefault(), tag(i, true))}>{i + 1}</button>)}
        {ab && <span className="chip">A-B {fmtTime(ab[0])}–{fmtTime(ab[1])}</span>}
        {a != null && <span className="chip">{t("sv.aSet")}</span>}
      </div>
      <div className="s-card col">
        <div className="row">
          {r.rec ? <button className="btn danger" onClick={r.stop}><Square size={14} />{t("sv.stopRec")}</button>
            : <button className="btn" onClick={() => { r.start(compare ? "compare" : "practice"); if (v.sound && el.current) el.current.play(); }}><Circle size={14} fill="currentColor" />{t("sv.recMine")}</button>}
          {r.path && <button className="btn ghost" onClick={() => mine.current?.play()}><Play size={14} />{t("sv.playMine")}</button>}
          {r.path && compare && <button className="btn ghost" onClick={() => { seek(0); el.current?.play(); mine.current && ((mine.current.currentTime = 0), mine.current.play()); }}>{t("sv.playBoth")}</button>}
          {r.path && <button className="btn ghost" onClick={() => invoke("upload", { path: r.path, kind: "Practice", meta: { name: v.name } }).then(() => toast(t("sp.sent")), (e) => toast(String(e), true))}><Send size={14} />{t("sv.sendTeacher")}</button>}
        </div>
        {r.rec && <Vu level={r.level} />}
        {r.path && <audio ref={mine} src={convertFileSrc(r.path)} />}
        {compare && <div className="small muted">{t("sv.colors")}</div>}
      </div>
    </div>
  );
}

// ---------- topic discussion ----------

function TopicView({ v }: { v: Msg }) {
  const [log, setLog] = useState<{ who: string; text: string }[]>([]);
  const [text, setText] = useState("");
  useEffect(() => {
    const un = listen<Msg>("cmd", ({ payload: m }) => m.t === "topic_msg" && setLog((l) => [...l, { who: m.who, text: m.text }]));
    return () => void un.then((f) => f());
  }, []);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView(); }, [log]);
  return (
    <div className="s-topic">
      <Title>{t("tp.topicN", { n: v.n })}</Title>
      <div className="s-card"><b style={{ whiteSpace: "pre-wrap" }}>{v.title}</b></div>
      {v.files?.length > 0 && <Files items={v.files} />}
      {v.voice && <div className="small muted">{t("sv.voice")}</div>}
      <div className="list grow" style={{ padding: 10 }}>
        {log.map((l, i) => <div key={i} style={{ padding: "3px 0" }}><b>{l.who}:</b> {l.text}</div>)}
        <div ref={end} />
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (text.trim()) toTeacher({ t: "topic_msg", text: text.trim() }); setText(""); }}>
        <input className="input grow" value={text} maxLength={v.maxChars ?? 1000} onChange={(e) => setText(e.target.value)} placeholder={t("sv.writeGroup")} />
        <button className="btn"><Send size={14} /></button>
      </form>
    </div>
  );
}

/** Teacher materials: play media here, save anything to the study folder. */
function Files({ items }: { items: { name: string; url: string }[] }) {
  const [play, setPlay] = useState<{ name: string; url: string } | null>(null);
  const save = (x: { name: string; url: string }, open: boolean) =>
    invoke<string>("download", { path: pathOf(x.url), name: x.name }).then((p) => (open ? invoke("open_path", { path: p }) : toast(t("sv.savedStudy"))), (e) => toast(String(e), true));
  return (
    <div className="col">
      <div className="list">
        {items.map((x) => (
          <div key={x.url} className="item">
            <FileText size={14} /><span className="ellipsis grow">{x.name}</span>
            {/\.(mp4|webm|m4v|mov|mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(x.name) ? <button className="btn sm ghost" onClick={() => setPlay(x)}><Play size={12} />{t("ui.play")}</button>
              : <button className="btn sm ghost" onClick={() => save(x, true)}>{t("dl.open")}</button>}
            <button className="btn sm ghost" title={t("sv.saveStudy")} onClick={() => save(x, false)}><Download size={12} /></button>
          </div>
        ))}
      </div>
      {play && <MediaPlayer key={play.url} src={abs(play.url)} height={isVideo(play.name) ? 260 : 90} autoPlay />}
    </div>
  );
}

function StudyView({ v }: { v: Msg }) {
  const [own, setOwn] = useState<{ name: string; path: string }[]>([]);
  const [play, setPlay] = useState<string | null>(null);
  const refresh = () => invoke<{ name: string; path: string }[]>("list_study").then(setOwn);
  useEffect(() => {
    refresh();
    const un = listen("dl", () => refresh());
    return () => void un.then((f) => f());
  }, []);
  return (
    <div className="s-study">
      <Title right={v.own && <button className="btn sm ghost" onClick={() => set({ view: { v: "none" } })}>{t("common.close")}</button>}>{t("tool.study")}</Title>
      {v.items?.length > 0 && <><b>{t("sv.fromTeacher")}</b><Files items={v.items} /></>}
      <b>{t("sv.myFolder")}</b>
      <div className="list" style={{ maxHeight: 220 }}>
        {own.map((x) => (
          <div key={x.path} className="item"><FileText size={14} /><span className="ellipsis grow">{x.name}</span>
            {/\.(mp4|webm|m4v|mov|mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(x.name) && <button className="btn sm ghost" onClick={() => setPlay(x.path)}>{t("ui.play")}</button>}
            <button className="btn sm ghost" onClick={() => invoke("open_path", { path: x.path })}>{t("dl.open")}</button></div>
        ))}
        {!own.length && <div className="item muted">{t("sv.nothing")}</div>}
      </div>
      {play && <MediaPlayer key={play} src={convertFileSrc(play)} height={isVideo(play) ? 260 : 90} autoPlay />}
    </div>
  );
}

// ---------- oral exam ----------

function OralView({ v }: { v: Msg }) {
  const r = useRecorder();
  const ev = S.use((s) => s.examEvent);
  const [left, setLeft] = useState<number | null>(null);
  const [sent, setSent] = useState(false);
  const started = useRef(false);
  const finish = async () => {
    if (!r.rec) return;
    const p = r.rec;
    await r.stop();
    if (v.test) return;
    invoke("upload", { path: p, kind: "Oral", meta: {} }).then(() => setSent(true), (e) => toast(String(e), true));
  };
  useEffect(() => {
    if (v.test || started.current) return;
    started.current = true;
    let once = false;
    const go = () => {
      if (once) return;
      once = true;
      r.start("oral-exam");
      if (v.secs) setLeft(v.secs);
    };
    if (v.url) {
      const a = new Audio(abs(v.url));
      // a question that cannot load must not leave the student waiting for ever
      a.onended = a.onerror = go;
      a.play().catch(go);
    } else go();
  }, []);
  useInterval(() => setLeft((l) => (l == null ? l : l - 1)), left != null && r.rec ? 1000 : null);
  useEffect(() => {
    if (left != null && left <= 0) finish();
  }, [left]);
  useEffect(() => {
    if (ev?.t === "oral_stop") finish();
  }, [ev]);
  return (
    <div className="s-oral">
      <Title>{v.test ? t("sv.micTest") : t("tool.oralExam")}</Title>
      <div className="s-card col"><div style={{ whiteSpace: "pre-wrap" }}>{v.tip ?? t(v.test ? "oe.testTip" : "oe.tipDefault")}</div>{v.test && <b style={{ fontSize: 18 }}>{v.sentence ?? t("oe.sentenceDefault")}</b>}</div>
      {r.rec && <div className="s-card col"><div className="row"><Circle size={14} color="#ef4444" fill="#ef4444" /><b>{t("sv.recording")}</b>{left != null && <span className="time">{fmtTime(Math.max(0, left))}</span>}</div><Vu level={r.level} /></div>}
      {v.test ? (
        <div className="row">
          {r.rec ? <button className="btn danger" onClick={finish}><Square size={14} />{t("common.stop")}</button> : <button className="btn" onClick={() => r.start("mic-test")}><Circle size={14} />{t("rp.record")}</button>}
          {r.path && !r.rec && <audio controls src={convertFileSrc(r.path)} />}
        </div>
      ) : sent ? <div className="s-card">{t("sv.handedIn")}</div>
        : r.rec ? <button className="btn" onClick={finish}><Send size={14} />{t("sv.handIn")}</button> : <div className="muted">{t("sv.listen")}</div>}
      {v.test && <button className="btn ghost" onClick={() => set({ view: { v: "none" } })}>{t("sv.done")}</button>}
    </div>
  );
}

