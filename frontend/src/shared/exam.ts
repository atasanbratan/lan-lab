// Exam paper model shared by the editor, teacher console and student client.

export type QType = "choice" | "wrong" | "picture" | "fill" | "match" | "essay" | "subjective" | "oral";

export const QTYPES: { id: QType; label: string; objective: boolean }[] = [
  { id: "choice", label: "Choice", objective: true },
  { id: "fill", label: "Fill in", objective: true },
  { id: "essay", label: "Essay", objective: false },
  { id: "oral", label: "Oral", objective: false },
  { id: "subjective", label: "Subjective question", objective: false },
  { id: "wrong", label: "Choose the wrong one", objective: true },
  { id: "picture", label: "Picture multiple choice", objective: true },
  { id: "match", label: "Connection line", objective: true },
];

export interface Question {
  id: string;
  type: QType;
  text: string;
  /** choice/wrong/picture option texts (picture: image file path) */
  options: string[];
  /** indexes of correct options (for "wrong": the incorrect statement(s) to pick) */
  answer: number[];
  /** fill: accepted answers per blank, alternatives separated by "|" */
  blanks: string[];
  /** match: correct left → right pairs */
  pairs: [string, string][];
  /** reference answer for essay/subjective/oral (not sent to students) */
  key: string;
  score: number;
  attach: string[];
  group?: string;
}

export interface QGroup {
  id: string;
  title: string;
  text: string;
  attach: string[];
}

export interface Exam {
  version: 1;
  title: string;
  random: boolean;
  questions: Question[];
  groups: QGroup[];
  attach: string[];
}

/** What students receive: no answers; attachments as URL paths. */
export interface PaperQ {
  id: string;
  n: number;
  type: QType;
  text: string;
  options: string[];
  multi: boolean;
  blanks: number;
  left: string[];
  right: string[];
  score: number;
  attach: { name: string; url: string }[];
  group?: { title: string; text: string; attach: { name: string; url: string }[] };
  /** only present when the teacher reveals answers */
  answerText?: string;
}
export interface Paper {
  title: string;
  questions: PaperQ[];
  attach: { name: string; url: string }[];
}

export type Answers = Record<string, unknown>;

export const uid = () => Math.random().toString(36).slice(2, 10);

export function newQuestion(type: QType = "choice"): Question {
  return { id: uid(), type, text: "", options: ["", "", "", ""], answer: [], blanks: [""], pairs: [["", ""], ["", ""], ["", ""]], key: "", score: 0, attach: [] };
}

export function newExam(): Exam {
  return { version: 1, title: "", random: false, questions: [newQuestion()], groups: [], attach: [] };
}

export const letter = (i: number) => String.fromCharCode(65 + i);

export function maxScore(e: Exam): number {
  return e.questions.reduce((s, q) => s + (q.score || 0), 0);
}

/** Spread `total` evenly (integers, remainder to the first questions). */
export function equalScores(e: Exam, total = 100): Exam {
  const n = e.questions.length || 1, base = Math.floor(total / n), rest = total - base * n;
  return { ...e, questions: e.questions.map((q, i) => ({ ...q, score: base + (i < rest ? 1 : 0) })) };
}

export function answerText(q: Question): string {
  switch (q.type) {
    case "choice": case "wrong": case "picture": return q.answer.map(letter).join(", ");
    case "fill": return q.blanks.map((b) => b.split("|")[0]).join("; ");
    case "match": return q.pairs.map(([a, b]) => `${a} → ${b}`).join("; ");
    default: return q.key;
  }
}

function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

/** Build the student paper. `share` maps a local file path to a URL path. */
export async function toPaper(e: Exam, share: (path: string) => Promise<string>, withAnswers = false): Promise<Paper> {
  const att = async (list: string[]) => Promise.all(list.filter(Boolean).map(async (p) => ({ name: p.split(/[\\/]/).pop()!, url: await share(p) })));
  const qs = e.random ? shuffle(e.questions) : e.questions;
  const out: PaperQ[] = [];
  for (const [i, q] of qs.entries()) {
    const g = q.group ? e.groups.find((x) => x.id === q.group) : undefined;
    out.push({
      id: q.id, n: i + 1, type: q.type, text: q.text, score: q.score,
      options: q.type === "picture" ? await Promise.all(q.options.map((o) => (o ? share(o) : Promise.resolve("")))) : q.options,
      multi: q.answer.length > 1,
      blanks: q.type === "fill" ? Math.max(1, q.blanks.length) : 0,
      left: q.type === "match" ? q.pairs.map((p) => p[0]) : [],
      right: q.type === "match" ? shuffle(q.pairs.map((p) => p[1])) : [],
      attach: await att(q.attach),
      group: g && { title: g.title, text: g.text, attach: await att(g.attach) },
      answerText: withAnswers ? answerText(q) : undefined,
    });
  }
  return { title: e.title, questions: out, attach: await att(e.attach) };
}

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

export interface Graded {
  score: number;
  max: number;
  /** per question: points got, or null when it needs manual marking */
  per: Record<string, number | null>;
}

export function grade(e: Exam, a: Answers): Graded {
  const per: Record<string, number | null> = {};
  let score = 0;
  for (const q of e.questions) {
    const v = a[q.id];
    let got: number | null = 0;
    switch (q.type) {
      case "choice": case "wrong": case "picture": {
        const pick = [...((v as number[]) ?? [])].sort().join(",");
        got = pick !== "" && pick === [...q.answer].sort().join(",") ? q.score : 0;
        break;
      }
      case "fill": {
        const arr = (v as string[]) ?? [];
        const ok = q.blanks.filter((b, i) => b.split("|").map(norm).includes(norm(arr[i]))).length;
        got = q.blanks.length ? Math.round((q.score * ok) / q.blanks.length * 10) / 10 : 0;
        break;
      }
      case "match": {
        const arr = (v as string[]) ?? [];
        const ok = q.pairs.filter((p, i) => norm(arr[i]) === norm(p[1])).length;
        got = q.pairs.length ? Math.round((q.score * ok) / q.pairs.length * 10) / 10 : 0;
        break;
      }
      default:
        got = null;
    }
    per[q.id] = got;
    score += got ?? 0;
  }
  return { score: Math.round(score * 10) / 10, max: maxScore(e), per };
}

/**
 * Import plain text (from .txt or .docx):
 *   1. Question text      A. option   B. option      Answer: B
 * A question with options becomes Choice; with only an answer, Fill in; otherwise Essay.
 */
export function parseText(text: string): Question[] {
  const out: Question[] = [];
  let cur: Question | null = null;
  const flush = () => {
    if (!cur) return;
    cur.options = cur.options.filter((o) => o !== "");
    const n = cur.options.length;
    cur.answer = cur.answer.filter((i) => i < n); // a letter past the last option is ignored
    if (cur.options.length < 2) {
      cur.options = ["", "", "", ""];
      if (cur.blanks.some(Boolean)) cur.type = "fill";
      else cur.type = "essay";
    }
    out.push(cur);
    cur = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^(\d+)\s*[.)、．]\s*(.*)$/))) {
      flush();
      cur = { ...newQuestion("choice"), text: m[2], options: [], blanks: [] };
    } else if (cur && (m = line.match(/^([A-Ha-h])\s*[.)、．]\s*(.*)$/))) {
      cur.options.push(m[2]);
    } else if (cur && (m = line.match(/^(?:answer|key|答案)\s*[:：]\s*(.*)$/i))) {
      const ans = m[1].trim();
      if (/^[A-Ha-h](\s*[,，]?\s*[A-Ha-h])*$/.test(ans) && cur.options.length >= 2) {
        cur.answer = [...ans.toUpperCase().replace(/[^A-H]/g, "")].map((c) => c.charCodeAt(0) - 65);
      } else {
        cur.blanks = ans.split(/[;；]/).map((s) => s.trim());
        cur.key = ans;
      }
    } else if (cur) {
      if (cur.options.length) cur.options[cur.options.length - 1] += "\n" + line;
      else cur.text += "\n" + line;
    }
  }
  flush();
  return out;
}
