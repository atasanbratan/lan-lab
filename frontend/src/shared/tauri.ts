import { invoke as tauriInvoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { t } from "./i18n";

export { listen, convertFileSrc };

export function invoke<T = unknown>(cmd: string, args?: Record<string, unknown> | Uint8Array, opts?: { headers: Record<string, string> }): Promise<T> {
  return tauriInvoke<T>(cmd, args as never, opts);
}

const isWindows = navigator.userAgent.includes("Windows");

/** URL for the app's `lab://` protocol (thumbnails, broadcast frames, screenshots). */
export function labUrl(path: string): string {
  return isWindows ? `http://lab.localhost/${path}` : `lab://localhost/${path}`;
}

export async function pickFiles(opts: { multiple?: boolean; directory?: boolean; filters?: { name: string; extensions: string[] }[]; title?: string } = {}): Promise<string[]> {
  const r = await openDialog({ multiple: opts.multiple ?? false, directory: opts.directory ?? false, filters: opts.filters, title: opts.title });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

export async function pickFile(filters?: { name: string; extensions: string[] }[], title?: string): Promise<string | null> {
  return (await pickFiles({ filters, title }))[0] ?? null;
}

export async function pickDir(title?: string): Promise<string | null> {
  return (await pickFiles({ directory: true, title }))[0] ?? null;
}

export async function pickSave(defaultPath: string, filters?: { name: string; extensions: string[] }[]): Promise<string | null> {
  return (await saveDialog({ defaultPath, filters })) ?? null;
}

export const MEDIA_EXT = ["mp4", "webm", "m4v", "mov", "mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"];
export const mediaFilter = () => [{ name: t("ui.media"), extensions: MEDIA_EXT }, { name: t("ui.allFiles"), extensions: ["*"] }];

export function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

export function isVideo(name: string): boolean {
  return /\.(mp4|webm|m4v|mov|ogv)$/i.test(name);
}
