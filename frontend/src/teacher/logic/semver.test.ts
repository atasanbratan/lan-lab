// Contract tests for semver.ts newer(a, b): "is a newer than b". Run: npm test
// Real use: dialogs/index.tsx pushes an update to a student when newer(pkg.version, student.info.ver),
// and App.tsx / config.tsx announce an update when newer(remote.version, current).
// So a false positive = pushing/announcing a wrong update; when in doubt the safe answer is false.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newer } from "./semver.ts";

const yes = (a: string, b: string) => assert.equal(newer(a, b), true, `${a} should be newer than ${b}`);
const no = (a: string, b: string) => assert.equal(newer(a, b), false, `${a} should NOT be newer than ${b}`);
// deliberately untyped inputs (student info comes over the network)
const call = (a: unknown, b: unknown) => newer(a as string, b as string);

test("equal versions are not newer", () => {
  for (const v of ["0.0.0", "1.2.3", "10.20.30"]) no(v, v);
});

test("major / minor / patch ordering, both directions", () => {
  yes("2.0.0", "1.9.9"); no("1.9.9", "2.0.0");
  yes("1.3.0", "1.2.9"); no("1.2.9", "1.3.0");
  yes("1.2.4", "1.2.3"); no("1.2.3", "1.2.4");
  yes("1.0.0", "0.99.99");
  no("0.9.0", "1.0.0");
});

test("numeric, not lexical, comparison", () => {
  yes("1.10.0", "1.9.0"); no("1.9.0", "1.10.0");
  yes("1.0.10", "1.0.9"); no("1.0.9", "1.0.10");
  yes("10.0.0", "9.0.0"); no("9.0.0", "10.0.0");
  yes("1.2.100", "1.2.20");
});

test("missing parts are treated as zero", () => {
  no("1.2", "1.2.0"); no("1.2.0", "1.2");
  no("1", "1.0.0"); no("1.0.0", "1");
  yes("1.3", "1.2.9"); no("1.2.9", "1.3");
  yes("1.2.1", "1.2");
  yes("2", "1.99.99");
});

test("leading v / V and surrounding whitespace are ignored", () => {
  no("v1.2.3", "1.2.3"); no("1.2.3", "v1.2.3"); no("V1.2.3", "v1.2.3");
  yes("v1.2.4", "1.2.3"); yes("1.10.0", "v1.9.0"); no("v1.9.0", "V1.10.0");
  no(" 1.2.3 ", "1.2.3"); yes(" v2.0.0\n", "1.0.0");
});

test("pre-release / build suffix: never claims newer than the same release", () => {
  // Judgement call: a pre-release is never treated as newer than its own release, and a build suffix
  // doesn't make a version newer. Strict semver would also say 1.2.3 > 1.2.3-beta; the implementation
  // treats them as equal, which is the conservative choice (no push), so both directions are false.
  no("1.2.3-beta", "1.2.3");
  no("1.2.3+build.7", "1.2.3");
  no("1.2.3-rc.2", "1.2.3-rc.1"); // pre-release ordering not modelled -> no push
  no("1.2.3", "1.2.3-beta");
  // the numeric core still orders normally
  yes("1.2.4-beta", "1.2.3");
  no("1.2.3-beta", "1.2.4");
  yes("v2.0.0-rc.1+abc", "1.9.9");
});

const garbage = ["", "   ", "abc", "latest", "x.y.z", "...", "v", "NaN", "Infinity", "-", "-1", "?"];

test("garbage / empty / nullish never throw", () => {
  const all: unknown[] = [...garbage, undefined, null, 0, 1.5, {}, [], "1.2.3"];
  for (const a of all) for (const b of all) assert.doesNotThrow(() => call(a, b), `newer(${String(a)}, ${String(b)})`);
});

test("garbage / empty / nullish as the candidate is never newer", () => {
  const vs = ["0.0.0", "0.0.1", "1.0.0", "1.2.3"];
  for (const g of [...garbage, undefined, null]) for (const v of vs)
    assert.equal(call(g, v), false, `newer(${JSON.stringify(g)}, ${v})`);
  for (const g of [...garbage, undefined, null]) for (const h of [...garbage, undefined, null])
    assert.equal(call(g, h), false, `newer(${JSON.stringify(g)}, ${JSON.stringify(h)})`);
});

test("unknown/garbage installed version: do not claim an update is newer", () => {
  // Judgement call: if the student's (or our own) version is missing/unparseable we don't know what it
  // runs, so "newer" can't be established -> false (teacher can still update it by hand). Otherwise a
  // student whose ver field is empty/unknown gets auto-included in the "due" list and may be downgraded.
  for (const g of [...garbage, undefined, null])
    assert.equal(call("1.2.3", g), false, `newer("1.2.3", ${JSON.stringify(g)})`);
});
