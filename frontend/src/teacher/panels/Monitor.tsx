import { MousePointer2, X } from "lucide-react";
import { toast } from "../../shared/ui";
import { S, saveCfg, set, st } from "../state";
import { t } from "../../shared/i18n";

export function MonitorPanel() {
  const s = S.use((x) => x.cfg!.settings);
  const sel = S.use((x) => x.sel);
  const up = (k: string, v: unknown) => saveCfg({ settings: { ...st().cfg!.settings, [k]: v } });
  return (
    <>
      <div className="card">
        <h4>{t("mon.wall")}</h4>
        <div className="muted small">{sel.length ? t("mon.hintSel") : t("mon.hintAll")}</div>
        <label className="field">{t("mon.perPage")}
          <select className="input" value={s.monCount ?? 4} onChange={(e) => up("monCount", +e.target.value)}>
            {[1, 4, 9, 16].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={!!s.monCycle} onChange={(e) => up("monCycle", e.target.checked)} />{t("mon.rotate")}</label>
        <label className="field">{t("mon.every")}
          <input className="input" type="number" min={3} max={120} value={s.monInterval ?? 10} onChange={(e) => up("monInterval", Math.min(120, Math.max(3, +e.target.value)))} />
        </label>
      </div>
      <div className="row">
        <button className="btn grow" onClick={() => (sel[0] ? set({ control: sel[0] }) : toast(t("mon.selScreen"), true))}><MousePointer2 size={15} />{t("st.ctxRemote")}</button>
        <button className="btn ghost" onClick={() => set({ panel: "functions" })}><X size={15} />{t("common.close")}</button>
      </div>
    </>
  );
}
