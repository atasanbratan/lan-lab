import { ReactNode, useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, Eye, EyeOff, FolderUp, Highlighter, LayoutGrid, Megaphone, Mic, MonitorPlay, MousePointer2, Play, Power,
  Settings2, Terminal, UserCheck, Volume2, Wrench,
} from "lucide-react";
import { invoke } from "../shared/tauri";
import { prompt, toast, toastErr, useInterval, Vu } from "../shared/ui";
import { openDialog, S, saveCfg, send, set, setVoice, st, targets, StageView } from "./state";
import { MonitorPanel } from "./panels/Monitor";
import { MultiPanel } from "./panels/Multi";
import { InterpretPanel } from "./panels/Interpret";
import { RolePlayPanel } from "./panels/RolePlay";
import { GroupChatPanel } from "./panels/GroupChat";
import { TopicPanel } from "./panels/Topic";
import { GroupTeachPanel } from "./panels/GroupTeach";
import { ExamPanel } from "./panels/Exam";
import { ExercisePanel } from "./panels/Exercise";
import { t } from "../shared/i18n";

const TITLES = (): Record<string, string> => ({
  monitor: t("rp.monitor"), multi: t("tool.multi"), interpret: t("tool.interpret"), roleplay: t("tool.roleplay"),
  groupchat: t("tool.groupchat"), topic: t("tool.topic"), groupteach: t("tool.groupteach"), exam: t("tool.exam"), exercise: t("tool.exercise"),
});

type MI = [string, () => void, boolean?];

function HeadMenu({ icon, items, title }: { icon: ReactNode; items: () => MI[]; title: string }) {
  const [open, setOpen] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!open) return;
    const c = () => setOpen(null);
    setTimeout(() => window.addEventListener("click", c, { once: true }));
    return () => window.removeEventListener("click", c);
  }, [open]);
  return (
    <>
      <button className="h" title={title} onClick={(e) => setOpen(e.currentTarget.getBoundingClientRect())}>{icon}<ChevronDown size={11} /></button>
      {open && (
        <div className="menu" style={{ left: Math.min(open.left, innerWidth - 230), top: open.bottom + 4 }}>
          {items().map(([l, f, on], i) => <button key={i} onClick={f}><span className="check">{on ? "✓" : ""}</span>{l}</button>)}
        </div>
      )}
    </>
  );
}

export function openWhiteboard() {
  invoke("open_window", { o: { label: "whiteboard", url: "whiteboard.html", title: t("rp.epointer"), full: true, transparent: true, top: true, decorations: false } }).catch(toastErr);
}

function Functions() {
  const panel = S.use((s) => s.panel);
  const F = (icon: ReactNode, label: string, run: () => void, on = false) => (
    <button className={"fbtn" + (on ? " on" : "")} onClick={run}>{icon}<span>{label}</span></button>
  );
  return (
    <div className="fgrid">
      {F(<MonitorPlay size={26} />, t("rp.monitor"), () => set({ panel: "monitor" }), panel === "monitor")}
      {F(<MousePointer2 size={26} />, t("rp.remote"), () => {
        const id = targets(true)[0];
        if (!id) return toast(t("rp.selectOne"), true);
        set({ control: id });
      })}
      {F(<Terminal size={26} />, t("rp.command"), () => openDialog("command"))}
      {F(<Highlighter size={26} />, t("rp.epointer"), openWhiteboard)}
      {F(<UserCheck size={26} />, t("rp.rollcall"), () => openDialog("rollcall"))}
      {F(<FolderUp size={26} />, t("rp.transfer"), () => openDialog("transfer"))}
      {F(<Power size={26} />, t("rp.power"), () => openDialog("power"))}
      {F(<Eye size={26} />, t("rp.showPanel"), () => send(targets(), { t: "view", v: "panel" }))}
      {F(<EyeOff size={26} />, t("rp.hidePanel"), () => send(targets(), { t: "view", v: "none" }))}
    </div>
  );
}

function Dock() {
  const voice = S.use((s) => s.voice);
  const recording = S.use((s) => s.recording);
  const settings = S.use((s) => s.cfg!.settings);
  const [level, setLevel] = useState(0);
  const [devices, setDevices] = useState<string[] | null>(null);
  useInterval(() => invoke<number>("audio_level").then(setLevel), 150);
  const spk = settings.spkGain ?? 1, mic = settings.micGain ?? 1;
  useEffect(() => {
    invoke("audio_gain", { mic, speaker: spk }).catch(() => {});
  }, [mic, spk]);
  useEffect(() => {
    if (settings.micDevice) invoke("audio_input", { name: settings.micDevice }).catch(() => {});
  }, []);
  const rec = async () => {
    if (recording) {
      await invoke("rec_stop").catch(toastErr);
      set({ recording: false });
      toast(t("rp.recSaved", { path: st().lastRecording }));
    } else {
      const p = await invoke<string>("rec_start", { path: null }).catch((e) => (toastErr(e), ""));
      if (p) set({ recording: true, lastRecording: p });
    }
  };
  const gain = (k: string, v: number) => saveCfg({ settings: { ...st().cfg!.settings, [k]: v } });
  return (
    <div className="dock">
      <div className="btns">
        <button className={voice.kind === "broadcast" ? "live" : ""} onClick={() => setVoice(voice.kind === "broadcast" ? { kind: "none" } : { kind: "broadcast" })}><Megaphone size={20} />{t("rp.broadcast")}</button>
        <button className={recording ? "on" : ""} onClick={rec}><Mic size={20} />{recording ? t("common.stop") : t("rp.record")}</button>
        <button onClick={() => (st().lastRecording ? openDialog("player", { path: st().lastRecording }) : toast(t("rp.nothingRec"), true))}><Play size={20} />{t("ui.play")}</button>
        <button onClick={async () => setDevices(devices ? null : await invoke<string[]>("audio_devices"))}><Settings2 size={20} />{t("rp.devices")}</button>
      </div>
      {devices && (
        <div className="card" style={{ padding: 6, gap: 2 }}>
          {[null, ...devices].map((d) => (
            <button key={d ?? "default"} className="btn ghost sm" style={{ justifyContent: "flex-start" }} onClick={() => {
              invoke("audio_input", { name: d }).catch(toastErr);
              saveCfg({ settings: { ...st().cfg!.settings, micDevice: d } });
              setDevices(null);
            }}>{(settings.micDevice ?? null) === d ? "✓ " : "   "}{d ?? t("rp.defaultMic")}</button>
          ))}
        </div>
      )}
      <div className="sl">
        <Volume2 size={16} /><input type="range" min={0} max={2} step={0.05} value={spk} onChange={(e) => gain("spkGain", +e.target.value)} aria-label={t("rp.spkVol")} />
        <Mic size={16} /><input type="range" min={0} max={2} step={0.05} value={mic} onChange={(e) => gain("micGain", +e.target.value)} aria-label={t("rp.micVol")} />
      </div>
      <Vu level={level} />
    </div>
  );
}

/** Panels whose activity keeps running while the teacher opens another tool: once opened they stay mounted, only hidden,
 *  so coming back still shows their Stop button (unmounting lost the "live" state while students kept playing). */
const KEEP = { multi: MultiPanel, interpret: InterpretPanel, roleplay: RolePlayPanel } as Record<string, () => ReactNode>;

export function RightPanel() {
  const panel = S.use((s) => s.panel);
  const opened = useRef(new Set<string>());
  if (KEEP[panel]) opened.current.add(panel);
  const view = S.use((s) => s.view);
  const setView = (v: StageView) => set({ view: v });
  return (
    <aside className="side">
      <div className="side-head">
        {panel !== "functions" && <button className="h" title={t("rp.back")} onClick={() => set({ panel: "functions" })}><ArrowLeft size={16} /></button>}
        <HeadMenu title={t("rp.view")} icon={<LayoutGrid size={17} />} items={() => [[t("rp.icons"), () => setView("icons"), view === "icons"], [t("rp.list"), () => setView("list"), view === "list"], [t("rp.thumbs"), () => setView("thumbs"), view === "thumbs"]]} />
        <HeadMenu title={t("rp.mgmt")} icon={<Wrench size={17} />} items={() => [
          [t("rp.addComp"), () => openDialog("pairing")],
          [t("rp.syncTime"), () => send("all", { t: "time", ms: Date.now() })],
          [t("rp.customize"), () => openDialog("toolbar")],
          [t("rp.resetAdmin"), async () => {
            const ids = targets(true);
            if (!ids.length) return toast(t("rp.selFirst"), true);
            const pw = await prompt(t("rp.adminPw"), { label: t("rp.adminPwFor", { count: ids.length }), password: true });
            if (pw != null) send(ids, { t: "set_admin", password: pw });
          }],
        ]} />
        <button className="h" title={t("rp.settings")} onClick={() => openDialog("settings")}><Settings2 size={17} /></button>
        <span className="title">{TITLES()[panel] ?? ""}</span>
      </div>
      <div className="side-body">
        {panel === "functions" && <Functions />}
        {panel === "monitor" && <MonitorPanel />}
        {[...opened.current].map((k) => { const P = KEEP[k]; return <div key={k} style={{ display: panel === k ? "contents" : "none" }}><P /></div>; })}
        {panel === "groupchat" && <GroupChatPanel />}
        {panel === "topic" && <TopicPanel />}
        {panel === "groupteach" && <GroupTeachPanel />}
        {panel === "exam" && <ExamPanel />}
        {panel === "exercise" && <ExercisePanel />}
      </div>
      <Dock />
    </aside>
  );
}
