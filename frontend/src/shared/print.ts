// Printable exam paper (teacher console and exam editor).
import { Exam } from "./exam";
import { t } from "./i18n";

export const esc = (x: unknown) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function printPaper(e: Exam) {
  const html = `<!doctype html><meta charset="utf-8"><style>body{font:14px system-ui;margin:28px}li{margin:10px 0}ol.o{list-style:upper-alpha}</style><h1>${esc(e.title)}</h1><ol>${e.questions.map((q) =>
    `<li>${esc(q.text).replace(/\n/g, "<br>")} <i>(${esc(t("pr.pts", { n: q.score }))})</i>${["choice", "wrong", "picture"].includes(q.type) ? `<ol class="o">${q.options.map((o) => `<li>${esc(o)}</li>`).join("")}</ol>` : q.type === "match" ? `<ul>${q.pairs.map((p) => `<li>${esc(p[0])} — ______</li>`).join("")}</ul><p>${q.pairs.map((p) => esc(p[1])).sort().join(" · ")}</p>` : "<br><br>"}</li>`).join("")}</ol>`;
  const f = document.createElement("iframe");
  f.style.display = "none";
  // no allow-scripts: a crafted paper must not run code with access to the app (print() is called from here)
  f.setAttribute("sandbox", "allow-same-origin allow-modals");
  f.srcdoc = html;
  f.onload = () => {
    f.contentWindow!.print();
    setTimeout(() => f.remove(), 2000);
  };
  document.body.appendChild(f);
}
