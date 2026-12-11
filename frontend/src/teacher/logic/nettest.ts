// Network test verdict. Pure.

/** ≥ 98 % received is ok, ≥ 90 % weak, otherwise fail (nothing sent counts as fail). */
export function verdict(received: number, sent: number): "ok" | "weak" | "fail" {
  if (!(sent > 0)) return "fail";
  // cross-multiplied so 196/200 is exactly 98 %
  return received * 100 >= sent * 98 ? "ok" : received * 100 >= sent * 90 ? "weak" : "fail";
}
