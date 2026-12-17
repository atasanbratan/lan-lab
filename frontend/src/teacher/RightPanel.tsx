import { ReactNode, useEffect, useState } from "react";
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

const TITLES: Record<string, string> = {
  monitor: "Screen Monitoring", multi: "Multi Broadcast", interpret: "Simultaneous translation", roleplay: "Role playing",
  groupchat: "Group chat", topic: "Topic discussion", groupteach: "Group teaching", exam: "Exam", exercise: "Class exercise",
};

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
  invoke("open_window", { o: { label: "whiteboard", url: "whiteboard.html", title: "ePointer", full: true, transparent: true, top: true, decorations: false } }).catch(toastErr);
}

function Functions() {
  const panel = S.use((s) => s.panel);
  const F = (icon: ReactNode, label: string, run: () => void, on = false) => (
    <button className={"fbtn" + (on ? " on" : "")} onClick={run}>{icon}<span>{label}</span></button>
  );
  return (
    <div className="fgrid">
      {F(<MonitorPlay size={26} />, "Screen Monitoring", () => set({ panel: "monitor" }), panel === "monitor")}
      {F(<MousePointer2 size={26} />, "Remote Control", () => {
        const id = targets(true)[0];
        if (!id) return toast("Select one student first", true);
        set({ control: id });
      })}
      {F(<Terminal size={26} />, "Remote Command", () => openDialog("command"))}
      {F(<Highlighter size={26} />, "ePointer", openWhiteboard)}
      {F(<UserCheck size={26} />, "Roll Call", () => openDialog("rollcall"))}
      {F(<FolderUp size={26} />, "Transfer Files", () => openDialog("transfer"))}
      {F(<Power size={26} />, "Start & Shutdown", () => openDialog("power"))}
      {F(<Eye size={26} />, "Show Panel", () => send(targets(), { t: "view", v: "panel" }))}
      {F(<EyeOff size={26} />, "Hide Panel", () => send(targets(), { t: "view", v: "none" }))}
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
      toast("Recording saved: " + st().lastRecording);
    } else {
      const p = await invoke<string>("rec_start", { path: null }).catch((e) => (toastErr(e), ""));
      if (p) set({ recording: true, lastRecording: p });
    }
  };
  const gain = (k: string, v: number) => saveCfg({ settings: { ...st().cfg!.settings, [k]: v } });
  return (
    <div className="dock">
      <div className="btns">
        <button className={voice.kind === "broadcast" ? "live" : ""} onClick={() => setVoice(voice.kind === "broadcast" ? { kind: "none" } : { kind: "broadcast" })}><Megaphone size={20} />Broadcast</button>
        <button className={recording ? "on" : ""} onClick={rec}><Mic size={20} />{recording ? "Stop" : "Record"}</button>
        <button onClick={() => (st().lastRecording ? openDialog("player", { path: st().lastRecording }) : toast("Nothing recorded yet", true))}><Play size={20} />Play</button>
        <button onClick={async () => setDevices(devices ? null : await invoke<string[]>("audio_devices"))}><Settings2 size={20} />Devices</button>
      </div>
      {devices && (
        <div className="card" style={{ padding: 6, gap: 2 }}>
          {[null, ...devices].map((d) => (
            <button key={d ?? "default"} className="btn ghost sm" style={{ justifyContent: "flex-start" }} onClick={() => {
              invoke("audio_input", { name: d }).catch(toastErr);
              saveCfg({ settings: { ...st().cfg!.settings, micDevice: d } });
              setDevices(null);
            }}>{(settings.micDevice ?? null) === d ? "✓ " : "   "}{d ?? "System default microphone"}</button>
          ))}
        </div>
      )}
      <div className="sl">
        <Volume2 size={16} /><input type="range" min={0} max={2} step={0.05} value={spk} onChange={(e) => gain("spkGain", +e.target.value)} aria-label="Speaker volume" />
        <Mic size={16} /><input type="range" min={0} max={2} step={0.05} value={mic} onChange={(e) => gain("micGain", +e.target.value)} aria-label="Microphone volume" />
      </div>
      <Vu level={level} />
    </div>
  );
}

export function RightPanel() {
  const panel = S.use((s) => s.panel);
  const view = S.use((s) => s.view);
  const setView = (v: StageView) => set({ view: v });
  return (
    <aside className="side">
      <div className="side-head">
        {panel !== "functions" && <button className="h" title="Back to functions" onClick={() => set({ panel: "functions" })}><ArrowLeft size={16} /></button>}
        <HeadMenu title="Student view" icon={<LayoutGrid size={17} />} items={() => [["Icons", () => setView("icons"), view === "icons"], ["List", () => setView("list"), view === "list"], ["Screen thumbnails", () => setView("thumbs"), view === "thumbs"]]} />
        <HeadMenu title="Management tools" icon={<Wrench size={17} />} items={() => [
          ["Add computers…", () => openDialog("pairing")],
          ["Synchronize students' system time", () => send("all", { t: "time", ms: Date.now() })],
          ["Customize toolbar…", () => openDialog("toolbar")],
          ["Reset student admin password…", async () => {
            const ids = targets(true);
            if (!ids.length) return toast("Select students first", true);
            const pw = await prompt("Student admin password", { label: `New administrator password for ${ids.length} student(s)`, password: true });
            if (pw != null) send(ids, { t: "set_admin", password: pw });
          }],
        ]} />
        <button className="h" title="Settings" onClick={() => openDialog("settings")}><Settings2 size={17} /></button>
        <span className="title">{TITLES[panel] ?? ""}</span>
      </div>
      <div className="side-body">
        {panel === "functions" && <Functions />}
        {panel === "monitor" && <MonitorPanel />}
        {panel === "multi" && <MultiPanel />}
        {panel === "interpret" && <InterpretPanel />}
        {panel === "roleplay" && <RolePlayPanel />}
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
