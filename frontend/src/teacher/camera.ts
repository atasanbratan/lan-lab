// Camera broadcast: webcam frames (getUserMedia) → JPEG → multicast group CLASS.
import { invoke } from "../shared/tauri";
import { toastErr } from "../shared/ui";
import { G, send, set, setVoice, st, stopCast, targets } from "./state";
import { t } from "../shared/i18n";

let stream: MediaStream | null = null;
let timer: number | undefined;
let opening = false;

export async function startCamera() {
  // a second click while the camera opens would start a second stream that Stop never ends
  if (opening) return;
  opening = true;
  try {
    await stopCast();
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
    const v = document.createElement("video");
    v.srcObject = stream;
    v.muted = true;
    await v.play();
    const c = document.createElement("canvas");
    let busy = false;
    timer = window.setInterval(async () => {
      if (busy || !v.videoWidth) return;
      busy = true;
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      c.getContext("2d")!.drawImage(v, 0, 0);
      const b = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.7));
      if (b) await invoke("push_frame", new Uint8Array(await b.arrayBuffer()), { headers: { group: String(G.CLASS) } }).catch(() => {});
      busy = false;
    }, 100);
    const ids = targets();
    await send(ids, { t: "video", groups: [G.CLASS] });
    await send(ids, { t: "view", v: "screen", g: G.CLASS, full: false, titleKey: "cam.title" });
    set({ cast: "camera" });
    if (st().cfg!.settings.camWithVoice !== false) setVoice({ kind: "broadcast" });
  } catch (e) {
    toastErr(t("cam.err", { error: String(e) }));
    halt();
  } finally {
    opening = false;
  }
}

function halt() {
  clearInterval(timer);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

export async function stopCamera() {
  halt();
  if (st().voice.kind === "broadcast") await setVoice({ kind: "none" });
  await stopCast();
}

window.addEventListener("lanlab-stop", halt);
window.addEventListener("lanlab-cast-stop", halt);
