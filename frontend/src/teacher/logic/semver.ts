// Version compare for updates. Pure.

/** "x.y.z" (leading "v", missing parts = 0, pre-release/build suffix ignored) → numbers; anything else → null. */
const parts = (v: unknown) => {
  const s = String(v ?? "").trim().replace(/^v/i, "").split(/[-+]/)[0];
  if (!/^\d+(\.\d+){0,2}$/.test(s)) return null;
  const p = s.split(".").map(Number);
  while (p.length < 3) p.push(0);
  return p;
};

/** a > b. False when either version can't be read: an unknown installed version is never "due" for an update. */
export function newer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
