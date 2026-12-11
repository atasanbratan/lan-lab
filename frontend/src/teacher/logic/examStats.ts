// Exam score and per-question analysis. Pure.
import type { Exam, Question } from "../../shared/exam.ts";

export type Sub = { slot: number; answers: Record<string, unknown>; graded: { score: number; max: number; per: Record<string, number | null> } };

const BANDS = [["< 60", 0, 60], ["60-69", 60, 70], ["70-79", 70, 80], ["80-89", 80, 90], ["90-100", 90, Infinity]] as const;

/** Submissions per score band, by score/max in percent (max 0 counts as 0 %). */
export function scoreBands(subs: Sub[]): { label: string; n: number }[] {
  const pct = subs.map((x) => (x.graded.max ? (x.graded.score / x.graded.max) * 100 : 0));
  return BANDS.map(([label, lo, hi]) => ({ label, n: pct.filter((p) => p >= lo && p < hi).length }));
}

/** Per question: how many chose each option, how many got full marks, out of `subs.length`. */
export function questionStats(exam: Exam, subs: Sub[]): { n: number; q: Question; options: number[]; right: number; total: number }[] {
  return exam.questions.map((q, i) => {
    const chose = (x: Sub, k: number) => {
      const a = x.answers[q.id];
      return Array.isArray(a) && a.includes(k);
    };
    const options = q.options.map((_, k) => subs.filter((x) => chose(x, k)).length);
    const right = q.score > 0 ? subs.filter((x) => (x.graded.per[q.id] ?? -1) >= q.score).length : 0;
    return { n: i + 1, q, options, right, total: subs.length };
  });
}
