// Contract tests for the stage-4 i18n layer (docs/specs/stage4.md §1). Run: npm test
//   * frontend/src/locales/en.json + ru.json: flat, same keys, no empty values, same {placeholders}, Russian is Russian.
//   * frontend/src/shared/i18n.ts: t(key, vars), setLang, lang(), default language from navigator.language,
//     Russian plurals via key_one/_few/_many + Intl.PluralRules.
// Plural families: ru needs _one/_few/_many, en only _one/_other, so "identical key sets" is checked on the *base*
// keys of plural families and exactly for every other key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const LOCALES = join(SRC, "locales");
const I18N = join(HERE, "i18n.ts");

const haveDict = existsSync(join(LOCALES, "en.json")) && existsSync(join(LOCALES, "ru.json"));
const readDict = (lang: string): Record<string, unknown> => !haveDict ? {} : JSON.parse(readFileSync(join(LOCALES, `${lang}.json`), "utf8").replace(/^﻿/, ""));
const en = readDict("en");
const ru = readDict("ru");

const PLURAL = /_(zero|one|two|few|many|other)$/;
const baseOf = (k: string) => k.replace(PLURAL, "");
const families = (d: Record<string, unknown>) => {
  const m = new Map<string, string[]>();
  for (const k of Object.keys(d)) if (PLURAL.test(k)) (m.get(baseOf(k)) ?? m.set(baseOf(k), []).get(baseOf(k))!).push(k.match(PLURAL)![1]);
  return m;
};
const enFam = families(en), ruFam = families(ru);
const plain = (d: Record<string, unknown>, fam: Map<string, string[]>) => Object.keys(d).filter((k) => !(PLURAL.test(k) && fam.has(baseOf(k))));
const placeholders = (s: string) => new Set([...s.matchAll(/\{\s*(\w+)\s*\}/g)].map((m) => m[1]));
/** all placeholders used by a key, or by every form of a plural family */
const phOf = (d: Record<string, unknown>, fam: Map<string, string[]>, k: string) => {
  const forms = fam.has(k) ? fam.get(k)!.map((f) => `${k}_${f}`) : [k];
  const s = new Set<string>();
  for (const f of forms) for (const p of placeholders(String(d[f]))) s.add(p);
  return s;
};
const logical = (d: Record<string, unknown>, fam: Map<string, string[]>) => new Set([...plain(d, fam), ...fam.keys()]);

// ---------------- dictionaries ----------------

test("both dictionaries are flat objects of strings", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  for (const [name, d] of [["en", en], ["ru", ru]] as const) {
    assert.ok(d && typeof d === "object" && !Array.isArray(d), `${name}.json is not an object`);
    const bad = Object.entries(d).filter(([, v]) => typeof v !== "string").map(([k]) => k);
    assert.deepEqual(bad, [], `${name}.json has non-string (nested?) values`);
    assert.ok(Object.keys(d).length > 50, `${name}.json has only ${Object.keys(d).length} keys`);
  }
});

test("en.json and ru.json have the same keys", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const a = logical(en, enFam), b = logical(ru, ruFam);
  const onlyEn = [...a].filter((k) => !b.has(k)).sort(), onlyRu = [...b].filter((k) => !a.has(k)).sort();
  assert.deepEqual({ onlyEn, onlyRu }, { onlyEn: [], onlyRu: [] });
});

test("plural families have the forms each language needs", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const bad: string[] = [];
  for (const [k, forms] of ruFam) for (const f of ["one", "few", "many"]) if (!forms.includes(f)) bad.push(`ru ${k}_${f} missing`);
  for (const [k, forms] of enFam) {
    if (!forms.includes("one")) bad.push(`en ${k}_one missing`);
    if (!forms.includes("other") && !forms.includes("many")) bad.push(`en ${k}_other missing`);
  }
  // a plural family in one language must not be a plain key in the other (t() would find nothing to pick from)
  for (const k of ruFam.keys()) if (!enFam.has(k) && !(k in en)) bad.push(`en has no ${k} / ${k}_*`);
  assert.deepEqual(bad, []);
});

test("no empty or whitespace-only values", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const bad = [...Object.entries(en).map(([k, v]) => ["en", k, v]), ...Object.entries(ru).map(([k, v]) => ["ru", k, v])]
    .filter(([, , v]) => typeof v === "string" && !v.trim()).map(([l, k]) => `${l}:${k}`);
  assert.deepEqual(bad, []);
});

test("every {placeholder} appears in both languages", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const bad: string[] = [];
  for (const k of logical(en, enFam)) {
    if (!logical(ru, ruFam).has(k)) continue; // reported by the key-set test
    const a = phOf(en, enFam, k), b = phOf(ru, ruFam, k);
    const miss = [...a].filter((p) => !b.has(p)), extra = [...b].filter((p) => !a.has(p));
    if (miss.length || extra.length) bad.push(`${k}: ru lacks {${miss.join(",")}} / ru adds {${extra.join(",")}}`);
  }
  assert.deepEqual(bad, []);
});

test("placeholders are well-formed (no stray braces, no ${...} template leftovers)", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const bad: string[] = [];
  for (const [l, d] of [["en", en], ["ru", ru]] as const)
    for (const [k, v] of Object.entries(d)) {
      const s = String(v);
      if (/\$\{/.test(s)) bad.push(`${l}:${k} contains \${`);
      const rest = s.replace(/\{\s*\w+\s*\}/g, "");
      if (/[{}]/.test(rest)) bad.push(`${l}:${k} has an unbalanced brace: ${JSON.stringify(s)}`);
    }
  assert.deepEqual(bad, []);
});

// Words that legitimately stay Latin in a Russian UI. Keep this short.
const LATIN_OK = ["LanLab", "OK", "PIN", "IP", "MAC", "URL", "USB", "PDF", "MP3", "WAV", "MP4", "CPU", "ID", "Wi-Fi", "LAN", "IGMP", "Windows", "Ubuntu", "Linux", "Xorg", "Edge", "Chrome", "Tauri", "HTTP", "HTTPS", "UDP", "TCP", "Ctrl", "Alt", "Shift", "Esc", "Enter", "Tab", "F1", "kbit", "Mbit", "fps"];
const latinLeft = (v: string) => {
  let s = v.replace(/\{\s*\w+\s*\}/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/\.[a-z0-9]{2,4}\b/gi, " "); // placeholders, URLs, file extensions
  for (const w of LATIN_OK) s = s.split(w).join(" ");
  return s.match(/[A-Za-z]{2,}/g) ?? [];
};

test("Russian values are actually Russian (Cyrillic) unless they only contain allow-listed Latin words", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const bad = Object.entries(ru)
    .filter(([, v]) => typeof v === "string" && !/[Ѐ-ӿ]/.test(v) && latinLeft(v).length)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  assert.deepEqual(bad, [], "untranslated Russian values (extend LATIN_OK only for product names / units)");
});

test("Russian values are not copies of the English sentence", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const bad = Object.keys(ru).filter((k) => k in en && ru[k] === en[k] && latinLeft(String(ru[k])).length).map((k) => `${k}: ${JSON.stringify(ru[k])}`);
  assert.deepEqual(bad, []);
});

test("English values don't contain Cyrillic (copy/paste into the wrong file)", { skip: !haveDict && "frontend/src/locales/{en,ru}.json not there yet" }, () => {
  const bad = Object.entries(en).filter(([, v]) => /[Ѐ-ӿ]/.test(String(v))).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  assert.deepEqual(bad, []);
});

// ---------------- t() / setLang / lang ----------------
// i18n.ts is written for Vite: it may import JSON without `with { type: "json" }` and use extension-less relative
// imports. A tiny loader hook makes both work under plain Node so the real module is tested.

register("data:text/javascript," + encodeURIComponent(`
  import { existsSync } from "node:fs";
  import { fileURLToPath, pathToFileURL } from "node:url";
  export async function resolve(spec, ctx, next) {
    if ((spec.startsWith("./") || spec.startsWith("../")) && ctx.parentURL?.startsWith("file:") && !/\\.[cm]?[jt]sx?$|\\.json$/.test(spec.split("?")[0])) {
      for (const ext of [".ts", ".tsx", "/index.ts", ".js"]) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    }
    if (spec.startsWith("/src/") ) return next(pathToFileURL(${JSON.stringify(SRC.replace(/\\/g, "/"))} + spec.slice(4)).href, ctx);
    return next(spec, ctx);
  }
  export async function load(url, ctx, next) {
    if (url.split("?")[0].endsWith(".json") && ctx.importAttributes?.type !== "json") {
      const r = await next(url, { ...ctx, importAttributes: { type: "json" } });
      return { format: "module", source: "export default " + String(r.source), shortCircuit: true };
    }
    return next(url, ctx);
  }
`));

// browser-ish globals the module might touch at import time
const g = globalThis as any;
g.window ??= g;
if (!g.localStorage || typeof g.localStorage.getItem !== "function") {
  const m = new Map<string, string>();
  Object.defineProperty(g, "localStorage", { configurable: true, value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() } });
}
const setNavLang = (l: string | undefined) => Object.defineProperty(g, "navigator", { configurable: true, writable: true, value: { ...(g.navigator ?? {}), language: l, languages: l ? [l] : [] } });

type I18n = { t: (k: string, v?: Record<string, string | number>) => string; setLang: (l: string) => void; lang: () => string; useLang?: unknown };
let n = 0;
/** a fresh instance of i18n.ts (own module state) imported with the given navigator.language */
async function fresh(navLang: string | undefined = "en-US"): Promise<I18n> {
  setNavLang(navLang);
  try { g.localStorage.clear(); } catch {} // a language persisted by a previous instance would override navigator.language
  return (await import(pathToFileURL(I18N).href + `?i=${++n}`)) as I18n;
}

const have = existsSync(I18N) && haveDict;
const pick = (pred: (k: string, v: string) => boolean) => Object.keys(en).find((k) => !PLURAL.test(k) && pred(k, String(en[k])) && typeof ru[k] === "string" && ru[k] !== en[k]);

test("spec files exist: shared/i18n.ts, locales/en.json, locales/ru.json", () => {
  assert.deepEqual([I18N, join(LOCALES, "en.json"), join(LOCALES, "ru.json")].filter((f) => !existsSync(f)).map((f) => f.slice(SRC.length + 1)), []);
});

test("i18n.ts exports t, setLang, lang, useLang", { skip: !have && "frontend/src/shared/i18n.ts not there yet" }, async () => {
  const m = await fresh();
  for (const f of ["t", "setLang", "lang", "useLang"]) assert.equal(typeof (m as any)[f], "function", `${f} is not exported as a function`);
});

test("t() returns the English / Russian dictionary value after setLang", { skip: !have }, async () => {
  const { t, setLang, lang } = await fresh();
  const k = pick((_, v) => !/\{/.test(v))!;
  assert.ok(k, "no translated key without placeholders found");
  setLang("en");
  assert.equal(lang(), "en");
  assert.equal(t(k), en[k]);
  setLang("ru");
  assert.equal(lang(), "ru");
  assert.equal(t(k), ru[k]);
  setLang("en");
  assert.equal(t(k), en[k], "switching back to English");
});

test("t() substitutes {vars} (numbers and strings), every occurrence, in both languages", { skip: !have }, async () => {
  const { t, setLang } = await fresh();
  const k = pick((_, v) => /\{\s*\w+\s*\}/.test(v))!;
  assert.ok(k, "no key with placeholders found");
  for (const l of ["en", "ru"] as const) {
    setLang(l);
    const src = String((l === "en" ? en : ru)[k]);
    const names = [...new Set([...src.matchAll(/\{\s*(\w+)\s*\}/g)].map((m) => m[1]))];
    const vars = Object.fromEntries(names.map((x, i) => [x, i % 2 ? `V_${x}` : 40 + i]));
    const want = src.replace(/\{\s*(\w+)\s*\}/g, (_, x) => String(vars[x]));
    assert.equal(t(k, vars), want, `${l}:${k}`);
    assert.ok(!/\{\s*\w+\s*\}/.test(t(k, vars)), "placeholder left in output");
  }
  setLang("en");
});

test("t() with a value that itself looks like a placeholder does not re-substitute", { skip: !have }, async () => {
  const { t, setLang } = await fresh();
  setLang("en");
  const k = pick((_, v) => [...new Set([...v.matchAll(/\{\s*(\w+)\s*\}/g)].map((m) => m[1]))].length >= 1)!;
  const names = [...new Set([...String(en[k]).matchAll(/\{\s*(\w+)\s*\}/g)].map((m) => m[1]))];
  const vars = Object.fromEntries(names.map((x) => [x, `{${names[0]}}$&$1`]));
  const out = t(k, vars);
  assert.equal(out, String(en[k]).replace(/\{\s*(\w+)\s*\}/g, () => `{${names[0]}}$&$1`));
});

test("t() for an unknown key returns something visible containing the key, never empty/undefined", { skip: !have }, async () => {
  const { t, setLang } = await fresh();
  for (const l of ["en", "ru"]) {
    setLang(l);
    const out = t("no.such.key_for_test");
    assert.equal(typeof out, "string");
    assert.ok(out.includes("no.such.key_for_test"), `unknown key gave ${JSON.stringify(out)}`);
    assert.doesNotThrow(() => t("no.such.key_for_test", { n: 1 }));
  }
  setLang("en");
});

test("an unknown language falls back to English (or is ignored), never to keys", { skip: !have }, async () => {
  const { t, setLang, lang } = await fresh();
  const k = pick((_, v) => !/\{/.test(v))!;
  setLang("en");
  assert.doesNotThrow(() => setLang("de" as any));
  assert.ok(["en", "ru"].includes(lang()), `lang() = ${lang()}`);
  assert.equal(t(k), en[k], "after setLang('de') from English");
  // a fresh app on a German/Chinese/undefined OS starts in English
  for (const nl of ["de-DE", "zh-CN", "", undefined]) {
    const m = await fresh(nl);
    assert.equal(m.lang(), "en", `navigator.language=${JSON.stringify(nl)}`);
    assert.equal(m.t(k), en[k]);
  }
});

test("default language comes from navigator.language (ru*, case-insensitive)", { skip: !have }, async () => {
  for (const nl of ["ru", "ru-RU", "RU-ru", "ru-UA"]) {
    const m = await fresh(nl);
    assert.equal(m.lang(), "ru", `navigator.language=${nl}`);
  }
  for (const nl of ["en-US", "en-GB", "uk-UA", "fr"]) assert.equal((await fresh(nl)).lang(), "en", `navigator.language=${nl}`);
});

test("Russian plurals pick _one/_few/_many via Intl.PluralRules; English _one/_other", { skip: !have || ![...ruFam.keys()].length }, async () => {
  const { t, setLang } = await fresh();
  const base = [...ruFam.keys()].find((b) => enFam.has(b))!;
  assert.ok(base, "no plural family present in both dictionaries");
  const v = [...String(ru[`${base}_few`]).matchAll(/\{\s*(\w+)\s*\}/g)].map((m) => m[1])[0] ?? "count";
  const sub = (s: unknown, n: number) => String(s).replace(/\{\s*(\w+)\s*\}/g, (_, x) => (x === v ? String(n) : `{${x}}`));
  setLang("ru");
  const cases: [number, string][] = [[1, "one"], [21, "one"], [2, "few"], [4, "few"], [22, "few"], [5, "many"], [11, "many"], [12, "many"], [0, "many"], [25, "many"], [111, "many"]];
  for (const [n, f] of cases) assert.equal(t(base, { [v]: n }), sub(ru[`${base}_${f}`], n), `ru ${base} n=${n} should use _${f}`);
  setLang("en");
  assert.equal(t(base, { [v]: 1 }), sub(en[`${base}_one`], 1));
  for (const n of [0, 2, 5, 21]) assert.equal(t(base, { [v]: n }), sub(en[`${base}_other`] ?? en[`${base}_many`], n), `en ${base} n=${n}`);
});

test("Russian falls back to English for a key only present in en.json", { skip: !have }, async () => {
  // with identical key sets this can only be exercised if the module lets us add strings; otherwise rely on
  // the key-set test. Look for a common escape hatch without requiring one.
  const m: any = await fresh();
  const add = m.addStrings ?? m.extend ?? m.__setDict;
  if (typeof add !== "function") return; // nothing to inject through — covered by key parity
  add("en", { "test.onlyEn": "English only" });
  m.setLang("ru");
  assert.equal(m.t("test.onlyEn"), "English only");
});

// ---------------- t() keys used in the code exist ----------------

import { readdirSync, statSync } from "node:fs";
function walk(dir: string, out: string[] = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(f) && !/\.test\.ts$/.test(f)) out.push(p);
  }
  return out;
}

test("every literal t(\"key\") used in frontend/src exists in en.json (or as a plural family)", { skip: !have }, () => {
  const known = logical(en, enFam);
  const missing: string[] = [];
  for (const f of walk(SRC)) {
    const s = readFileSync(f, "utf8");
    for (const m of s.matchAll(/(?<![\w.$])t\(\s*(["'`])([^"'`$]+?)\1\s*[,)]/g)) if (!known.has(m[2])) missing.push(`${f.slice(SRC.length + 1).replace(/\\/g, "/")}: ${m[2]}`);
  }
  assert.deepEqual([...new Set(missing)], []);
});
