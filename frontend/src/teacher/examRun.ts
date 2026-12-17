// Running an exam: papers A-D, timing, collection, grading, reports.
import { createStore } from "../shared/store";
import { Answers, Exam, grade, Graded, letter, toPaper, answerText } from "../shared/exam";
import { invoke, pickSave } from "../shared/tauri";
import { esc } from "../shared/print";
export { printPaper } from "../shared/print";
import { toast, toastErr } from "../shared/ui";
import { displayName, lanUrl, onlineIds, patchStudent, send, share, st } from "./state";
import { onStudentMsg } from "./hub";
import { MediaFile } from "./panels/media";
import { t } from "../shared/i18n";

export type Slot = { path: string; exam: Exam | null; ids: string[] };
export type Sub = { slot: number; answers: Answers; graded: Graded; at: number; final: boolean; oral: Record<string, string> };

export const ER = createStore({
  slots: [0, 1, 2, 3].map(() => ({ path: "", exam: null, ids: [] })) as Slot[],
  media: null as null | { file: MediaFile; at: number },
  limit: 0,
  minSubmit: 0,
  status: "idle" as "idle" | "running" | "suspended" | "done",
  startedAt: 0,
  endsAt: 0,
  assigned: {} as Record<string, number>,
  subs: {} as Record<string, Sub>,
  title: "",
});

let timers: number[] = [];
const clearTimers = () => (timers.forEach(clearTimeout), (timers = []));

export async function loadExamFile(path: string): Promise<Exam> {
  const e = JSON.parse(await invoke<string>("read_text", { path }));
  if (!Array.isArray(e.questions)) throw new Error(t("er.notPaper"));
  return e as Exam;
}

const shareFn = (p: string) => share(p).then(lanUrl);

/** Assign students to slots: explicit picks first, everyone else gets paper A (or the first loaded). */
function assignment(): Record<string, number> {
  const s = ER.get();
  const out: Record<string, number> = {};
  const first = s.slots.findIndex((x) => x.exam);
  for (const id of onlineIds()) out[id] = first;
  s.slots.forEach((x, i) => x.exam && x.ids.forEach((id) => (out[id] = i)));
  return out;
}

export async function beginExam(resume?: { answers: Record<string, Answers>; remainingMs: number }) {
  const s = ER.get();
  if (!s.slots.some((x) => x.exam)) return toast(t("er.loadOne"), true);
  const assigned = assignment();
  const now = Date.now();
  const endsAt = resume ? (resume.remainingMs > 0 ? now + resume.remainingMs : 0) : s.limit ? now + s.limit * 60000 : 0;
  const papers = await Promise.all(s.slots.map((x) => (x.exam ? toPaper(x.exam, shareFn) : null)));
  for (const [id, slot] of Object.entries(assigned)) {
    if (slot < 0) continue;
    send([id], {
      t: "view", v: "exam", paper: papers[slot], slot: letter(slot), endsAt, minSubmitAt: now + s.minSubmit * 60000,
      answers: resume?.answers[id] ?? null, title: s.slots[slot].exam!.title,
    });
    patchStudent(id, { score: undefined });
  }
  ER.set({ status: "running", startedAt: now, endsAt, assigned, subs: resume ? s.subs : {}, title: s.slots.find((x) => x.exam)!.exam!.title });
  clearTimers();
  if (s.media) {
    const url = lanUrl(s.media.file.url);
    timers.push(window.setTimeout(() => send(Object.keys(assigned), { t: "exam_media", url }), s.media.at * 60000));
  }
  if (endsAt) timers.push(window.setTimeout(() => stopExam(), endsAt - now + 1500));
}

export function stopExam() {
  clearTimers();
  send(Object.keys(ER.get().assigned), { t: "exam_stop" });
  ER.set({ status: "done" });
}

export async function suspendExam(note: string) {
  clearTimers();
  const s = ER.get();
  send(Object.keys(s.assigned), { t: "exam_suspend", note });
  await new Promise((r) => setTimeout(r, 1500)); // let current answers arrive
  const pending = {
    note, savedAt: Date.now(), remainingMs: s.endsAt ? s.endsAt - Date.now() : 0,
    slots: s.slots.map((x) => ({ path: x.path, ids: x.ids })), minSubmit: s.minSubmit,
    answers: Object.fromEntries(Object.entries(s.subs).map(([id, x]) => [id, x.answers])),
  };
  const dir = await invoke<string>("default_dir", { kind: "Exams" });
  await invoke("write_text", { path: `${dir}/pending-exam.json`, text: JSON.stringify(pending) }).catch(toastErr);
  ER.set({ status: "suspended" });
  toast(t("er.suspended"));
}

export async function continuePending() {
  try {
    const dir = await invoke<string>("default_dir", { kind: "Exams" });
    const p = JSON.parse(await invoke<string>("read_text", { path: `${dir}/pending-exam.json` }));
    const slots: Slot[] = await Promise.all(p.slots.map(async (x: { path: string; ids: string[] }) => ({ path: x.path, ids: x.ids, exam: x.path ? await loadExamFile(x.path) : null })));
    ER.set({ slots, minSubmit: p.minSubmit ?? 0 });
    await beginExam({ answers: p.answers ?? {}, remainingMs: p.remainingMs ?? 0 });
    toast(t("er.resumed", { time: new Date(p.savedAt).toLocaleTimeString() }) + (p.note ? ` (${p.note})` : ""));
  } catch {
    toast(t("er.noPending"), true);
  }
}

export function displayAnswers() {
  const s = ER.get();
  Object.entries(s.assigned).forEach(async ([id, slot]) => {
    const e = s.slots[slot]?.exam;
    if (!e) return;
    const paper = await toPaper({ ...e, random: false }, shareFn, true);
    send([id], { t: "view", v: "exam", paper, review: true, answers: s.subs[id]?.answers ?? {}, graded: s.subs[id]?.graded ?? null, slot: letter(slot), title: e.title });
  });
}

export const recollect = () => send(Object.keys(ER.get().assigned), { t: "exam_recollect" });

// ---------- collecting ----------
let wired = false;
export function wireExam() {
  if (wired) return;
  wired = true;
  onStudentMsg("exam_submit", (id, m) => {
    const s = ER.get();
    const slot = s.assigned[id];
    const e = s.slots[slot]?.exam;
    if (!e) return;
    const graded = grade(e, m.answers ?? {});
    const prev = s.subs[id];
    ER.set({ subs: { ...s.subs, [id]: { slot, answers: m.answers ?? {}, graded, at: Date.now(), final: !!m.final, oral: prev?.oral ?? {} } } });
    if (m.final) patchStudent(id, { score: String(graded.score) });
  });
  onStudentMsg("uploaded", (id, m) => {
    if (m.kind !== "ExamOral") return;
    const s = ER.get();
    const sub = s.subs[id] ?? { slot: s.assigned[id], answers: {}, graded: { score: 0, max: 0, per: {} }, at: Date.now(), final: false, oral: {} };
    ER.set({ subs: { ...s.subs, [id]: { ...sub, oral: { ...sub.oral, [m.meta?.q]: m.path } } } });
  });
}

// ---------- analysis & reports ----------

function fmtAnswer(e: Exam, qid: string, a: unknown): string {
  const q = e.questions.find((x) => x.id === qid);
  if (!q || a == null) return "";
  if (Array.isArray(a) && ["choice", "wrong", "picture"].includes(q.type)) return (a as number[]).map(letter).join(", ");
  if (Array.isArray(a)) return a.join("; ");
  return String(a);
}

export async function saveResults() {
  const s = ER.get();
  const p = await pickSave(`${s.title || "exam"}-results.html`, [{ name: t("er.webPage"), extensions: ["html"] }]);
  if (!p) return;
  const rows = Object.entries(s.subs).map(([id, x]) => {
    const stu = st().students[id];
    const e = s.slots[x.slot].exam!;
    return { id, name: stu ? displayName(stu) : id, host: stu?.info.host ?? "", ip: stu?.info.ip ?? "", macs: stu?.info.macs ?? [], user: stu?.info.user ?? "", sid: stu?.sid ?? "", paper: letter(x.slot), ...x, e };
  });
  const html = `<!doctype html><meta charset="utf-8"><title>${esc(s.title)} — ${esc(t("er.results"))}</title>
<style>body{font:14px system-ui;margin:24px;color:#111}table{border-collapse:collapse;margin:8px 0 24px}td,th{border:1px solid #ccc;padding:4px 8px;vertical-align:top}th{background:#f3f4f6}.bad{color:#b91c1c}.ok{color:#15803d}h2{margin-top:32px}input{width:60px}</style>
<h1>${esc(s.title)}</h1><p>${new Date(s.startedAt).toLocaleString()} · ${esc(t("er.subs", { n: rows.length, teacher: st().cfg!.teacher }))}</p>
<table><tr><th>${t("dl.student")}</th><th>${t("st.computer")}</th><th>IP</th><th>${t("ex.paper")}</th><th>${t("st.score")}</th><th>${t("ex.submitted")}</th></tr>
${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.host)}</td><td>${esc(r.ip)}</td><td>${esc(r.paper)}</td><td><b>${esc(r.graded.score)}</b> / ${esc(r.graded.max)}</td><td>${new Date(r.at).toLocaleTimeString()}</td></tr>`).join("")}</table>
${rows.map((r) => `<h2>${esc(r.name)} — ${esc(r.graded.score)} / ${esc(r.graded.max)}</h2><table><tr><th>#</th><th>${t("ex.type")}</th><th>${t("ex.question")}</th><th>${t("er.answer")}</th><th>${t("er.correctAnswer")}</th><th>${t("er.points")}</th></tr>
${r.e.questions.map((q, i) => { const got = r.graded.per[q.id]; return `<tr><td>${i + 1}</td><td>${esc(t("qt." + q.type))}</td><td>${esc(q.text)}</td><td>${esc(fmtAnswer(r.e, q.id, r.answers[q.id]))}${r.oral[q.id] ? `<br><a href="file:///${esc(r.oral[q.id])}">${esc(t("er.recording"))}</a>` : ""}</td><td>${esc(answerText(q))}</td><td class="${got == null ? "" : got >= q.score ? "ok" : "bad"}">${got == null ? `<input type="number" min="0" max="${esc(q.score)}" placeholder="/ ${esc(q.score)}">` : `${esc(got)} / ${esc(q.score)}`}</td></tr>`; }).join("")}</table>`).join("")}`;
  await invoke("write_text", { path: p, text: html }).catch(toastErr);
  const data = rows.map(({ e: _e, ...r }) => r);
  await invoke("write_text", { path: p.replace(/\.html?$/i, "") + ".answers.json", text: JSON.stringify({ title: s.title, slots: s.slots.map((x) => x.path), results: data }, null, 1) }).catch(toastErr);
  toast(t("er.saved", { path: p }));
  invoke("open_path", { path: p }).catch(() => {});
}
