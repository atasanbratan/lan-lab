// UI strings in English and Russian (docs/specs/stage4.md §1). Dictionaries: src/locales/{en,ru}.json, flat keys,
// `{name}` placeholders, plurals as key_one/_few/_many (ru) and key_one/_other (en) picked with Intl.PluralRules.
import { useSyncExternalStore } from "react";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export type Lang = "en" | "ru";
const DICTS: Record<Lang, Record<string, string>> = { en, ru };
export const LANGS: Lang[] = ["en", "ru"];
/** Each language in its own words, for the language pickers. */
export const LANG_NAMES: Record<Lang, string> = { en: "English", ru: "Русский" };
const STORE_KEY = "lanlab.lang";

const valid = (l: unknown): l is Lang => l === "en" || l === "ru";
export const osLang = (): Lang => (/^ru\b/i.test(globalThis.navigator?.language ?? "") ? "ru" : "en");

function initial(): Lang {
  try {
    const s = globalThis.localStorage?.getItem(STORE_KEY);
    if (valid(s)) return s;
  } catch {}
  return osLang();
}

let cur: Lang = initial();
const markDoc = () => globalThis.document?.documentElement?.setAttribute("lang", cur); // :lang() CSS, screen readers
markDoc();
const subs = new Set<(l: Lang) => void>();

export const lang = (): Lang => cur;
export const getLang = lang;

/** Switch the UI language; unknown values are ignored. Every window of the app shares it through localStorage. */
export function setLang(l: string) {
  if (!valid(l) || l === cur) return;
  cur = l;
  markDoc();
  try {
    globalThis.localStorage?.setItem(STORE_KEY, l);
  } catch {}
  subs.forEach((f) => f(l));
}

/** Called on every language change (the apps persist it in their config and tell the Rust side). */
export function onLangChange(f: (l: Lang) => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}

// another window of the same app (editor, whiteboard, main) switched language
globalThis.addEventListener?.("storage", (e: StorageEvent) => e.key === STORE_KEY && e.newValue && setLang(e.newValue));

/** Re-render the calling component when the language changes; use it at each app root. */
export function useLang(): Lang {
  return useSyncExternalStore(onLangChange, lang, lang);
}

function lookup(d: Record<string, string>, key: string, vars?: Record<string, string | number>): string | undefined {
  if (key in d) return d[key];
  const count = vars && (vars.count ?? vars.n ?? Object.values(vars).find((v) => typeof v === "number"));
  if (count == null || !(`${key}_one` in d || `${key}_other` in d || `${key}_many` in d)) return undefined;
  const form = new Intl.PluralRules(d === ru ? "ru" : "en").select(Number(count));
  return d[`${key}_${form}`] ?? d[`${key}_other`] ?? d[`${key}_many`];
}

/** Translate `key`, filling `{name}` placeholders from `vars`. Missing in Russian → English → the key itself. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const s = lookup(DICTS[cur], key, vars) ?? lookup(en, key, vars) ?? key;
  return vars ? s.replace(/\{\s*(\w+)\s*\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}
