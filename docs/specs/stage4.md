# Stage 4 spec — English/Russian UI, manuals, checklist, license

## 1. i18n
* `frontend/src/shared/i18n.ts`: `t(key: string, vars?: Record<string, string|number>): string`, `setLang(l: "en"|"ru")`,
  `lang()`, `useLang()` (re-render on change). Dictionaries `frontend/src/locales/en.json`, `ru.json` (flat keys,
  `{name}` placeholders, Russian plural forms via `key_one/_few/_many` resolved with `Intl.PluralRules`).
* Default language = OS/WebView language (`navigator.language` starts with "ru" → ru), overridable in Settings
  (teacher) and student tray Settings; stored in each app's config.
* Every user-visible string in all four UIs (teacher, student, editor, whiteboard) and Rust-side user text (tray menus,
  dialogs, error messages shown to users, notifications) goes through the dictionaries. No hard-coded UI text remains
  (a test greps for JSX text nodes/`title=`/`placeholder=` literals outside the dictionaries).
* `en.json` and `ru.json` have identical key sets (test).

## 2. Documents (`docs/manual/`)
`install-guide.en.md/.ru.md` (requirements, network/IGMP checklist, installing teacher and students, pairing,
SmartScreen/Defender/firewall allow-listing for the unsigned app, Ubuntu Xorg), `teacher-manual.en.md/.ru.md` (every
feature, with screenshots from the UI smoke suite), `student-sheet.en.md/.ru.md` (one page). PDFs built by
`npm run docs` (Markdown → HTML → PDF via headless Edge/Chromium) into `docs/manual/pdf/`; CI attaches them to releases.

## 3. Other
* `docs/TEST-CHECKLIST.md`: the real-hardware test (1 Windows teacher, 1 Windows + 1 Ubuntu student on one switch),
  one line per feature with steps, expected result, pass/fail column.
* `LICENSE`: proprietary, all rights reserved (seller placeholder from `vendor.json`).
* `vendor.json` (repo root): seller name, website, email, phone — placeholders; shown in About boxes and manuals.
