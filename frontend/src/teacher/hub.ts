// Student events → teacher state. Feature panels subscribe with `onStudentMsg`.
import { invoke, listen } from "../shared/tauri";
import { createStore } from "../shared/store";
import { toast } from "../shared/ui";
import { displayName, patchStudent, reapplyVoiceTo, S, send, st, StudentInfo, G, License } from "./state";
import { t } from "../shared/i18n";

type Msg = { t: string; [k: string]: any };
const bus = new EventTarget();
export const CHAT_MAX = 200;

export function onStudentMsg(t: string, f: (id: string, m: Msg) => void): () => void {
  const h = (e: Event) => {
    const { id, msg } = (e as CustomEvent).detail;
    if (msg.t === t) f(id, msg);
  };
  bus.addEventListener("msg", h);
  return () => bus.removeEventListener("msg", h);
}

export const chats = createStore({
  log: {} as Record<string, { me: boolean; text: string; ts: number }[]>,
  unread: {} as Record<string, number>,
  notices: [] as { text: string; ts: number }[],
});
export const files = createStore({ list: [] as { id: string; who: string; path: string; kind: string; ts: number }[] });
export const xfers = createStore({ list: {} as Record<string, { done: number; total: number; finished?: boolean }> });

function place(id: string) {
  const cfg = st().cfg!;
  if (cfg.layout[id]) return;
  const taken = new Set(Object.values(cfg.layout).map((p) => `${p.x},${p.y}`));
  for (let i = 0; ; i++) {
    const x = (i % 8) * 120 + 24, y = Math.floor(i / 8) * 118 + 24;
    if (!taken.has(`${x},${y}`)) {
      cfg.layout[id] = { x, y };
      return;
    }
  }
}

function join(p: { id: string; info: StudentInfo }) {
  place(p.id);
  S.set((s) => ({
    students: { ...s.students, [p.id]: { ...(s.students[p.id] ?? {}), id: p.id, info: p.info, online: true, hand: false, wayland: false } },
    order: s.order.includes(p.id) ? s.order : [...s.order, p.id],
  }));
  // bring a late joiner into whatever is running
  const s = st();
  if (s.voice.kind !== "none") reapplyVoiceTo(p.id);
  if (s.cast) {
    send([p.id], { t: "video", groups: [G.CLASS] });
    send([p.id], { t: "view", v: "screen", g: G.CLASS, full: s.cast === "camera" ? false : !s.cfg!.settings.castWindowed, titleKey: s.cast === "camera" ? "cam.title" : undefined });
  }
  const dev = s.cfg!.layout[p.id]?.device;
  if (dev && (dev.usb !== "allow" || dev.noexec || !dev.cdrom)) send([p.id], { t: "device", ...dev });
  const pol = s.cfg!.settings;
  send([p.id], { t: "policy", lockOnLoss: !!pol.lockOnLoss, hideTray: !!pol.hideTray, handClear: pol.handClear ?? 0, lockImage: pol.lockText ?? "" });
  if (s.cfg!.urlFilter || s.cfg!.procFilter) {
    const u = s.cfg!.urlFilter, pr = s.cfg!.procFilter;
    send([p.id], { t: "netfilter", url: u && { mode: u.mode, list: u.mode === "white" ? u.white : u.black }, proc: pr && { mode: pr.mode, list: pr.mode === "white" ? pr.white : pr.black } });
  }
}

/** After sign-in: add students that are already connected (a reloaded page missed their `join`). */
export const syncStudents = () => invoke<{ id: string; info: StudentInfo }[] | null>("students").then((l) => l?.forEach(join)).catch(() => {});

export function startHub() {
  listen<{ ev: string; id: string; info: StudentInfo }>("student", ({ payload: p }) => {
    if (p.ev === "join") join(p);
    else if (p.ev === "info") {
      const s = st().students[p.id];
      if (s) patchStudent(p.id, { info: { ...s.info, ...p.info } });
    } else {
      patchStudent(p.id, { online: false, hand: false });
    }
  });
  listen<{ info: Partial<StudentInfo> }>("paired", ({ payload: { info } }) => {
    S.set((s) => ({ paired: [...s.paired, { info, ts: Date.now() }] }));
    toast(t("hub.added", { host: info.host ?? info.ip ?? t("hub.aComputer") }));
  });
  listen<{ pin?: string; closed?: boolean }>("pairing", ({ payload: { pin, closed } }) => {
    if (closed) {
      // the teacher backend stops pairing after too many wrong PINs
      S.set((s) => ({ pairing: null, dialog: s.dialog?.id === "pairing" ? null : s.dialog }));
      toast(t("hub.pairStopped"), true);
    } else if (pin) S.set((s) => (s.pairing ? { pairing: { ...s.pairing, pin } } : {}));
  });
  listen<{ id: string; msg: Msg }>("msg", ({ payload: { id, msg } }) => {
    const s = st().students[id];
    const who = s ? displayName(s) : id;
    switch (msg.t) {
      case "hand":
        patchStudent(id, { hand: !!msg.on, handAt: Date.now() });
        if (msg.on) toast(t("hub.hand", { who }));
        break;
      case "chat":
        // student-provided: coerce to string; keep the last CHAT_MAX lines per student
        chats.set((c) => ({ log: { ...c.log, [id]: [...(c.log[id] ?? []), { me: false, text: String(msg.text ?? ""), ts: Date.now() }].slice(-CHAT_MAX) }, unread: { ...c.unread, [id]: (c.unread[id] ?? 0) + 1 } }));
        toast(`💬 ${who}: ${String(msg.text ?? "").slice(0, 80)}`);
        break;
      case "err":
        toast(t("hub.err", { who, what: msg.what, error: msg.error }), true);
        break;
      case "uploaded":
        if (msg.kind === "Submitted" || msg.kind === "Practice") {
          files.set((f) => ({ list: [{ id, who, path: String(msg.path ?? ""), kind: msg.kind, ts: Date.now() }, ...f.list] }));
          if (st().cfg!.settings.notifySubmit !== false) toast(t("hub.submitted", { who, file: String(msg.path).split(/[\\/]/).pop()! }));
        }
        break;
      case "warn":
        if (msg.what === "wayland") patchStudent(id, { wayland: true });
        break;
      case "login":
        patchStudent(id, { login: String(msg.name ?? ""), sid: msg.sid == null ? msg.sid : String(msg.sid) });
        break;
    }
    bus.dispatchEvent(new CustomEvent("msg", { detail: { id, msg } }));
  });
  listen<License>("license", ({ payload }) => S.set({ license: payload }));
  listen<{ max: number }>("license_limit", ({ payload }) => S.set({ limitHit: payload.max }));
  listen<string>("toast", ({ payload }) => toast(payload, true));
  listen<{ tid: string; done: number; total: number; finished?: boolean }>("xfer", ({ payload: p }) => xfers.set((x) => ({ list: { ...x.list, [p.tid]: p } })));
  listen<string>("thumb", ({ payload: id }) => patchStudent(id, { thumbAt: Date.now() }));

  // auto-clear raised hands after N seconds (setting)
  setInterval(() => {
    const n = st().cfg?.settings.handClear;
    if (!n) return;
    const now = Date.now();
    for (const s of Object.values(st().students)) if (s.hand && s.handAt && now - s.handAt > n * 1000) patchStudent(s.id, { hand: false });
  }, 2000);
}
