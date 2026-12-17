// Group chat: split students into groups by seat row/column, saved groups, or at random. Pure.

export type How = "row" | "column" | "fixed" | "random";

/** Every id of `ids` lands in exactly one non-empty group; nothing else appears. */
export function makeGroups(
  how: How, size: number, ids: string[],
  layout: Record<string, { x: number; y: number }>, fixed: { members: string[] }[], rand: () => number = Math.random,
): string[][] {
  const uniq = [...new Set(ids)];
  if (how === "fixed") {
    const want = new Set(uniq);
    const used = new Set<string>();
    const out: string[][] = [];
    for (const g of fixed) {
      const m: string[] = [];
      for (const id of g.members) {
        if (!want.has(id) || used.has(id)) continue;
        used.add(id);
        m.push(id);
      }
      if (m.length) out.push(m);
    }
    const rest = uniq.filter((id) => !used.has(id));
    if (rest.length) out.push(rest);
    return out;
  }
  if (how === "random") {
    const n = Math.max(2, Math.floor(size) || 2);
    const r = [...uniq];
    for (let i = r.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [r[i], r[j]] = [r[j], r[i]];
    }
    const out: string[][] = [];
    for (let i = 0; i < r.length; i += n) out.push(r.slice(i, i + n));
    if (out.length > 1 && out[out.length - 1].length === 1) out[out.length - 2].push(...out.pop()!);
    return out;
  }
  const key = (id: string) => (how === "row" ? layout[id]?.y : layout[id]?.x) ?? 0;
  const out: string[][] = [];
  for (const id of [...uniq].sort((a, b) => key(a) - key(b))) {
    const last = out[out.length - 1];
    if (last && Math.abs(key(last[0]) - key(id)) < 60) last.push(id);
    else out.push([id]);
  }
  return out;
}
