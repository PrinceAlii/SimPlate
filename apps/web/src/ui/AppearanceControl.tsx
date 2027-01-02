import { t, type StringKey } from "../i18n/strings";
import { APPEARANCES, type Appearance } from "./appearance";
import { SegmentedControl } from "./SegmentedControl";

export function AppearanceControl({ value, onChange }: { value: Appearance; onChange: (next: Appearance) => void }) {
  const options = APPEARANCES.map((option) => ({ value: option, label: t(`appearance.${option}` as StringKey) }));
  return <SegmentedControl name="appearance" size="sm" label={t("appearance.label")} value={value} options={options} onChange={onChange} />;
}
