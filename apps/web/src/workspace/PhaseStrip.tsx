import { t, type StringKey } from "../i18n/strings";
import { PHASES, type Phase } from "../flight/types";

/** One phase is active at a time. Native radio inputs give arrow-key movement and a single tab stop. */
export function PhaseStrip({ phase, onChange }: { phase: Phase; onChange: (phase: Phase) => void }) {
  return (
    <nav className="phase-strip" data-region="phase" aria-label={t("phase.label")}>
      <div className="phase-list" role="radiogroup" aria-label={t("phase.label")}>
        {PHASES.map((p) => (
          <label key={p} className={p === phase ? "phase is-selected" : "phase"}>
            <input type="radio" name="phase" value={p} checked={p === phase} onChange={() => onChange(p)} />
            <span>{t(`phase.${p}` as StringKey)}</span>
          </label>
        ))}
      </div>
    </nav>
  );
}
