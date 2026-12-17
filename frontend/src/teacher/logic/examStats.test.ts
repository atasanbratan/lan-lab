// Contract tests for docs/specs/stage2.md §6 scoreBands / questionStats. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { questionStats, scoreBands, type Sub } from "./examStats.ts";
import { newExam, newQuestion, type Exam } from "../../shared/exam.ts";

const LABELS = ["< 60", "60-69", "70-79", "80-89", "90-100"];
const sub = (score: number, max: number, answers: Record<string, unknown> = {}, per: Record<string, number | null> = {}): Sub =>
  ({ slot: 0, answers, graded: { score, max, per } });
const bands = (subs: Sub[]) => Object.fromEntries(scoreBands(subs).map((b) => [b.label, b.n]));
const counts = (n: number[]) => Object.fromEntries(LABELS.map((l, i) => [l, n[i]]));

test("scoreBands: all five labels in order, zero counts when empty", () => {
  assert.deepEqual(scoreBands([]), LABELS.map((label) => ({ label, n: 0 })));
});

test("scoreBands: boundaries by score/max %", () => {
  const one = (score: number, max = 100) => bands([sub(score, max)]);
  assert.deepEqual(one(0), counts([1, 0, 0, 0, 0]));
  assert.deepEqual(one(59.99), counts([1, 0, 0, 0, 0]));
  assert.deepEqual(one(60), counts([0, 1, 0, 0, 0]));
  assert.deepEqual(one(69.99), counts([0, 1, 0, 0, 0]));
  assert.deepEqual(one(70), counts([0, 0, 1, 0, 0]));
  assert.deepEqual(one(79.99), counts([0, 0, 1, 0, 0]));
  assert.deepEqual(one(80), counts([0, 0, 0, 1, 0]));
  assert.deepEqual(one(89.99), counts([0, 0, 0, 1, 0]));
  assert.deepEqual(one(90), counts([0, 0, 0, 0, 1]));
  assert.deepEqual(one(100), counts([0, 0, 0, 0, 1]));
});

test("scoreBands: uses the percentage, not the raw score", () => {
  assert.deepEqual(bands([sub(18, 20)]), counts([0, 0, 0, 0, 1])); // 90 %
  assert.deepEqual(bands([sub(17.9, 20)]), counts([0, 0, 0, 1, 0])); // 89.5 %
  assert.deepEqual(bands([sub(5999, 10000)]), counts([1, 0, 0, 0, 0])); // 59.99 %
  assert.deepEqual(bands([sub(30, 50)]), counts([0, 1, 0, 0, 0])); // 60 %
});

test("scoreBands: max 0 counts as 0 %", () => {
  assert.deepEqual(bands([sub(0, 0)]), counts([1, 0, 0, 0, 0]));
  assert.deepEqual(bands([sub(5, 0)]), counts([1, 0, 0, 0, 0]));
});

test("scoreBands: counts add up over many subs", () => {
  const subs = [10, 55, 60, 65, 72, 85, 89.99, 90, 95, 100].map((s) => sub(s, 100));
  assert.deepEqual(bands(subs), counts([2, 2, 1, 2, 3]));
});

const exam: Exam = { ...newExam(), questions: [
  { ...newQuestion("choice"), id: "c", options: ["a", "b", "c", "d"], answer: [1], score: 10 },
  { ...newQuestion("choice"), id: "m", options: ["a", "b", "c"], answer: [0, 2], score: 6 },
  { ...newQuestion("fill"), id: "f", blanks: ["x", "y"], score: 10 },
  { ...newQuestion("choice"), id: "z", options: ["a", "b"], answer: [0], score: 0 },
  { ...newQuestion("essay"), id: "e", score: 20 },
] };

const subs: Sub[] = [
  sub(36, 46, { c: [1], m: [0, 2], f: ["x", "y"], z: [0], e: "..." }, { c: 10, m: 6, f: 10, z: 0, e: null }),
  sub(5, 46, { c: [2], m: [0], f: ["x", "no"], z: [1] }, { c: 0, m: 0, f: 5, z: 0, e: null }),
  sub(26, 46, { c: [1], m: [2, 0], f: ["x", "y"] }, { c: 10, m: 6, f: 10, z: 0, e: 20 }),
  sub(0, 46, {}, { c: 0, m: 0, f: 0, z: 0, e: 0 }),
];

test("questionStats: one entry per question in order, numbered from 1, total = subs.length", () => {
  const qs = questionStats(exam, subs);
  assert.deepEqual(qs.map((s) => s.q.id), ["c", "m", "f", "z", "e"]);
  assert.deepEqual(qs.map((s) => s.n), [1, 2, 3, 4, 5]);
  assert.ok(qs.every((s) => s.total === 4));
});

test("questionStats: options[k] = subs whose answer contains option k", () => {
  const qs = questionStats(exam, subs);
  assert.deepEqual(qs[0].options, [0, 2, 1, 0]);
  assert.deepEqual(qs[1].options, [3, 0, 2]);
  assert.deepEqual(qs[3].options, [1, 1]);
});

test("questionStats: right = full marks; partial credit is not right; score 0 never right", () => {
  const qs = questionStats(exam, subs);
  assert.equal(qs[0].right, 2);
  assert.equal(qs[1].right, 2);
  assert.equal(qs[2].right, 2, "fill 5/10 is partial, not right");
  assert.equal(qs[3].right, 0, "score-0 question is never right even with per 0 and the correct answer");
  assert.equal(qs[4].right, 1, "essay: only the manually marked full score counts, null does not");
});

test("questionStats: no subs → zero counts", () => {
  const qs = questionStats(exam, []);
  assert.equal(qs.length, 5);
  for (const s of qs) {
    assert.equal(s.right, 0);
    assert.equal(s.total, 0);
  }
  assert.deepEqual(qs[0].options, [0, 0, 0, 0]);
});
