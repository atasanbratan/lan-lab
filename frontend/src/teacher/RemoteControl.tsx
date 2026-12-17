import { useEffect, useRef, useState } from "react";
import { Eye, Keyboard, X } from "lucide-react";
import { labUrl } from "../shared/tauri";
import { displayName, S, send, set } from "./state";
import { t } from "../shared/i18n";

/** Remote control / remote assist: fast screen thumbnails + forwarded mouse and keyboard. */
export function RemoteControl({ id }: { id: string }) {
  const s = S.use((x) => x.students[id]);
  const [control, setControl] = useState(true);
  const img = useRef<HTMLImageElement>(null);
  const lastMove = useRef(0);
  useEffect(() => {
    send([id], { t: "thumbs", ms: 250, w: 1600, q: 60 });
    return () => void send([id], { t: "thumbs", ms: 0 });
  }, [id]);
  const close = () => set({ control: null });
  const input = (ev: Record<string, unknown>) => control && send([id], { t: "input", ...ev });
  const at = (e: React.MouseEvent) => {
    const r = img.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const btn = (b: number) => (b === 2 ? "right" : b === 1 ? "middle" : "left");
  const key = (e: React.KeyboardEvent, down: boolean) => {
    if (!control) return;
    e.preventDefault();
    if (!e.repeat || down) input({ k: "key", key: e.key, down });
  };
  return (
    <div className="rc">
      <div className="bar">
        <b>{s ? displayName(s) : id}</b><span className="muted">{s?.info.ip}</span>
        <span className="spacer" />
        <button className={"btn sm" + (control ? " on" : " ghost")} onClick={() => setControl(!control)}>{control ? <><Keyboard size={14} />{t("rc2.controlling")}</> : <><Eye size={14} />{t("rc2.watching")}</>}</button>
        <button className="btn sm danger" onClick={close}><X size={14} />{t("common.close")}</button>
      </div>
      <div className="view" tabIndex={0} autoFocus onKeyDown={(e) => key(e, true)} onKeyUp={(e) => key(e, false)} ref={(el) => el?.focus()}>
        {s?.thumbAt ? (
          <img ref={img} alt={t("rc2.screen")} src={labUrl(`thumb/${id}?${s.thumbAt}`)} draggable={false}
            onMouseMove={(e) => { const n = Date.now(); if (n - lastMove.current > 40) { lastMove.current = n; input({ k: "move", ...at(e) }); } }}
            onMouseDown={(e) => { input({ k: "move", ...at(e) }); input({ k: "down", b: btn(e.button) }); }}
            onMouseUp={(e) => input({ k: "up", b: btn(e.button) })}
            onWheel={(e) => input({ k: "wheel", dy: e.deltaY })}
            onContextMenu={(e) => e.preventDefault()} />
        ) : <span style={{ color: "#8b93a3" }}>{t("rc2.connecting")}</span>}
      </div>
    </div>
  );
}
