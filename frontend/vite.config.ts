import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// One page per Tauri window: teacher main, student, exam editor, whiteboard, vendor license manager.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // fs.allow: vendor.json lives in the repo root
  server: { port: 1420, strictPort: true, fs: { allow: [".."] } },
  build: {
    target: "es2022",
    rollupOptions: {
      input: Object.fromEntries(
        ["teacher", "student", "editor", "whiteboard", "licensegen"].map((n) => [n, new URL(`${n}.html`, import.meta.url).pathname.replace(/^\/(\w:)/, "$1")]),
      ),
    },
  },
});
