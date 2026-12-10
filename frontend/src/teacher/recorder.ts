// Tools → Screen recording: record the teacher's screen (and system audio if offered) to WebM.
import { invoke } from "../shared/tauri";
import { toast, toastErr } from "../shared/ui";

let rec: MediaRecorder | null = null;

export const isRecordingScreen = () => !!rec;

export async function toggleScreenRecording() {
  if (rec) {
    rec.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: true });
    const chunks: Blob[] = [];
    rec = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" : "video/webm" });
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      rec = null;
      const dir = await invoke<string>("default_dir", { kind: "ScreenRecordings" });
      const path = `${dir}/screen-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;
      const data = new Uint8Array(await new Blob(chunks).arrayBuffer());
      await invoke("write_blob", data, { headers: { path: encodeURIComponent(path) } }).catch(toastErr);
      toast("Screen recording saved: " + path);
    };
    stream.getVideoTracks()[0].onended = () => rec?.state === "recording" && rec.stop();
    rec.start(1000);
    toast("Screen recording started — choose Tools → Stop screen recording to finish");
  } catch (e) {
    rec = null;
    toastErr("Screen recording: " + e);
  }
}
