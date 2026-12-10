import { MousePointer2, X } from "lucide-react";
import { toast } from "../../shared/ui";
import { S, saveCfg, set, st } from "../state";

export function MonitorPanel() {
  const s = S.use((x) => x.cfg!.settings);
  const sel = S.use((x) => x.sel);
  const up = (k: string, v: unknown) => saveCfg({ settings: { ...st().cfg!.settings, [k]: v } });
  return (
    <>
      <div className="card">
        <h4>Wall</h4>
        <div className="muted small">Shows {sel.length ? "the selected" : "all online"} students' screens. Double-click a screen to take control.</div>
        <label className="field">Screens per page
          <select className="input" value={s.monCount ?? 4} onChange={(e) => up("monCount", +e.target.value)}>
            {[1, 4, 9, 16].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={!!s.monCycle} onChange={(e) => up("monCycle", e.target.checked)} />Rotate pages automatically</label>
        <label className="field">Rotate every (seconds, 3-120)
          <input className="input" type="number" min={3} max={120} value={s.monInterval ?? 10} onChange={(e) => up("monInterval", Math.min(120, Math.max(3, +e.target.value)))} />
        </label>
      </div>
      <div className="row">
        <button className="btn grow" onClick={() => (sel[0] ? set({ control: sel[0] }) : toast("Select a screen first", true))}><MousePointer2 size={15} />Remote control</button>
        <button className="btn ghost" onClick={() => set({ panel: "functions" })}><X size={15} />Close</button>
      </div>
    </>
  );
}
