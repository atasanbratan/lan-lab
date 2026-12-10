import { createStore } from "../shared/store";
import { invoke } from "../shared/tauri";
import { toastErr } from "../shared/ui";

export const G = { CLASS: 0, TEACHER_ONLY: 1, PRIVATE: 2, FIRST_GROUP: 10 };

export interface StudentInfo {
  name: string; host: string; user: string; os: string; ip: string; macs: string[]; ver: string; local?: string;
}
export interface Student {
  id: string;
  info: StudentInfo;
  online: boolean;
  hand?: boolean;
  handAt?: number;
  score?: string;
  locked?: boolean;
  offline?: boolean; // teacher "Student logout"
  login?: string; // name the student typed at roll call / remote logon
  sid?: string; // student / exam number
  thumbAt?: number;
  wayland?: boolean; // student reported a Wayland session (screen features need Xorg)
}

export type Voice =
  | { kind: "none" }
  | { kind: "broadcast" }
  | { kind: "demo"; ids: string[] }
  | { kind: "intercom"; id: string; listenIn: boolean }
  | { kind: "groups"; groups: string[][]; listen: number | null; join: number | null }
  | { kind: "monitor"; id: string }
  | { kind: "interpret"; translator: string; teacherSource: boolean; comment: boolean }
  | { kind: "roleplay"; actors: string[] };

export type Panel =
  | "functions" | "multi" | "interpret" | "roleplay" | "groupchat" | "topic" | "groupteach" | "exam" | "exercise" | "monitor";

export type StageView = "icons" | "list" | "thumbs";

export interface Cfg {
  room: string; channel: number; teacher: string; course: string;
  accounts: { name: string; desc: string; perms: string | string[]; disabled: boolean }[];
  settings: Record<string, any>;
  layout: Record<string, { x: number; y: number; nick?: string }>;
  groups: { name: string; members: string[]; leader?: string; perms?: string[] }[];
  commands: { name: string; path: string; args: string }[];
  urls: string[];
  toolbar?: string[];
  lockIcons?: boolean;
  urlFilter?: { mode: string; black: string[]; white: string[] };
  procFilter?: { mode: string; black: string[]; white: string[] };
  device?: { usb: string; noexec: boolean; cdrom: boolean };
}

export const S = createStore({
  session: null as null | { user: string; perms: any; ip: string; channel: number; defaultRoom: string },
  cfg: null as Cfg | null,
  students: {} as Record<string, Student>,
  order: [] as string[],
  sel: [] as string[],
  voice: { kind: "none" } as Voice,
  cast: null as null | "screen" | "camera",
  panel: "functions" as Panel,
  view: "icons" as StageView,
  dialog: null as null | { id: string; props?: any },
  /** label shown on tiles while an activity assigns numbers (multi broadcast group, topic, exam paper) */
  tags: {} as Record<string, string>,
  recording: false,
  lastRecording: "",
  monitor: { on: false, ids: [] as string[] },
  control: null as null | string,
  /** "Add computers" is open */
  pairing: null as null | { pin: string; room: string },
  /** computers paired since the app started */
  paired: [] as { info: Partial<StudentInfo>; ts: number }[],
});

export const roomName = () => st().cfg?.room?.trim() || st().session?.defaultRoom || "";

export const st = () => S.get();
export const set = S.set;

export function displayName(s: Student): string {
  const c = st().cfg;
  const nick = c?.layout[s.id]?.nick;
  const mode = c?.settings.nameMode ?? "nick";
  if (mode === "host") return s.info.host;
  if (mode === "user") return s.info.user || s.info.host;
  return nick || s.login || s.info.name || s.info.host;
}

export const online = () => Object.values(st().students).filter((s) => s.online && !s.offline);
export const onlineIds = () => online().map((s) => s.id);

/** Selected online students; with nothing selected, all online students. */
export function targets(requireSel = false): string[] {
  const sel = st().sel.filter((id) => st().students[id]?.online);
  if (sel.length || requireSel) return sel;
  return onlineIds();
}

export async function send(ids: string[] | "all", msg: Record<string, unknown>) {
  try {
    await invoke("send", { ids: ids === "all" ? [] : ids, msg });
  } catch (e) {
    toastErr(e);
  }
}

export function patchStudent(id: string, p: Partial<Student>) {
  set((s) => (s.students[id] ? { students: { ...s.students, [id]: { ...s.students[id], ...p } } } : {}));
}

export async function saveCfg(patch: Partial<Cfg>) {
  const cfg = { ...st().cfg!, ...patch };
  set({ cfg });
  await invoke("cfg_set", { patch }).catch(toastErr);
}

// ---------------- voice routing ----------------

type Route = { listen: number[]; talk: number[] };

/** Compute per-machine routes for a voice mode. */
export function routesFor(v: Voice, ids: string[]): { teacher: Route; students: Record<string, Route> } {
  const none = (): Route => ({ listen: [], talk: [] });
  const students: Record<string, Route> = Object.fromEntries(ids.map((id) => [id, none()]));
  let teacher = none();
  const all = (r: Route) => ids.forEach((id) => (students[id] = { ...r }));
  switch (v.kind) {
    case "broadcast":
      teacher = { listen: [], talk: [G.CLASS] };
      all({ listen: [G.CLASS], talk: [] });
      break;
    case "demo":
      teacher = { listen: [G.CLASS], talk: [] };
      all({ listen: [G.CLASS], talk: [] });
      v.ids.forEach((id) => (students[id] = { listen: [G.CLASS], talk: [G.CLASS] }));
      break;
    case "intercom":
      teacher = { listen: [G.PRIVATE], talk: [G.PRIVATE] };
      if (v.listenIn) all({ listen: [G.PRIVATE], talk: [] });
      students[v.id] = { listen: [G.PRIVATE], talk: [G.PRIVATE] };
      break;
    case "groups":
      v.groups.forEach((g, i) => g.forEach((id) => (students[id] = { listen: [G.FIRST_GROUP + i], talk: [G.FIRST_GROUP + i] })));
      if (v.join != null) teacher = { listen: [G.FIRST_GROUP + v.join], talk: [G.FIRST_GROUP + v.join] };
      else if (v.listen != null) teacher = { listen: [G.FIRST_GROUP + v.listen], talk: [] };
      break;
    case "monitor":
      teacher = { listen: [G.PRIVATE], talk: [] };
      students[v.id] = { listen: [], talk: [G.PRIVATE] };
      break;
    case "interpret":
      all({ listen: [G.CLASS], talk: [] });
      if (v.comment) {
        teacher = { listen: [], talk: [G.CLASS] };
        students[v.translator] = { listen: [G.CLASS], talk: [] };
      } else {
        teacher = { listen: [G.CLASS], talk: v.teacherSource ? [G.TEACHER_ONLY] : [] };
        students[v.translator] = { listen: v.teacherSource ? [G.TEACHER_ONLY] : [], talk: [G.CLASS] };
      }
      break;
    case "roleplay":
      teacher = { listen: [G.CLASS], talk: [] };
      all({ listen: [G.CLASS], talk: [] });
      v.actors.forEach((id) => (students[id] = { listen: [G.CLASS], talk: [G.CLASS] }));
      break;
  }
  return { teacher, students };
}

/** Switch the classroom voice mode (exclusive: replaces the previous one). */
export async function setVoice(v: Voice) {
  set({ voice: v });
  const { teacher, students } = routesFor(v, onlineIds());
  await invoke("audio_routes", teacher).catch(toastErr);
  await Promise.all(Object.entries(students).map(([id, r]) => send([id], { t: "audio", ...r })));
}

/** Re-send routes after a student (re)joins mid-activity. */
export function reapplyVoiceTo(id: string) {
  const r = routesFor(st().voice, [id]).students[id];
  send([id], { t: "audio", ...r });
}

export function talkingIds(): Set<string> {
  const { students } = routesFor(st().voice, onlineIds());
  return new Set(Object.entries(students).filter(([, r]) => r.talk.length).map(([id]) => id));
}

// ---------------- activities ----------------

export async function startScreen(full = true) {
  const s = st().cfg!.settings;
  await stopCast();
  await invoke("cast_start", { group: G.CLASS, fps: s.castFps ?? 6, maxW: s.castWidth ?? 1600, quality: s.castQuality ?? 60, monitor: s.castMonitor ?? 0 }).catch(toastErr);
  const ids = targets();
  await send(ids, { t: "video", groups: [G.CLASS] });
  await send(ids, { t: "view", v: "screen", g: G.CLASS, full: s.castWindowed ? false : full, lock: !!s.castLockInput, title: "Teacher's screen" });
  if (s.castLockInput) await send(ids, { t: "lock_input", kb: true, mouse: true });
  set({ cast: "screen" });
  if (s.castWithVoice) setVoice({ kind: "broadcast" });
}

export async function stopCast() {
  if (!st().cast) return;
  window.dispatchEvent(new Event("lanlab-cast-stop"));
  await invoke("cast_stop").catch(() => {});
  set({ cast: null });
  await send("all", { t: "video", groups: [] });
  await send("all", { t: "view", v: "none" });
  await send("all", { t: "lock_input", kb: false, mouse: false });
}

/** Toolbar "Stop": end every running activity and free all students. */
export async function stopAll() {
  await setVoice({ kind: "none" });
  await stopCast();
  window.dispatchEvent(new Event("lanlab-stop"));
  await send("all", { t: "view", v: "none" });
  await send("all", { t: "video", groups: [] });
  set({ tags: {}, panel: "functions" });
}

export function openDialog(id: string, props?: any) {
  set({ dialog: { id, props } });
}
export const closeDialog = () => set({ dialog: null });

/** Student URL for a teacher media-server path. */
export function lanUrl(path: string) {
  return `http://${st().session?.ip ?? "127.0.0.1"}:47813${path}`;
}
export const localUrl = (path: string) => `http://127.0.0.1:47813${path}`;

export async function share(path: string): Promise<string> {
  return invoke<string>("share", { path });
}
