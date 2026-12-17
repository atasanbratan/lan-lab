// Behaviour tests for the exam model (written against the documented intent, not the implementation).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  answerText, equalScores, grade, maxScore, newExam, newQuestion, parseText, toPaper,
  type Exam, type Question, type QType,
} from "./exam.ts";

const q = (type: QType, p: Partial<Question>): Question => ({ ...newQuestion(type), ...p });
const exam = (questions: Question[], p: Partial<Exam> = {}): Exam => ({ ...newExam(), questions, ...p });

describe("grade: option questions (choice / wrong / picture)", () => {
  for (const type of ["choice", "wrong", "picture"] as const) {
    test(`${type}: exact set scores full, order does not matter`, () => {
      const e = exam([q(type, { id: "a", options: ["w", "x", "y", "z"], answer: [1, 3], score: 6 })]);
      assert.equal(grade(e, { a: [3, 1] }).per.a, 6);
      assert.equal(grade(e, { a: [1, 3] }).score, 6);
    });
    test(`${type}: subset, superset, wrong, empty and missing answers score 0`, () => {
      const e = exam([q(type, { id: "a", options: ["w", "x", "y", "z"], answer: [1, 3], score: 6 })]);
      for (const a of [[1], [1, 2, 3], [0], [], undefined]) assert.equal(grade(e, { a }).per.a, 0, JSON.stringify(a));
      assert.equal(grade(e, {}).per.a, 0);
    });
  }
  test("multi-digit option indexes compare as a set", () => {
    const opts = Array.from({ length: 12 }, (_, i) => String(i));
    const e = exam([q("choice", { id: "a", options: opts, answer: [2, 10], score: 1 })]);
    assert.equal(grade(e, { a: [10, 2] }).per.a, 1);
    assert.equal(grade(e, { a: [2] }).per.a, 0);
  });
  test("a question without an answer key never gives points for an empty pick", () => {
    const e = exam([q("choice", { id: "a", options: ["x", "y"], answer: [], score: 5 })]);
    assert.equal(grade(e, { a: [] }).per.a, 0);
  });
});

describe("grade: fill", () => {
  const e = exam([q("fill", { id: "f", blanks: ["colour|color", "big", "New York"], score: 9 })]);
  test("case, surrounding and inner whitespace are ignored; any alternative counts", () => {
    assert.equal(grade(e, { f: ["  COLOR ", "Big", "new   york"] }).per.f, 9);
    assert.equal(grade(e, { f: ["colour", "big", "New York"] }).per.f, 9);
  });
  test("partial credit is proportional and rounded to one decimal", () => {
    assert.equal(grade(e, { f: ["color", "small", ""] }).per.f, 3);
    const e2 = exam([q("fill", { id: "f", blanks: ["a", "b", "c"], score: 10 })]);
    assert.equal(grade(e2, { f: ["a", "x", "x"] }).per.f, 3.3);
    assert.equal(grade(e2, { f: ["a", "b", "x"] }).per.f, 6.7);
  });
  test("missing answers and short arrays score only filled blanks", () => {
    assert.equal(grade(e, {}).per.f, 0);
    assert.equal(grade(e, { f: ["color"] }).per.f, 3);
  });
  test("alternatives with spaces around | still match", () => {
    const e2 = exam([q("fill", { id: "f", blanks: ["colour | color"], score: 2 })]);
    assert.equal(grade(e2, { f: ["color"] }).per.f, 2);
  });
});

describe("grade: match", () => {
  const e = exam([q("match", { id: "m", pairs: [["1", "one"], ["2", "two"], ["3", "three"], ["4", "four"]], score: 8 })]);
  test("all right, partial and none", () => {
    assert.equal(grade(e, { m: ["one", "two", "three", "four"] }).per.m, 8);
    assert.equal(grade(e, { m: ["One ", "four", "three", "two"] }).per.m, 4);
    assert.equal(grade(e, { m: [] }).per.m, 0);
    assert.equal(grade(e, {}).per.m, 0);
  });
});

describe("grade: manual types and totals", () => {
  test("essay, subjective and oral need manual marking (null) and add nothing to score", () => {
    const e = exam([
      q("essay", { id: "e", score: 10, key: "k" }),
      q("subjective", { id: "s", score: 10 }),
      q("oral", { id: "o", score: 10 }),
      q("choice", { id: "c", options: ["x", "y"], answer: [0], score: 5 }),
    ]);
    const g = grade(e, { e: "long text", s: "x", o: "rec.wav", c: [0] });
    assert.equal(g.per.e, null);
    assert.equal(g.per.s, null);
    assert.equal(g.per.o, null);
    assert.equal(g.score, 5);
    assert.equal(g.max, 35);
  });
  test("total is rounded to one decimal and unknown answer ids are ignored", () => {
    const e = exam([
      q("fill", { id: "a", blanks: ["x", "y", "z"], score: 1 }),
      q("fill", { id: "b", blanks: ["x", "y", "z"], score: 1 }),
      q("fill", { id: "c", blanks: ["x", "y", "z"], score: 1 }),
    ]);
    const g = grade(e, { a: ["x"], b: ["x"], c: ["x"], zzz: [1] });
    assert.equal(g.score, 0.9);
    assert.deepEqual(Object.keys(g.per).sort(), ["a", "b", "c"]);
  });
});

describe("maxScore / equalScores", () => {
  test("maxScore sums scores, treating missing ones as 0", () => {
    const e = exam([q("choice", { score: 3 }), q("fill", { score: 0 }), q("essay", { score: undefined as unknown as number }), q("oral", { score: 7 })]);
    assert.equal(maxScore(e), 10);
    assert.equal(maxScore(exam([])), 0);
  });
  for (const [n, total] of [[1, 100], [3, 100], [7, 100], [6, 100], [3, 10], [12, 10]] as const) {
    test(`equalScores ${n} questions / ${total}: sums to total, differ by at most 1, extra point to the first`, () => {
      const e = exam(Array.from({ length: n }, () => newQuestion()));
      const s = equalScores(e, total).questions.map((x) => x.score);
      assert.equal(s.reduce((a, b) => a + b, 0), total);
      assert.ok(Math.max(...s) - Math.min(...s) <= 1);
      assert.deepEqual([...s].sort((a, b) => b - a), s, "larger shares come first");
      assert.ok(s.every(Number.isInteger));
    });
  }
  test("equalScores defaults to 100 and leaves the input exam untouched", () => {
    const e = exam([newQuestion(), newQuestion()]);
    const out = equalScores(e);
    assert.deepEqual(out.questions.map((x) => x.score), [50, 50]);
    assert.deepEqual(e.questions.map((x) => x.score), [0, 0]);
  });
  test("equalScores on an empty exam does not throw", () => {
    assert.deepEqual(equalScores(exam([])).questions, []);
  });
});

describe("answerText", () => {
  test("per type", () => {
    assert.equal(answerText(q("choice", { answer: [0, 2] })), "A, C");
    assert.equal(answerText(q("wrong", { answer: [1] })), "B");
    assert.equal(answerText(q("picture", { answer: [3] })), "D");
    assert.equal(answerText(q("fill", { blanks: ["colour|color", "big"] })), "colour; big");
    assert.equal(answerText(q("match", { pairs: [["1", "one"], ["2", "two"]] })), "1 → one; 2 → two");
    for (const t of ["essay", "subjective", "oral"] as const) assert.equal(answerText(q(t, { key: "ref" })), "ref");
  });
});

describe("parseText", () => {
  test("choice: options, single and multiple answers, number/letter punctuation variants", () => {
    const qs = parseText([
      "1. First", "A. a1", "B. b1", "C. c1", "Answer: C",
      "2) Second", "a) x", "b) y", "c) z", "answer: a, c",
      "3、Third", "A、p", "B、q", "答案：B",
      "4．Fourth", "A．m", "B．n", "Key: AB",
    ].join("\n"));
    assert.equal(qs.length, 4);
    assert.ok(qs.every((x) => x.type === "choice"));
    assert.deepEqual(qs[0].options, ["a1", "b1", "c1"]);
    assert.equal(qs[0].text, "First");
    assert.deepEqual(qs[0].answer, [2]);
    assert.deepEqual(qs[1].answer, [0, 2]);
    assert.deepEqual(qs[2].answer, [1]);
    assert.deepEqual(qs[3].answer, [0, 1]);
  });
  test("choice without an answer line stays choice with no key", () => {
    const [x] = parseText("1. Q\nA. a\nB. b");
    assert.equal(x.type, "choice");
    assert.deepEqual(x.answer, []);
  });
  test("fill: answers split on ; become blanks and the key", () => {
    const [x] = parseText("1. The ___ of ___\nAnswer: capital; France");
    assert.equal(x.type, "fill");
    assert.deepEqual(x.blanks, ["capital", "France"]);
  });
  test("essay: no options and no answer", () => {
    const [x] = parseText("1. Describe your day.");
    assert.equal(x.type, "essay");
  });
  test("Windows line endings and blank lines", () => {
    const qs = parseText("\r\n1. One\r\nA. a\r\n\r\nB. b\r\nAnswer: B\r\n\r\n\r\n2. Two\r\n");
    assert.equal(qs.length, 2);
    assert.deepEqual(qs[0].options, ["a", "b"]);
    assert.deepEqual(qs[0].answer, [1]);
    assert.ok(qs.every((x) => !/\r/.test(x.text + x.options.join(""))));
  });
  test("continuation lines join the question text or the last option", () => {
    const [x] = parseText("1. Line one\nline two\nA. opt\nmore opt\nB. b");
    assert.equal(x.text, "Line one\nline two");
    assert.deepEqual(x.options, ["opt\nmore opt", "b"]);
  });
  test("text before the first question is ignored; ids are unique; scores start at 0", () => {
    const qs = parseText("Unit 3 test\nName: ____\n1. a\n2. b\n3. c");
    assert.equal(qs.length, 3);
    assert.equal(new Set(qs.map((x) => x.id)).size, 3);
    assert.ok(qs.every((x) => x.score === 0));
  });
  test("empty input gives no questions", () => {
    assert.deepEqual(parseText(""), []);
    assert.deepEqual(parseText("\n\r\n  \n"), []);
  });
});

describe("toPaper", () => {
  const share = async (p: string) => "/f/" + encodeURIComponent(p);
  const secret = "SECRET";
  const base = () => exam([
    q("choice", { id: "c", text: "pick", options: ["x", "y", "z"], answer: [1], score: 2, attach: ["C:\\media\\a.mp3", ""] }),
    q("fill", { id: "f", blanks: [`${secret}1|alt`, `${secret}2`], score: 2 }),
    q("match", { id: "m", pairs: [["l1", "r1"], ["l2", "r2"], ["l3", "r3"]], score: 3 }),
    q("essay", { id: "e", key: `${secret}3`, score: 5, group: "g1" }),
    q("picture", { id: "p", options: ["/img/one.png", ""], answer: [0, 1], score: 1 }),
  ], { title: "T", groups: [{ id: "g1", title: "Reading", text: "passage", attach: ["/docs/text.pdf"] }], attach: ["/x/y/listen.wav"] });

  test("no answers leak unless withAnswers", async () => {
    const p = await toPaper(base(), share);
    const json = JSON.stringify(p);
    assert.ok(!json.includes(secret), json);
    assert.ok(!json.includes("alt"));
    for (const x of p.questions) {
      assert.equal(x.answerText, undefined);
      for (const k of ["answer", "pairs", "key"]) assert.ok(!(k in x), `field ${k} leaked`);
      assert.equal(typeof x.blanks, "number");
    }
  });
  test("withAnswers adds answerText", async () => {
    const p = await toPaper(base(), share, true);
    const byId = Object.fromEntries(p.questions.map((x) => [x.id, x]));
    assert.equal(byId.c.answerText, "B");
    assert.equal(byId.e.answerText, `${secret}3`);
  });
  test("numbering, blanks count, match sides, multi flag", async () => {
    const p = await toPaper(base(), share);
    assert.equal(p.title, "T");
    assert.deepEqual(p.questions.map((x) => x.n), [1, 2, 3, 4, 5]);
    assert.deepEqual(p.questions.map((x) => x.id), ["c", "f", "m", "e", "p"]);
    const [c, f, m, , pic] = p.questions;
    assert.equal(f.blanks, 2);
    assert.equal(c.blanks, 0);
    assert.deepEqual(m.left, ["l1", "l2", "l3"]);
    assert.deepEqual([...m.right].sort(), ["r1", "r2", "r3"]);
    assert.deepEqual(c.left, []);
    assert.equal(c.multi, false);
    assert.equal(pic.multi, true);
  });
  test("fill with no blanks still shows one input", async () => {
    const p = await toPaper(exam([q("fill", { id: "f", blanks: [] })]), share);
    assert.equal(p.questions[0].blanks, 1);
  });
  test("attachments and picture options go through share(); names are base names; empty paths dropped", async () => {
    const seen: string[] = [];
    const p = await toPaper(base(), async (path) => (seen.push(path), "/u/" + path.length));
    const [c, , , e, pic] = p.questions;
    assert.deepEqual(c.attach, [{ name: "a.mp3", url: "/u/" + "C:\\media\\a.mp3".length }]);
    assert.deepEqual(p.attach.map((a) => a.name), ["listen.wav"]);
    assert.equal(e.group?.title, "Reading");
    assert.equal(e.group?.text, "passage");
    assert.deepEqual(e.group?.attach.map((a) => a.name), ["text.pdf"]);
    assert.equal(pic.options[0], "/u/" + "/img/one.png".length);
    assert.equal(pic.options[1], "");
    assert.ok(!seen.includes(""));
    for (const path of ["C:\\media\\a.mp3", "/x/y/listen.wav", "/docs/text.pdf", "/img/one.png"]) assert.ok(seen.includes(path), path);
    // local paths must never reach the student, only the shared URL
    assert.ok(!JSON.stringify(p).includes("C:\\\\media"));
  });
  test("random order keeps every question exactly once and renumbers 1..N", async () => {
    const e = exam(Array.from({ length: 30 }, (_, i) => q("essay", { id: "q" + i })), { random: true });
    let differs = false;
    for (let r = 0; r < 5; r++) {
      const p = await toPaper(e, share);
      assert.deepEqual(p.questions.map((x) => x.id).sort(), e.questions.map((x) => x.id).sort());
      assert.deepEqual(p.questions.map((x) => x.n), Array.from({ length: 30 }, (_, i) => i + 1));
      if (p.questions.some((x, i) => x.id !== "q" + i)) differs = true;
    }
    assert.ok(differs, "random papers should not always keep the original order");
    assert.deepEqual(e.questions.map((x) => x.id), Array.from({ length: 30 }, (_, i) => "q" + i), "input not mutated");
  });
});
