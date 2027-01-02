import { t, type StringKey } from "../i18n/strings";
import { APPEARANCES, type Appearance } from "./appearance";

export function AppearanceControl({ value, onChange }: { value: Appearance; onChange: (next: Appearance) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={t("appearance.label")}>
      {APPEARANCES.map((option) => (
        <label key={option} className={value === option ? "segment is-selected" : "segment"}>
          <input type="radio" name="appearance" value={option} checked={value === option} onChange={() => onChange(option)} />
          <span>{t(`appearance.${option}` as StringKey)}</span>
        </label>
      ))}
    </div>
  );
}
