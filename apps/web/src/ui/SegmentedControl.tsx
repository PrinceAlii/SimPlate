import { cx } from "./cx";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface SegmentedControlProps<T extends string> {
  /** Radio group name. Unique among the controls on screen. */
  name: string;
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (next: T) => void;
  /** One of `label` and `labelledBy` names the group. */
  label?: string;
  labelledBy?: string;
  size?: "md" | "sm";
}

/** One choice among a few short options. Native radios give one tab stop and arrow-key movement. */
export function SegmentedControl<T extends string>({ name, value, options, onChange, label, labelledBy, size = "md" }: SegmentedControlProps<T>) {
  return (
    <div className={cx("segmented", size === "sm" && "segmented-sm")} role="radiogroup" aria-label={label} aria-labelledby={labelledBy}>
      {options.map((option) => (
        <label key={option.value} className={cx("segment", value === option.value && "is-selected")}>
          <input type="radio" name={name} value={option.value} checked={value === option.value} disabled={option.disabled} onChange={() => onChange(option.value)} />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
