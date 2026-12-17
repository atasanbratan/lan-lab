import { ReactNode, useEffect, useState } from "react";
import {
  AudioLines, BookOpen, ChevronDown, Clapperboard, Compass, Drama, FileCheck, Globe, Headphones, Info, Languages, LogOut,
  Megaphone, MessageSquareMore, MessagesSquare, MonitorPlay, OctagonX, PenLine, Radio, Speech, Usb, Users, Video, Wrench,
} from "lucide-react";
import { confirm, toast } from "../shared/ui";
import { closeDialog, openDialog, S, send, set, setVoice, startScreen, st, stopAll, stopCast, targets, Panel } from "./state";
import { startCamera, stopCamera } from "./camera";
import { toggleScreenRecording, isRecordingScreen } from "./recorder";

type MenuItem = { label: string; icon?: ReactNode; run: () => void; sep?: boolean };
export type Tool = { id: string; label: string; icon: ReactNode; run?: () => void; menu?: () => MenuItem[]; on?: () => boolean; cls?: string };

const panel = (p: Panel) => () => set({ panel: st().panel === p ? "functions" : p });
const need = (ids: string[], what: string) => {
  if (!ids.length) toast(`Select ${what} in the student area first`, true);
  return ids.length > 0;
};

export const TOOLS: Tool[] = [
  {
    id: "demo", label: "Voice Demo", icon: <Speech />, on: () => st().voice.kind === "demo",
    run: () => {
      if (st().voice.kind === "demo") return setVoice({ kind: "none" });
      const ids = targets(true);
      if (need(ids, "the student who will speak")) setVoice({ kind: "demo", ids });
    },
  },
  { id: "broadcast", label: "Broadcast", icon: <Megaphone />, on: () => st().voice.kind === "broadcast", run: () => setVoice(st().voice.kind === "broadcast" ? { kind: "none" } : { kind: "broadcast" }) },
  {
    id: "oral", label: "Oral training", icon: <AudioLines />, menu: () => [
      { label: "Store voice", run: () => openDialog("storeVoice") },
      { label: "Repeat practice", run: () => openDialog("repeat") },
      { label: "Sound practice", run: () => openDialog("soundPractice") },
      { label: "Voice compare", run: () => openDialog("compare") },
    ],
  },
  { id: "groupchat", label: "Group chat", icon: <MessagesSquare />, on: () => st().panel === "groupchat", run: panel("groupchat") },
  {
    id: "groupteach", label: "Group teaching", icon: <Users />, on: () => st().panel === "topic" || st().panel === "groupteach", menu: () => [
      { label: "Topic discussion", run: () => set({ panel: "topic" }) },
      { label: "Group management", run: () => openDialog("groups") },
      { label: "Group teaching", run: () => set({ panel: "groupteach" }) },
    ],
  },
  { id: "multi", label: "Multi Broadcast", icon: <Radio />, on: () => st().panel === "multi", run: panel("multi") },
  { id: "interpret", label: "Simultaneous translation", icon: <Languages />, on: () => st().panel === "interpret", run: panel("interpret") },
  { id: "roleplay", label: "Role playing", icon: <Drama />, on: () => st().panel === "roleplay", run: panel("roleplay") },
  { id: "video", label: "Video", icon: <Clapperboard />, run: () => openDialog("cinema") },
  { id: "camera", label: "Camera broadcast", icon: <Video />, on: () => st().cast === "camera", run: () => (st().cast === "camera" ? stopCamera() : startCamera()) },
  { id: "screen", label: "Screen Broadcast", icon: <MonitorPlay />, on: () => st().cast === "screen", run: () => (st().cast === "screen" ? stopCast() : startScreen()) },
  { id: "exam", label: "Exam", icon: <FileCheck />, on: () => st().panel === "exam", run: panel("exam") },
  { id: "oralExam", label: "Oral Exam", icon: <Headphones />, run: () => openDialog("oralExam") },
  { id: "exercise", label: "Class exercise", icon: <PenLine />, on: () => st().panel === "exercise", run: panel("exercise") },
  { id: "study", label: "Self-learning", icon: <BookOpen />, run: () => openDialog("study") },
  {
    id: "comm", label: "Messages", icon: <MessageSquareMore />, menu: () => [
      { label: "Send message", run: () => openDialog("chat") },
      { label: "Send notice", run: () => openDialog("notice") },
      { label: "View submitted files", run: () => openDialog("submitted") },
    ],
  },
  { id: "internet", label: "Internet access control", icon: <Globe />, run: () => openDialog("internet") },
  { id: "device", label: "Device Control", icon: <Usb />, run: () => openDialog("device") },
  { id: "web", label: "Web Demo", icon: <Compass />, run: () => openDialog("web") },
  {
    id: "tools", label: "Tools", icon: <Wrench />, menu: () => [
      { label: isRecordingScreen() ? "Stop screen recording" : "Screen recording", run: toggleScreenRecording },
      { label: "Student login", sep: true, run: () => studentsOnline(true) },
      { label: "Student logout", run: () => studentsOnline(false) },
      { label: "Lock keyboard and mouse", sep: true, run: () => lockInput(true) },
      { label: "Unlock keyboard and mouse", run: () => lockInput(false) },
      { label: "Lock screen", run: () => lockScreen(true) },
      { label: "Unlock screen", run: () => lockScreen(false) },
      { label: "Remote setting", sep: true, run: () => openDialog("remoteSettings") },
      { label: "Remote logon", run: () => send(targets(), { t: "logon_prompt" }) },
      { label: "Remote uninstall", run: remoteUninstall },
      { label: "Network test", sep: true, run: () => openDialog("nettest") },
      { label: "Update students", run: () => openDialog("updateStudents") },
    ],
  },
  { id: "stop", label: "Stop", icon: <OctagonX />, cls: "stop", run: () => { stopAll(); closeDialog(); } },
];

export async function lockInput(on: boolean) {
  const ids = targets();
  await send(ids, { t: "lock_input", kb: on, mouse: on });
  ids.forEach((id) => S.set((s) => ({ students: { ...s.students, [id]: { ...s.students[id], locked: on } } })));
}

export async function lockScreen(on: boolean) {
  const ids = targets();
  const s = st().cfg!.settings;
  await send(ids, on ? { t: "view", v: "lock", text: s.lockText || "Eyes on the teacher, please.", image: s.lockImage || "" } : { t: "view", v: "none" });
  await send(ids, { t: "lock_input", kb: on && s.lockKb !== false, mouse: on && s.lockMouse !== false });
  ids.forEach((id) => S.set((x) => ({ students: { ...x.students, [id]: { ...x.students[id], locked: on } } })));
}

async function studentsOnline(on: boolean) {
  const ids = st().sel;
  if (!need(ids, "students")) return;
  await send(ids, { t: on ? "online" : "offline" });
  ids.forEach((id) => S.set((s) => ({ students: { ...s.students, [id]: { ...s.students[id], offline: !on } } })));
}

async function remoteUninstall() {
  const ids = st().sel;
  if (!need(ids, "the students to uninstall")) return;
  if (await confirm("Remote uninstall", `Remove LanLab Student from ${ids.length} computer(s)? They stop auto-starting and quit; you must reinstall to bring them back.`)) send(ids, { t: "uninstall" });
}

function Menu({ items, at, onClose }: { items: MenuItem[]; at: { x: number; y: number }; onClose: () => void }) {
  useEffect(() => {
    const c = () => onClose();
    setTimeout(() => window.addEventListener("click", c, { once: true }));
    return () => window.removeEventListener("click", c);
  }, [onClose]);
  return (
    <div className="menu" style={{ left: Math.min(at.x, innerWidth - 230), top: at.y }} role="menu">
      {items.map((m, i) => (
        <div key={i}>
          {m.sep && <div className="sep" />}
          <button role="menuitem" onClick={() => { onClose(); m.run(); }}>{m.icon}{m.label}</button>
        </div>
      ))}
    </div>
  );
}

export function Toolbar() {
  // re-render when the "on" state of tools can change (one subscription each: a fresh array would loop forever)
  S.use((s) => s.voice);
  S.use((s) => s.cast);
  S.use((s) => s.panel);
  const visible = S.use((s) => s.cfg?.toolbar);
  const [menu, setMenu] = useState<{ items: MenuItem[]; at: { x: number; y: number } } | null>(null);
  const perms = S.use((s) => s.session?.perms);
  const tools = TOOLS.filter((t) => t.id === "stop" || ((!visible || visible.includes(t.id)) && (!Array.isArray(perms) || perms.includes(t.id))));
  return (
    <div className="toolbar" role="toolbar" aria-label="Teaching tools">
      {tools.map((t) => (
        <button key={t.id} className={"tool " + (t.on?.() ? "on " : "") + (t.cls ?? "")} title={t.label}
          onClick={(e) => {
            if (t.menu) {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ items: t.menu(), at: { x: r.left, y: r.bottom + 4 } });
            } else t.run?.();
          }}>
          {t.icon}
          <span>{t.label}</span>
          {t.menu && <ChevronDown size={12} className="caret" />}
        </button>
      ))}
      <div className="right">
        <button title="About" onClick={() => openDialog("about")}><Info size={18} /></button>
        <button title="Sign out" onClick={async () => { if (await confirm("Exit", "End the class and close the teacher console?")) { await stopAll(); window.close(); } }}><LogOut size={18} /></button>
      </div>
      {menu && <Menu items={menu.items} at={menu.at} onClose={() => setMenu(null)} />}
    </div>
  );
}
