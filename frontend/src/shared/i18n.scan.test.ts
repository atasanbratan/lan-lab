// Static scan for hard-coded user-visible English (docs/specs/stage4.md §1: "No hard-coded UI text remains").
// Parses every .ts/.tsx under teacher, student, editor, whiteboard, shared, licensegen with the oxc parser that ships
// with Vite (rolldown/parseAst) and reports string literals with letters in:
//   * JSX text nodes and string literals directly inside JSX children ({"Save"}, {x ? "On" : "Off"})
//   * user-visible JSX attributes (title, placeholder, label, aria-label, alt)
//   * the first argument of toast/confirm/alert/prompt/ask/notify
//   * object properties named label/title/text/tip/desc/hint/placeholder/message/header (toolbar tables, views sent to students)
// Exceptions go in i18n.scan-allow.txt (keep it short). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst } from "rolldown/parseAst";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const DIRS = ["teacher", "student", "editor", "whiteboard", "shared", "licensegen"];
const ATTRS = new Set(["title", "placeholder", "label", "aria-label", "alt"]);
const CALLS = new Set(["toast", "confirm", "alert", "prompt", "ask", "notify"]);
const PROPS = new Set(["label", "title", "text", "tip", "desc", "hint", "placeholder", "message", "header"]);
// Latin words that stay as they are in Russian (same list spirit as i18n.test.ts LATIN_OK)
const LATIN_OK = ["LanLab", "OK", "PIN", "IP", "MAC", "URL", "USB", "PDF", "MP3", "WAV", "MP4", "ID", "Wi-Fi", "LAN", "Ctrl", "Alt", "Shift", "Esc", "Enter", "Tab"];

const rel = (f: string) => f.slice(SRC.length + 1).replace(/\\/g, "/");
const enPath = join(SRC, "locales", "en.json");
const enKeys = new Set(existsSync(enPath) ? Object.keys(JSON.parse(readFileSync(enPath, "utf8").replace(/^﻿/, ""))).flatMap((k) => [k, k.replace(/_(zero|one|two|few|many|other)$/, "")]) : []);

const allowFile = join(HERE, "i18n.scan-allow.txt");
// lines: `path/relative/to/src :: exact text` or `* :: exact text`; # comments
const allow = existsSync(allowFile)
  ? readFileSync(allowFile, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
      const i = l.indexOf(" :: ");
      return { file: l.slice(0, i).trim(), text: l.slice(i + 4).trim() };
    })
  : [];
const allowed = (file: string, text: string) => allow.some((a) => (a.file === "*" || a.file === file) && a.text === text.trim());

function visible(text: string) {
  let s = text.replace(/https?:\/\/\S+/g, " ").replace(/\b[\w-]+\.(png|jpe?g|svg|mp3|mp4|wav|pdf|lic|json|exe|html?)\b/gi, " ");
  for (const w of LATIN_OK) s = s.split(w).join(" ");
  const t = text.trim();
  // dictionary keys ("toolbar.demo") and identifiers ("nick", "groupchat") are not user-visible English
  return /[A-Za-z]{2,}/.test(s) && !enKeys.has(t) && !/^[a-z][\w-]*(\.[\w-]+)*$/.test(t);
}

function walk(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/^i18n\.tsx?$/.test(f)) out.push(p);
  }
  return out;
}

type Hit = { file: string; line: number; kind: string; text: string };

const strOf = (n: any): string | null => {
  if (!n) return null;
  if (n.type === "Literal" && typeof n.value === "string") return n.value;
  if (n.type === "TemplateLiteral") return n.quasis.map((q: any) => q.value.cooked ?? q.value.raw).join(" ");
  return null;
};
/** string literals an expression can evaluate to (through ?:, &&, ||, ??, parentheses, `as`) */
const leaves = (n: any): any[] => {
  if (!n) return [];
  switch (n.type) {
    case "ConditionalExpression": return [...leaves(n.consequent), ...leaves(n.alternate)];
    case "LogicalExpression": return [...leaves(n.left), ...leaves(n.right)];
    case "ParenthesizedExpression": case "TSAsExpression": case "TSSatisfiesExpression": return leaves(n.expression);
    case "Literal": case "TemplateLiteral": return [n];
    default: return [];
  }
};
const calleeName = (c: any) => (c?.type === "Identifier" ? c.name : c?.type === "MemberExpression" && !c.computed ? c.property?.name : null);
const keyName = (k: any) => (k?.type === "Identifier" ? k.name : k?.type === "Literal" ? String(k.value) : null);

function scan(file: string, src = readFileSync(file, "utf8"), useAllow = true): Hit[] {
  const lineOf = (pos: number) => src.slice(0, pos).split("\n").length;
  const ast: any = parseAst(src, { lang: file.endsWith(".tsx") ? "tsx" : "ts" }, file);
  const hits: Hit[] = [];
  const add = (node: any, kind: string, text: string | null) => {
    if (text == null || !visible(text) || (useAllow && allowed(rel(file), text))) return;
    hits.push({ file: rel(file), line: lineOf(node.start), kind, text: text.replace(/\s+/g, " ").trim().slice(0, 80) });
  };
  const visit = (n: any, parent: any) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach((c) => visit(c, parent));
    switch (n.type) {
      case "JSXText": add(n, "jsx text", n.value); break;
      case "JSXExpressionContainer":
        if (parent?.type === "JSXElement" || parent?.type === "JSXFragment") for (const l of leaves(n.expression)) add(l, "jsx {string}", strOf(l));
        break;
      case "JSXAttribute": {
        const name = n.name?.type === "JSXIdentifier" ? n.name.name : null;
        if (name && ATTRS.has(name)) {
          if (n.value?.type === "Literal") add(n.value, `${name}=`, strOf(n.value));
          else if (n.value?.type === "JSXExpressionContainer") for (const l of leaves(n.value.expression)) add(l, `${name}={}`, strOf(l));
        }
        break;
      }
      case "CallExpression":
        if (CALLS.has(calleeName(n.callee))) for (const l of leaves(n.arguments?.[0])) add(l, `${calleeName(n.callee)}()`, strOf(l));
        break;
      case "Property":
        if (!n.computed && PROPS.has(keyName(n.key)!)) for (const l of leaves(n.value)) add(l, `${keyName(n.key)}:`, strOf(l));
        break;
    }
    for (const k of Object.keys(n)) if (k !== "type" && k !== "start" && k !== "end" && n[k] && typeof n[k] === "object") visit(n[k], n);
  };
  visit(ast, null);
  return hits;
}

const files = DIRS.flatMap((d) => walk(join(SRC, d)));

test("the scanner sees the UI sources and recognises a hard-coded string", () => {
  assert.ok(files.length > 20, `only ${files.length} source files found`);
  // self-check of the heuristics on a synthetic snippet
  const src = `const A = () => <div title="Close window" className="big-box"><b>Save file</b>{x ? "On air" : t("k")}<i>{t("ok")}</i><span>{n}</span></div>;
    toast("Saved it"); toast(t("saved")); const T = [{ label: "Voice Demo", id: "demo" }, { label: t("x"), id: "y" }, { title: "toolbar.demo" }];`;
  const hits = scan(join(HERE, "__probe__.tsx"), src).map((h) => h.text).sort();
  assert.deepEqual(hits, ["Close window", "On air", "Save file", "Saved it", "Voice Demo"]);
});

test("no hard-coded user-visible English in teacher/student/editor/whiteboard/shared/licensegen", () => {
  const hits = files.flatMap((f) => scan(f));
  const byFile = new Map<string, number>();
  for (const h of hits) byFile.set(h.file, (byFile.get(h.file) ?? 0) + 1);
  const report = hits.slice(0, 60).map((h) => `${h.file}:${h.line} [${h.kind}] ${JSON.stringify(h.text)}`).join("\n");
  assert.equal(hits.length, 0, `${hits.length} hard-coded strings (${[...byFile].map(([f, c]) => `${f} ${c}`).join(", ")}); first ones:\n${report}`);
});

test("the allow-list stays short and every entry is still needed", () => {
  assert.ok(allow.length <= 25, `${allow.length} allow-list entries; translate instead`);
  const raw = files.flatMap((f) => scan(f, undefined, false));
  const stale = allow.filter((a) => !raw.some((h) => (a.file === "*" || a.file === h.file) && allowed(h.file, h.text) && h.text === a.text)).map((a) => `${a.file} :: ${a.text}`);
  assert.deepEqual(stale, [], "allow-list entries that no longer match any source");
});
