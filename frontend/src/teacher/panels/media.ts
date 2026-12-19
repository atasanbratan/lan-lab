// Keep students' media players in step with a teacher-side <video>.
import { useEffect, useRef } from "react";
import { mediaFilter, baseName, pickFile } from "../../shared/tauri";
import { toastErr } from "../../shared/ui";
import { localUrl, send, share } from "../state";
import { t } from "../../shared/i18n";

export type MediaFile = { name: string; path: string; url: string };

export async function chooseMedia(): Promise<MediaFile | null> {
  const p = await pickFile(mediaFilter(), t("pm.choose"));
  if (!p) return null;
  try {
    return { name: baseName(p), path: p, url: await share(p) };
  } catch (e) {
    toastErr(e);
    return null;
  }
}

export const teacherSrc = (m: MediaFile | null) => (m ? localUrl(m.url) : undefined);
// a path: each student adds the teacher address it reached, which may not be our default-route address
export const studentSrc = (m: MediaFile) => m.url;

/**
 * While `active`, mirror play/pause/seek of the teacher's element to `ids` and
 * resync position every 2 s. `extra` is merged into every sync message.
 */
export function useMediaSync(ids: () => string[], active: boolean, extra: () => Record<string, unknown> = () => ({})) {
  const el = useRef<HTMLVideoElement | null>(null);
  const push = () => {
    const v = el.current;
    if (!v || !active) return;
    send(ids(), { t: "media", pos: v.currentTime, playing: !v.paused, rate: v.playbackRate, ...extra() });
  };
  useEffect(() => {
    if (!active) return;
    const v = el.current;
    const evs = ["play", "pause", "seeked", "ratechange"];
    evs.forEach((e) => v?.addEventListener(e, push));
    push();
    const iv = setInterval(push, 2000);
    return () => {
      evs.forEach((e) => v?.removeEventListener(e, push));
      clearInterval(iv);
    };
  });
  return {
    // no re-render here: the player passes a fresh ref callback every render (null, then el), and the effect above runs after each commit anyway
    ref: (v: HTMLVideoElement | null) => { el.current = v; },
    el,
    push,
  };
}
