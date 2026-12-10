// Contract tests for docs/specs/stage2.md §6 makeGroups. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeGroups, type How } from "./groups.ts";

// member order inside a group is not part of the contract; group order is
const canon = (gs: string[][]) => gs.map((g) => [...g].sort());

function invariants(gs: string[][], ids: string[]) {
  assert.ok(gs.every((g) => g.length > 0), "no empty groups");
  const flat = gs.flat();
  assert.deepEqual([...flat].sort(), [...ids].sort(), "every id exactly once, nothing else");
}

/** deterministic PRNG (mulberry32) */
function seeded(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const at = (x: number, y: number) => ({ x, y });

// ---- row / column ----

test("row: < 60 px from the group's first member shares a group, 60 px starts a new one", () => {
  const layout = { a: at(0, 100), b: at(300, 159), c: at(50, 160), d: at(10, 219.9) };
  const gs = makeGroups("row", 4, ["a", "b", "c", "d"], layout, []);
  invariants(gs, ["a", "b", "c", "d"]);
  assert.deepEqual(canon(gs), [["a", "b"], ["c", "d"]]);
});

test("row: distance is measured from the group's first member, not chained", () => {
  const layout = { a: at(0, 0), b: at(0, 50), c: at(0, 100) };
  assert.deepEqual(canon(makeGroups("row", 4, ["c", "b", "a"], layout, [])), [["a", "b"], ["c"]]);
});

test("row: groups ordered by position regardless of ids order", () => {
  const layout = { a: at(0, 500), b: at(0, 20), c: at(0, 250), d: at(80, 260) };
  const gs = makeGroups("row", 4, ["a", "b", "c", "d"], layout, []);
  invariants(gs, ["a", "b", "c", "d"]);
  assert.deepEqual(canon(gs), [["b"], ["c", "d"], ["a"]]);
});

test("row: x is ignored, size does not cap a row", () => {
  const layout = { a: at(0, 10), b: at(900, 12), c: at(400, 30), d: at(1200, 5), e: at(50, 40) };
  assert.deepEqual(canon(makeGroups("row", 2, ["a", "b", "c", "d", "e"], layout, [])), [["a", "b", "c", "d", "e"]]);
});

test("row: ids without a layout entry count as position 0", () => {
  const layout = { b: at(0, 59), c: at(0, 60), d: at(0, 400) };
  const gs = makeGroups("row", 4, ["a", "b", "c", "d"], layout, []);
  invariants(gs, ["a", "b", "c", "d"]);
  assert.deepEqual(canon(gs), [["a", "b"], ["c"], ["d"]]);
  // nobody has a layout entry → all at 0 → one group
  assert.deepEqual(canon(makeGroups("row", 2, ["a", "b", "c"], {}, [])), [["a", "b", "c"]]);
});

test("row: layout entries for ids not in ids never appear", () => {
  const layout = { a: at(0, 0), ghost: at(0, 10), ghost2: at(0, 300) };
  assert.deepEqual(makeGroups("row", 4, ["a"], layout, []), [["a"]]);
});

test("column: same rules on x, y ignored", () => {
  const layout = { a: at(100, 0), b: at(159, 900), c: at(160, 0), d: at(219.9, 40), e: at(700, 0) };
  const gs = makeGroups("column", 4, ["e", "d", "c", "b", "a"], layout, []);
  invariants(gs, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(canon(gs), [["a", "b"], ["c", "d"], ["e"]]);
});

test("column: missing layout entry counts as x 0", () => {
  const layout = { b: at(59, 0), c: at(60, 0) };
  assert.deepEqual(canon(makeGroups("column", 4, ["c", "b", "a"], layout, [])), [["a", "b"], ["c"]]);
});

// ---- fixed ----

test("fixed: saved groups filtered to ids, leftovers form one extra group at the end", () => {
  const fixed = [{ members: ["a", "b", "offline1"] }, { members: ["c"] }];
  const gs = makeGroups("fixed", 2, ["a", "b", "c", "d", "e"], {}, fixed);
  invariants(gs, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(canon(gs), [["a", "b"], ["c"], ["d", "e"]]);
});

test("fixed: a group whose members are all offline is dropped (no empty groups)", () => {
  const fixed = [{ members: ["x", "y"] }, { members: ["a"] }, { members: [] }];
  const gs = makeGroups("fixed", 2, ["a", "b"], {}, fixed);
  invariants(gs, ["a", "b"]);
  assert.deepEqual(canon(gs), [["a"], ["b"]]);
});

test("fixed: no leftovers → no extra group", () => {
  const gs = makeGroups("fixed", 2, ["a", "b", "c"], {}, [{ members: ["c", "a"] }, { members: ["b"] }]);
  assert.deepEqual(canon(gs), [["a", "c"], ["b"]]);
});

test("fixed: no saved groups → everyone in one group", () => {
  assert.deepEqual(canon(makeGroups("fixed", 2, ["a", "b", "c"], {}, [])), [["a", "b", "c"]]);
});

test("fixed: id saved in two groups still appears exactly once", () => {
  const gs = makeGroups("fixed", 2, ["a", "b", "c"], {}, [{ members: ["a", "b"] }, { members: ["b", "c"] }]);
  invariants(gs, ["a", "b", "c"]);
});

// ---- random ----

const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
const sizes = (gs: string[][]) => gs.map((g) => g.length);

test("random: groups of size, final singleton merged into previous", () => {
  const cases: [number, number, number[]][] = [
    [6, 2, [2, 2, 2]], [5, 2, [2, 3]], [7, 3, [3, 4]], [5, 3, [3, 2]], [8, 3, [3, 3, 2]], [9, 4, [4, 5]], [3, 2, [3]], [4, 4, [4]],
  ];
  for (const [n, size, want] of cases) {
    const gs = makeGroups("random", size, ids(n), {}, [], seeded(n * 31 + size));
    invariants(gs, ids(n));
    assert.deepEqual(sizes(gs), want, `${n} ids, size ${size}`);
  }
});

test("random: size bigger than ids → one group of all", () => {
  const gs = makeGroups("random", 10, ids(4), {}, [], seeded(1));
  invariants(gs, ids(4));
  assert.deepEqual(sizes(gs), [4]);
});

test("random: single id → one group of 1 (nothing to merge into)", () => {
  assert.deepEqual(makeGroups("random", 3, ["a"], {}, [], seeded(2)), [["a"]]);
});

test("random: deterministic for the same injected rand, and uses it instead of Math.random", () => {
  const real = Math.random;
  Math.random = () => { throw new Error("Math.random used although rand was injected"); };
  try {
    const one = makeGroups("random", 3, ids(10), {}, [], seeded(42));
    const two = makeGroups("random", 3, ids(10), {}, [], seeded(42));
    assert.deepEqual(one, two);
    invariants(one, ids(10));
  } finally {
    Math.random = real;
  }
});

test("random: extreme rand values still give a valid partition", () => {
  for (const r of [() => 0, () => 0.999999]) {
    const gs = makeGroups("random", 2, ids(7), {}, [], r);
    invariants(gs, ids(7));
    assert.deepEqual(sizes(gs), [2, 2, 3]);
  }
});

test("random: works without rand", () => {
  invariants(makeGroups("random", 2, ids(9), {}, []), ids(9));
});

// ---- all modes ----

test("empty ids → no groups for every how", () => {
  for (const how of ["row", "column", "fixed", "random"] as How[])
    assert.deepEqual(makeGroups(how, 2, [], { a: at(0, 0) }, [{ members: ["a"] }], seeded(3)), [], how);
});

test("single id → [[id]] for every how", () => {
  for (const how of ["row", "column", "fixed", "random"] as How[])
    assert.deepEqual(makeGroups(how, 2, ["a"], { a: at(5, 5) }, [{ members: ["a", "b"] }], seeded(4)), [["a"]], how);
});

test("invariants hold on a mixed classroom for every how", () => {
  const all = ids(13);
  const layout = Object.fromEntries(all.slice(0, 10).map((id, i) => [id, at((i % 4) * 130 + i, Math.floor(i / 4) * 90 + i * 3)]));
  const fixed = [{ members: ["s0", "s5", "gone"] }, { members: ["s2"] }, { members: ["gone2"] }];
  for (const how of ["row", "column", "fixed", "random"] as How[]) invariants(makeGroups(how, 3, all, layout, fixed, seeded(9)), all);
});
