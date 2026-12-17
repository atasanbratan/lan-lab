// Run: npm test. state.ts imports Tauri/React modules node can't load: stub them, keep the real store.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const STUBS: Record<string, string> = {
  "../shared/tauri": "export const invoke = async () => {}; export const listen = async () => () => {};",
  "../shared/ui": "export const toast = () => {};",
  "../shared/i18n": "export const t = (k) => k;",
};
registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith("/student/state.ts")) {
      if (STUBS[spec]) return { url: "data:text/javascript," + encodeURIComponent(STUBS[spec]), shortCircuit: true };
      if (spec === "../shared/store") return next(spec + ".ts", ctx);
    }
    return next(spec, ctx);
  },
});
const { windowFor } = await import("./state.ts");

test("windowFor: screen/video in a big window, audio keeps the top panel, full stays full", () => {
  assert.equal(windowFor({ v: "screen", full: false }), "window");
  assert.equal(windowFor({ v: "media", video: true, full: false }), "window");
  assert.equal(windowFor({ v: "media", video: false, full: false }), "top");
  assert.equal(windowFor({ v: "media", video: true, full: true }), "full");
  assert.equal(windowFor({ v: "screen", full: true }), "full");
  assert.equal(windowFor({ v: "none" }), "hidden");
});
