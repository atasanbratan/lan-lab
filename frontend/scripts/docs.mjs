// `npm run docs`: docs/manual/*.md → HTML → PDF in docs/manual/pdf/ with headless Edge/Chrome (docs/specs/stage4.md §2).
// Seller placeholders in the manuals are filled from the repo-root vendor.json once it holds real values.
// Env: BROWSER=<path to chrome/edge>.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { marked } from "marked";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MANUAL = join(ROOT, "docs/manual");
const OUT = join(MANUAL, "pdf");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vendor = JSON.parse(readFileSync(join(ROOT, "vendor.json"), "utf8"));

// same lookup as e2e/run.mjs
function findBrowser() {
  if (process.env.BROWSER) return process.env.BROWSER;
  if (process.platform === "win32") {
    const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    for (const rel of ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"])
      for (const r of roots) if (existsSync(join(r, rel))) return join(r, rel);
  } else {
    const dirs = (process.env.PATH ?? "").split(delimiter);
    for (const n of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) for (const d of dirs) if (existsSync(join(d, n))) return join(d, n);
  }
  throw new Error("No Chromium-family browser found; set BROWSER=/path/to/chrome");
}

const PLACEHOLDERS = {
  name: ["[Company name]", "[Название компании]"],
  website: ["[Website]", "[Сайт]"],
  email: ["[Support email]", "[Email поддержки]"],
  phone: ["[Support phone]", "[Телефон поддержки]"],
};
function fillVendor(md) {
  for (const [k, marks] of Object.entries(PLACEHOLDERS)) {
    const v = vendor[k];
    if (v && !v.startsWith("[")) for (const m of marks) md = md.split(m).join(v);
  }
  return md;
}

const CSS = `
@page { size: A4; margin: 16mm 15mm; }
body { font: 10.5pt/1.45 "Segoe UI", "Noto Sans", "DejaVu Sans", Arial, sans-serif; color: #111; }
h1 { font-size: 20pt; color: #1d4ed8; margin: 0 0 8pt; }
h2 { font-size: 14pt; color: #1e3a8a; border-bottom: 1px solid #cbd5e1; padding-bottom: 2pt; margin-top: 18pt; break-after: avoid; }
h3 { font-size: 11.5pt; margin-top: 12pt; break-after: avoid; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0; font-size: 9.5pt; break-inside: auto; }
th, td { border: 1px solid #cbd5e1; padding: 3pt 5pt; vertical-align: top; text-align: left; }
th { background: #eff6ff; }
tr { break-inside: avoid; }
code { font: 9pt Consolas, "DejaVu Sans Mono", monospace; background: #f1f5f9; padding: 0 2pt; border-radius: 2pt; }
pre { background: #f1f5f9; padding: 6pt 8pt; border-radius: 4pt; white-space: pre-wrap; break-inside: avoid; }
pre code { background: none; padding: 0; }
blockquote { margin: 6pt 0; padding: 4pt 10pt; border-left: 3pt solid #93c5fd; background: #f8fafc; color: #334155; }
img { max-width: 100%; max-height: 120mm; display: block; margin: 6pt auto; border: 1px solid #e2e8f0; break-inside: avoid; }
a { color: #1d4ed8; text-decoration: none; }
hr { border: 0; border-top: 1px solid #e2e8f0; margin: 12pt 0; }
`;

function html(md, title, lang) {
  // links to other manuals point at their PDFs
  const body = marked.parse(fillVendor(md)).replace(/href="([\w.-]+)\.md(#[^"]*)?"/g, 'href="$1.pdf$2"');
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><base href="${pathToFileURL(MANUAL).href}/"><title>${title}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

const browser = findBrowser();
mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "lanlab-docs-"));
const files = readdirSync(MANUAL).filter((f) => f.endsWith(".md"));
let failed = 0;
try {
  for (const f of files) {
    const md = readFileSync(join(MANUAL, f), "utf8");
    const title = (md.match(/^#\s+(.+)$/m)?.[1] ?? f).trim();
    const page = join(tmp, f.replace(/\.md$/, ".html"));
    writeFileSync(page, html(md, title, f.includes(".ru.") ? "ru" : "en"));
    const pdf = join(OUT, f.replace(/\.md$/, ".pdf"));
    rmSync(pdf, { force: true });
    const r = spawnSync(browser, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${join(tmp, "profile")}`, "--allow-file-access-from-files", "--no-pdf-header-footer",
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
      `--print-to-pdf=${pdf}`, pathToFileURL(page).href,
    ], { stdio: "pipe", timeout: 120000 });
    // on Windows msedge.exe can hand the job to a child process and return at once: wait for the file to settle
    for (let i = 0, last = -1; i < 240; i++) {
      const size = existsSync(pdf) ? statSync(pdf).size : -1;
      if (size > 0 && size === last) break;
      last = size;
      await sleep(500);
    }
    const ok = existsSync(pdf) && statSync(pdf).size > 1000;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${f} -> pdf/${f.replace(/\.md$/, ".pdf")}${ok ? ` (${Math.round(statSync(pdf).size / 1024)} KB)` : `\n${r.stderr}`}`);
  }
} finally {
  await sleep(1000); // let the browser release its profile
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {}
}
process.exit(failed ? 1 : 0);
