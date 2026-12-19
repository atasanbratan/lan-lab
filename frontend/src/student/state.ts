// Student client state: everything the teacher tells us arrives as `cmd` events.
import { createStore } from "../shared/store";
import { invoke, listen } from "../shared/tauri";
import { toast } from "../shared/ui";
import { t } from "../shared/i18n";

/** Start recording the mic to a file; on failure tell the student why and return null. */
export const recStart = (name: string) =>
  invoke<string>("rec_start", { name }).catch((e) => (toast(/no microphone/.test(String(e)) ? t("err.noMic") : String(e), true), null));

/** The teacher's banner in this student's language (older teachers send only the text). */
export const bannerOf = (m: Msg): string => (m.bannerKey ? t(m.bannerKey, m.bannerVars) : m.banner ?? "");

export type Msg = { t?: string; [k: string]: any };
export type Teacher = { name: string; course: string; ip: string; http: number; ch?: number } | null;
/** State of the LanLab service (lanlab-studentd). */
export type Svc = { paired: boolean; room: string; teacherName: string; connected: boolean; teacher: Teacher; name: string; host: string; allowCommands: boolean; version: string; lang?: string };

export const S = createStore({
  svc: null as Svc | null,
  svcDown: false, // service not reachable
  joining: null as null | { admin: string }, // "Change classroom": join screen with the checked admin password
  settings: null as null | { admin: string }, // admin settings dialog
  teacher: null as Teacher,
  view: { v: "none" } as Msg,
  status: { banner: "", group: null as number | null, members: [] as string[] },
  chat: [] as { me: boolean; from: string; text: string; ts: number }[],
  chatOpen: false,
  notice: null as null | { text: string; secs: number; at: number },
  quiz: null as Msg | null,
  quizResult: null as null | { correct: number[] | null },
  rollcall: null as null | { secs: number; at: number },
  logon: false,
  offline: false,
  hand: false,
  leader: null as null | { group: number; name: string; perms: string[] },
  policy: { lockOnLoss: false, lockImage: "" },
  lastMedia: null as Msg | null, // latest media sync (pos/playing/muted)
  examEvent: null as Msg | null, // exam_media / exam_stop / exam_suspend / exam_recollect / oral_stop
});
export const st = S.get;
export const set = S.set;

/** Turn a teacher media path ("/f/…") or full URL into something the webview can load. */
export function abs(url: string): string {
  if (!url || /^[a-z]+:/i.test(url)) return url;
  const t = st().teacher;
  return t ? `http://${t.ip}:${t.http}${url}` : url;
}
/** "/f/…" path of a teacher URL (for the download command). */
export const pathOf = (url: string) => (/^https?:/i.test(url) ? new URL(url).pathname : url);

export const toTeacher = (msg: Msg) => invoke("emit", { msg }).catch((e) => toast(String(e), true));

const FULL_VIEWS = new Set(["lock"]);
/** Window mode follows what is on screen. */
export function windowFor(v: Msg): "full" | "window" | "top" | "panel" | "hidden" {
  if (FULL_VIEWS.has(v.v) || ((v.v === "screen" || v.v === "media") && v.full) || v.v === "exam") return "full";
  if (v.v === "none") return "hidden";
  if (v.v === "screen" || (v.v === "media" && v.video)) return "window"; // a big movable window: the 400px panel is too small to read a screen; audio keeps the panel
  return "top";
}

let current = "";
export function applyWindow() {
  const s = st();
  let m = windowFor(s.view);
  if (m === "hidden" && (s.quiz || s.rollcall || s.logon || s.notice || s.chatOpen || s.leader || !s.svc?.paired || s.svcDown || s.joining || s.settings)) m = "top";
  if (m === "hidden" && !s.teacher && s.policy.lockOnLoss && s.view.v === "lock") m = "full";
  if (m !== current) {
    current = m;
    invoke("window_mode", { mode: m }).catch(() => {});
  }
}
export const showPanel = () => {
  current = "";
  invoke("window_mode", { mode: "panel" }).catch(() => {});
};

export function startStudent() {
  S.subscribe(applyWindow);
  invoke<Svc>("svc_state").then((svc) => set({ svc, svcDown: false }), () => set({ svcDown: true }));
  listen<Svc | null>("svc_state", ({ payload }) => set(payload ? { svc: payload, svcDown: false } : { svcDown: true }));
  invoke<Teacher>("teacher").then((t) => set({ teacher: t || null }));
  listen<Teacher>("teacher", ({ payload }) => {
    const was = st().teacher;
    set({ teacher: payload });
    if (!payload) {
      // teacher gone: end activities; optionally lock (policy)
      set({ quiz: null, rollcall: null, leader: null, status: { banner: "", group: null, members: [] } });
      if (st().policy.lockOnLoss && was) set({ view: { t: "view", v: "lock", text: t("ss.lost") } });
      else if (st().view.v !== "exam") set({ view: { v: "none" } });
    } else if (st().view.v === "lock" && st().view.text === t("ss.lost")) set({ view: { v: "none" } });
  });
  listen<Msg>("cmd", ({ payload: m }) => onCmd(m));
  listen<{ path: string }>("file_received", ({ payload }) => toast(t("ss.received", { name: payload.path.split(/[\\/]/).pop()! })));
}

let viewSeq = 0;
function onCmd(m: Msg) {
  switch (m.t) {
    case "view":
      if (m.v === "panel") {
        set({ view: { v: "none" } });
        showPanel();
      } else set({ view: { ...m, seq: ++viewSeq }, lastMedia: null, examEvent: null }); // seq: each view (e.g. a new exam) remounts its component
      break;
    case "media":
      set((s) => ({ lastMedia: { ...(s.lastMedia ?? {}), ...m } }));
      break;
    case "status":
      set((s) => ({ status: { ...s.status, ...("banner" in m ? { banner: bannerOf(m) } : {}), ...("group" in m ? { group: m.group, members: m.members ?? [] } : {}) } }));
      break;
    case "chat":
      set((s) => ({ chat: [...s.chat, { me: false, from: m.from ?? t("dl.teacher"), text: m.text, ts: Date.now() }], chatOpen: true }));
      break;
    case "notice":
      set({ notice: { text: m.text, secs: m.secs ?? 0, at: Date.now() } });
      break;
    case "quiz":
      set({ quiz: m, quizResult: null });
      break;
    case "quiz_end":
      set({ quizResult: { correct: m.correct ?? null } });
      setTimeout(() => set({ quiz: null, quizResult: null }), 6000);
      break;
    case "rollcall":
      set({ rollcall: { secs: m.secs ?? 60, at: Date.now() } });
      break;
    case "rollcall_end":
      set({ rollcall: null });
      break;
    case "logon_prompt":
      set({ logon: true });
      break;
    case "offline":
      set({ offline: true });
      break;
    case "online":
      set({ offline: false, logon: true });
      break;
    case "policy":
      set({ policy: { lockOnLoss: !!m.lockOnLoss, lockImage: m.lockImage ?? "" } });
      break;
    case "leader":
      set({ leader: m.on ? { group: m.group, name: m.name, perms: m.perms ?? [] } : null });
      break;
    case "study_add":
      invoke("download", { path: pathOf(m.url), name: m.name }).then(() => toast(t("ss.studySaved", { name: m.name })), (e) => toast(String(e), true));
      break;
    case "exam_media": case "exam_stop": case "exam_suspend": case "exam_recollect": case "oral_stop":
      set({ examEvent: { ...m, at: Date.now() } });
      break;
    case "uninstall":
      toast(t("ss.removing"));
      break;
  }
}
