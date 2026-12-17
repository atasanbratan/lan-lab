import { ReactNode, useEffect, useState } from "react";
import {
  AudioLines, BookOpen, ChevronDown, Clapperboard, Compass, Drama, FileCheck, Globe, Headphones, Info, Languages, LogOut,
  Megaphone, MessageSquareMore, MessagesSquare, MonitorPlay, OctagonX, PenLine, Radio, Speech, Usb, Users, Video, Wrench,
} from "lucide-react";
import { confirm, toast } from "../shared/ui";
import { closeDialog, openDialog, S, send, set, setVoice, startScreen, st, stopAll, stopCast, targets, Panel } from "./state";
import { startCamera, stopCamera } from "./camera";
import { toggleScreenRecording, isRecordingScreen } from "./recorder";
import { t } from "../shared/i18n";

type MenuItem = { label: string; icon?: ReactNode; run: () => void; sep?: boolean };
export type Tool = { id: string; label: string; icon: ReactNode; run?: () => void; menu?: () => MenuItem[]; on?: () => boolean; cls?: string };

const panel = (p: Panel) => () => set({ panel: st().panel === p ? "functions" : p });
const need = (ids: string[], msg: string) => {
  if (!ids.length) toast(msg, true);
  return ids.length > 0;
};

export const TOOLS: Tool[] = [
  {
    id: "demo", get label() { return t("tool.demo"); }, icon: <Speech />, on: () => st().voice.kind === "demo",
    run: () => {
      if (st().voice.kind === "demo") return setVoice({ kind: "none" });
      const ids = targets(true);
      if (need(ids, t("tb.needSpeaker"))) setVoice({ kind: "demo", ids });
    },
  },
  { id: "broadcast", get label() { return t("tool.broadcast"); }, icon: <Megaphone />, on: () => st().voice.kind === "broadcast", run: () => setVoice(st().voice.kind === "broadcast" ? { kind: "none" } : { kind: "broadcast" }) },
  {
    id: "oral", get label() { return t("tool.oral"); }, icon: <AudioLines />, menu: () => [
      { label: t("tool.storeVoice"), run: () => openDialog("storeVoice") },
      { label: t("tool.repeat"), run: () => openDialog("repeat") },
      { label: t("tool.soundPractice"), run: () => openDialog("soundPractice") },
      { label: t("tool.compare"), run: () => openDialog("compare") },
    ],
  },
  { id: "groupchat", get label() { return t("tool.groupchat"); }, icon: <MessagesSquare />, on: () => st().panel === "groupchat", run: panel("groupchat") },
  {
    id: "groupteach", get label() { return t("tool.groupteach"); }, icon: <Users />, on: () => st().panel === "topic" || st().panel === "groupteach", menu: () => [
      { label: t("tool.topic"), run: () => set({ panel: "topic" }) },
      { label: t("tool.groupMgmt"), run: () => openDialog("groups") },
      { label: t("tool.groupteach"), run: () => set({ panel: "groupteach" }) },
    ],
  },
  { id: "multi", get label() { return t("tool.multi"); }, icon: <Radio />, on: () => st().panel === "multi", run: panel("multi") },
  { id: "interpret", get label() { return t("tool.interpret"); }, icon: <Languages />, on: () => st().panel === "interpret", run: panel("interpret") },
  { id: "roleplay", get label() { return t("tool.roleplay"); }, icon: <Drama />, on: () => st().panel === "roleplay", run: panel("roleplay") },
  { id: "video", get label() { return t("tool.video"); }, icon: <Clapperboard />, run: () => openDialog("cinema") },
  { id: "camera", get label() { return t("tool.camera"); }, icon: <Video />, on: () => st().cast === "camera", run: () => (st().cast === "camera" ? stopCamera() : startCamera()) },
  { id: "screen", get label() { return t("tool.screen"); }, icon: <MonitorPlay />, on: () => st().cast === "screen", run: () => (st().cast === "screen" ? stopCast() : startScreen()) },
  { id: "exam", get label() { return t("tool.exam"); }, icon: <FileCheck />, on: () => st().panel === "exam", run: panel("exam") },
  { id: "oralExam", get label() { return t("tool.oralExam"); }, icon: <Headphones />, run: () => openDialog("oralExam") },
  { id: "exercise", get label() { return t("tool.exercise"); }, icon: <PenLine />, on: () => st().panel === "exercise", run: panel("exercise") },
  { id: "study", get label() { return t("tool.study"); }, icon: <BookOpen />, run: () => openDialog("study") },
  {
    id: "comm", get label() { return t("tool.comm"); }, icon: <MessageSquareMore />, menu: () => [
      { label: t("tool.sendMsg"), run: () => openDialog("chat") },
      { label: t("tool.notice"), run: () => openDialog("notice") },
      { label: t("tool.submitted"), run: () => openDialog("submitted") },
    ],
  },
  { id: "internet", get label() { return t("tool.internet"); }, icon: <Globe />, run: () => openDialog("internet") },
  { id: "device", get label() { return t("tool.device"); }, icon: <Usb />, run: () => openDialog("device") },
  { id: "web", get label() { return t("tool.web"); }, icon: <Compass />, run: () => openDialog("web") },
  {
    id: "tools", get label() { return t("tool.tools"); }, icon: <Wrench />, menu: () => [
      { label: isRecordingScreen() ? t("tool.stopScreenRec") : t("tool.screenRec"), run: toggleScreenRecording },
      { label: t("tool.login"), sep: true, run: () => studentsOnline(true) },
      { label: t("tool.logout"), run: () => studentsOnline(false) },
      { label: t("tool.lockInput"), sep: true, run: () => lockInput(true) },
      { label: t("tool.unlockInput"), run: () => lockInput(false) },
      { label: t("tool.lockScreen"), run: () => lockScreen(true) },
      { label: t("tool.unlockScreen"), run: () => lockScreen(false) },
      { label: t("tool.remoteSetting"), sep: true, run: () => openDialog("remoteSettings") },
      { label: t("tool.remoteLogon"), run: () => send(targets(), { t: "logon_prompt" }) },
      { label: t("tool.uninstall"), run: remoteUninstall },
      { label: t("tool.nettest"), sep: true, run: () => openDialog("nettest") },
      { label: t("tool.updateStudents"), run: () => openDialog("updateStudents") },
    ],
  },
  { id: "stop", get label() { return t("common.stop"); }, icon: <OctagonX />, cls: "stop", run: () => { stopAll(); closeDialog(); } },
];

export async function lockInput(on: boolean) {
  const ids = targets();
  await send(ids, { t: "lock_input", kb: on, mouse: on });
  ids.forEach((id) => S.set((s) => ({ students: { ...s.students, [id]: { ...s.students[id], locked: on } } })));
}

export async function lockScreen(on: boolean) {
  const ids = targets();
  const s = st().cfg!.settings;
  await send(ids, on ? { t: "view", v: "lock", text: s.lockText || t("tb.lockText"), image: s.lockImage || "" } : { t: "view", v: "none" });
  await send(ids, { t: "lock_input", kb: on && s.lockKb !== false, mouse: on && s.lockMouse !== false });
  ids.forEach((id) => S.set((x) => ({ students: { ...x.students, [id]: { ...x.students[id], locked: on } } })));
}

async function studentsOnline(on: boolean) {
  const ids = st().sel;
  if (!need(ids, t("tb.needStudents"))) return;
  await send(ids, { t: on ? "online" : "offline" });
  ids.forEach((id) => S.set((s) => ({ students: { ...s.students, [id]: { ...s.students[id], offline: !on } } })));
}

async function remoteUninstall() {
  const ids = st().sel;
  if (!need(ids, t("tb.needUninstall"))) return;
  if (await confirm(t("tool.uninstall"), t("tb.uninstallQ", { count: ids.length }))) send(ids, { t: "uninstall" });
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
  const tools = TOOLS.filter((x) => x.id === "stop" || ((!visible || visible.includes(x.id)) && (!Array.isArray(perms) || perms.includes(x.id))));
  return (
    <div className="toolbar" role="toolbar" aria-label={t("tb.aria")}>
      {tools.map((tool) => (
        <button key={tool.id} className={"tool " + (tool.on?.() ? "on " : "") + (tool.cls ?? "")} title={tool.label}
          onClick={(e) => {
            if (tool.menu) {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ items: tool.menu(), at: { x: r.left, y: r.bottom + 4 } });
            } else tool.run?.();
          }}>
          {tool.icon}
          <span>{tool.label}</span>
          {tool.menu && <ChevronDown size={12} className="caret" />}
        </button>
      ))}
      <div className="right">
        <button title={t("tb.about")} onClick={() => openDialog("about")}><Info size={18} /></button>
        <button title={t("tb.signOut")} onClick={async () => { if (await confirm(t("tb.exit"), t("tb.exitQ"))) { await stopAll(); window.close(); } }}><LogOut size={18} /></button>
      </div>
      {menu && <Menu items={menu.items} at={menu.at} onClose={() => setMenu(null)} />}
    </div>
  );
}
