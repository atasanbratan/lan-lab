// Version compare for updates. Pure.

const parts = (v: string) => {
  const p = String(v ?? "").trim().replace(/^v/i, "").split(/[-+]/)[0].split(".").map((x) => parseInt(x, 10) || 0);
  while (p.length < 3) p.push(0);
  return p;
};

/** a > b for "x.y.z" versions (leading "v" and pre-release/build suffixes ignored). */
export function newer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
