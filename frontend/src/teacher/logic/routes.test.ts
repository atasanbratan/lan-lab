// Contract tests for docs/specs/stage2.md §6 routesFor. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { G, routesFor, type Route, type Voice } from "./routes.ts";

const { CLASS, TEACHER_ONLY, PRIVATE, FIRST_GROUP } = G;
const IDS = ["a", "b", "c", "d"];
// order and duplicates inside a route list are not part of the contract
const norm = (r: Route) => ({ listen: [...new Set(r.listen)].sort((x, y) => x - y), talk: [...new Set(r.talk)].sort((x, y) => x - y) });
const R = (listen: number[], talk: number[] = []): Route => norm({ listen, talk });
const EMPTY = R([]);

function check(v: Voice, ids: string[], teacher: Route | null, students: Record<string, Route>) {
  const out = routesFor(v, ids);
  assert.deepEqual(Object.keys(out.students).sort(), [...ids].sort(), "one entry per id, and only those");
  if (teacher) assert.deepEqual(norm(out.teacher), teacher, "teacher");
  for (const id of ids) assert.deepEqual(norm(out.students[id]), students[id], `student ${id}`);
}

test("G constants", () => {
  assert.deepEqual(G, { CLASS: 0, TEACHER_ONLY: 1, PRIVATE: 2, FIRST_GROUP: 10 });
});

test("none: everything empty", () => {
  check({ kind: "none" }, IDS, EMPTY, { a: EMPTY, b: EMPTY, c: EMPTY, d: EMPTY });
});

test("broadcast: teacher talks CLASS, students listen CLASS", () => {
  const s = R([CLASS]);
  check({ kind: "broadcast" }, IDS, R([], [CLASS]), { a: s, b: s, c: s, d: s });
});

test("demo: teacher listens CLASS, all listen CLASS, demo ids also talk CLASS", () => {
  const l = R([CLASS]), lt = R([CLASS], [CLASS]);
  check({ kind: "demo", ids: ["b", "d"] }, IDS, R([CLASS]), { a: l, b: lt, c: l, d: lt });
});

test("demo: demo id not in ids gets no route", () => {
  const l = R([CLASS]), lt = R([CLASS], [CLASS]);
  check({ kind: "demo", ids: ["b", "zz"] }, IDS, R([CLASS]), { a: l, b: lt, c: l, d: l });
});

test("intercom without listenIn: only teacher + that student on PRIVATE", () => {
  const p = R([PRIVATE], [PRIVATE]);
  check({ kind: "intercom", id: "c", listenIn: false }, IDS, p, { a: EMPTY, b: EMPTY, c: p, d: EMPTY });
});

test("intercom with listenIn: others listen PRIVATE", () => {
  const p = R([PRIVATE], [PRIVATE]), l = R([PRIVATE]);
  check({ kind: "intercom", id: "c", listenIn: true }, IDS, p, { a: l, b: l, c: p, d: l });
});

test("intercom: student missing from ids gets no entry", () => {
  check({ kind: "intercom", id: "zz", listenIn: false }, IDS, null, { a: EMPTY, b: EMPTY, c: EMPTY, d: EMPTY });
  const l = R([PRIVATE]);
  check({ kind: "intercom", id: "zz", listenIn: true }, IDS, null, { a: l, b: l, c: l, d: l });
});

const groups = [["a", "b"], ["c"], ["d", "zz"]];
const gr = (i: number) => R([FIRST_GROUP + i], [FIRST_GROUP + i]);

test("groups: members on FIRST_GROUP+i, teacher off when no join/listen", () => {
  check({ kind: "groups", groups, listen: null, join: null }, IDS, EMPTY, { a: gr(0), b: gr(0), c: gr(1), d: gr(2) });
});

test("groups: join j → teacher listens and talks FIRST_GROUP+j", () => {
  check({ kind: "groups", groups, listen: null, join: 1 }, IDS, R([FIRST_GROUP + 1], [FIRST_GROUP + 1]), { a: gr(0), b: gr(0), c: gr(1), d: gr(2) });
  check({ kind: "groups", groups, listen: null, join: 0 }, IDS, R([FIRST_GROUP], [FIRST_GROUP]), { a: gr(0), b: gr(0), c: gr(1), d: gr(2) });
});

test("groups: listen j → teacher listens FIRST_GROUP+j only", () => {
  check({ kind: "groups", groups, listen: 2, join: null }, IDS, R([FIRST_GROUP + 2]), { a: gr(0), b: gr(0), c: gr(1), d: gr(2) });
  check({ kind: "groups", groups, listen: 0, join: null }, IDS, R([FIRST_GROUP]), { a: gr(0), b: gr(0), c: gr(1), d: gr(2) });
});

test("groups: ungrouped ids get empty routes, members not in ids get no entry", () => {
  check({ kind: "groups", groups: [["a", "x"], ["y"]], listen: null, join: null }, IDS, EMPTY, { a: gr(0), b: EMPTY, c: EMPTY, d: EMPTY });
});

test("monitor: teacher listens PRIVATE, that student talks PRIVATE", () => {
  check({ kind: "monitor", id: "b" }, IDS, R([PRIVATE]), { a: EMPTY, b: R([], [PRIVATE]), c: EMPTY, d: EMPTY });
});

test("monitor: student missing from ids gets no entry", () => {
  check({ kind: "monitor", id: "zz" }, IDS, null, { a: EMPTY, b: EMPTY, c: EMPTY, d: EMPTY });
});

test("interpret with teacherSource", () => {
  const o = R([TEACHER_ONLY]);
  check({ kind: "interpret", translator: "a", teacherSource: true, comment: false }, IDS, R([TEACHER_ONLY], [CLASS]),
    { a: R([CLASS], [TEACHER_ONLY]), b: o, c: o, d: o });
});

test("interpret with comment: teacher talks CLASS, everyone listens CLASS", () => {
  const c = R([CLASS]);
  check({ kind: "interpret", translator: "a", teacherSource: true, comment: true }, IDS, R([], [CLASS]), { a: c, b: c, c, d: c });
});

test("interpret without teacherSource: teacher only listens TEACHER_ONLY", () => {
  const o = R([TEACHER_ONLY]);
  check({ kind: "interpret", translator: "d", teacherSource: false, comment: false }, IDS, R([TEACHER_ONLY]),
    { a: o, b: o, c: o, d: R([CLASS], [TEACHER_ONLY]) });
});

test("interpret: translator missing from ids gets no entry", () => {
  const o = R([TEACHER_ONLY]);
  check({ kind: "interpret", translator: "zz", teacherSource: true, comment: false }, IDS, R([TEACHER_ONLY], [CLASS]), { a: o, b: o, c: o, d: o });
});

test("roleplay: actors talk+listen CLASS, others listen CLASS, teacher listens CLASS", () => {
  const l = R([CLASS]), lt = R([CLASS], [CLASS]);
  check({ kind: "roleplay", actors: ["a", "c", "zz"] }, IDS, R([CLASS]), { a: lt, b: l, c: lt, d: l });
});

test("empty ids: no student entries for any mode", () => {
  const modes: Voice[] = [
    { kind: "none" }, { kind: "broadcast" }, { kind: "demo", ids: ["a"] },
    { kind: "intercom", id: "a", listenIn: true }, { kind: "groups", groups: [["a"]], listen: 0, join: null },
    { kind: "monitor", id: "a" }, { kind: "interpret", translator: "a", teacherSource: true, comment: true },
    { kind: "roleplay", actors: ["a"] },
  ];
  for (const v of modes) assert.deepEqual(routesFor(v, []).students, {}, v.kind);
});
