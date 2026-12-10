// Run: npm test  (node's built-in runner with type stripping)
import { test } from "node:test";
import assert from "node:assert/strict";
import { grade, newExam, newQuestion, parseText, type Exam } from "./exam.ts";

test("grade: choice exact set, fill partial, match partial, essay manual", () => {
  const e: Exam = { ...newExam(), questions: [
    { ...newQuestion("choice"), id: "c", options: ["a", "b", "c"], answer: [0, 2], score: 10 },
    { ...newQuestion("fill"), id: "f", blanks: ["colour|color", "big"], score: 10 },
    { ...newQuestion("match"), id: "m", pairs: [["1", "one"], ["2", "two"]], score: 4 },
    { ...newQuestion("essay"), id: "e", score: 20 },
  ] };
  const g = grade(e, { c: [2, 0], f: [" Color ", "small"], m: ["one", "three"], e: "text" });
  assert.equal(g.per.c, 10);
  assert.equal(g.per.f, 5);
  assert.equal(g.per.m, 2);
  assert.equal(g.per.e, null);
  assert.equal(g.score, 17);
  assert.equal(g.max, 44);
  assert.equal(grade(e, { c: [0] }).per.c, 0);
});

test("parseText: choice with answer, fill, essay", () => {
  const qs = parseText("1. Pick one\nA. x\nB. y\nAnswer: B\n\n2. Capital of France?\nAnswer: Paris\n3. Describe your day.");
  assert.deepEqual(qs.map((q) => q.type), ["choice", "fill", "essay"]);
  assert.deepEqual(qs[0].answer, [1]);
  assert.deepEqual(qs[1].blanks, ["Paris"]);
});
