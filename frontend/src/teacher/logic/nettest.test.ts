// Contract tests for docs/specs/stage2.md §6 (and §2) verdict. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { verdict } from "./nettest.ts";

test("verdict: ≥ 98 % ok", () => {
  assert.equal(verdict(200, 200), "ok");
  assert.equal(verdict(98, 100), "ok");
  assert.equal(verdict(196, 200), "ok");
  assert.equal(verdict(980, 1000), "ok");
});

test("verdict: ≥ 90 % and < 98 % weak", () => {
  assert.equal(verdict(979, 1000), "weak"); // 97.9 %
  assert.equal(verdict(195, 200), "weak"); // 97.5 %
  assert.equal(verdict(90, 100), "weak");
  assert.equal(verdict(180, 200), "weak");
  assert.equal(verdict(900, 1000), "weak");
});

test("verdict: < 90 % fail", () => {
  assert.equal(verdict(899, 1000), "fail"); // 89.9 %
  assert.equal(verdict(179, 200), "fail");
  assert.equal(verdict(0, 200), "fail");
});

test("verdict: sent 0 → fail", () => {
  assert.equal(verdict(0, 0), "fail");
  assert.equal(verdict(5, 0), "fail");
});
