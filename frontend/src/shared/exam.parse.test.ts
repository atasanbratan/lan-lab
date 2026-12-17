// Contract tests for docs/specs/stage2.md §7 parseText. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseText } from "./exam.ts";

test("parseText: answer letter beyond the last option is ignored", () => {
  const [q] = parseText("1. Pick\nA. x\nB. y\nAnswer: C");
  assert.equal(q.type, "choice");
  assert.deepEqual(q.options, ["x", "y"]);
  assert.deepEqual(q.answer, []);
  assert.ok(!q.blanks.includes("C"), "not stored as a fill answer either");
});

test("parseText: valid letters kept, out-of-range ones dropped", () => {
  const [q] = parseText("1. Pick\nA. x\nB. y\nC. z\nAnswer: A, D, C");
  assert.deepEqual([...q.answer].sort(), [0, 2]);
});

test("parseText: last option letter is still accepted", () => {
  const [q] = parseText("1. Pick\na) x\nb) y\nc) z\nd) w\nAnswer: d");
  assert.deepEqual(q.answer, [3]);
});

test("parseText: out-of-range answer in one question does not leak into the next", () => {
  const qs = parseText("1. One\nA. x\nB. y\nAnswer: H\n2. Two\nA. p\nB. q\nC. r\nAnswer: C");
  assert.deepEqual(qs[0].answer, []);
  assert.deepEqual(qs[1].answer, [2]);
});
