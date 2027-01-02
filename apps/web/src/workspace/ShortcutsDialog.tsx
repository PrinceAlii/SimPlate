import { t, type StringKey } from "../i18n/strings";
import { Modal } from "../ui/Modal";

const WORKSPACE: [string[], StringKey][] = [
  [["F6"], "shortcuts.nextPane"],
  [["Shift", "F6"], "shortcuts.prevPane"],
  [["Shift", "F"], "shortcuts.focus"],
  [["←", "→"], "shortcuts.phase"],
  [["←", "→"], "shortcuts.chart"],
  [["←", "→"], "shortcuts.resize"],
];

const PLATE: [string[], StringKey][] = [
  [["PgUp", "PgDn"], "shortcuts.pageNav"],
  [["+", "−"], "shortcuts.zoom"],
  [["0"], "shortcuts.fitPage"],
  [["W"], "shortcuts.fitWidth"],
  [["R"], "shortcuts.rotate"],
  [["Shift", "R"], "shortcuts.rotateBack"],
  [["↑", "↓", "←", "→"], "shortcuts.pan"],
];

const PLACEMENT: [string[], StringKey][] = [
  [["↑", "↓", "←", "→"], "shortcuts.cursorMove"],
  [["Shift", "↑", "↓", "←", "→"], "shortcuts.cursorFine"],
  [["Enter"], "shortcuts.cursorPlace"],
  [["Shift", "Enter"], "shortcuts.cursorFinish"],
  [["Esc"], "shortcuts.cursorCancel"],
];

function Group({ title, rows }: { title: string; rows: [string[], StringKey][] }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl className="shortcut-list">
        {rows.map(([keys, label]) => (
          <div key={label}>
            <dt>
              {keys.map((k, i) => (
                <kbd key={i}>{k}</kbd>
              ))}
            </dt>
            <dd>{t(label)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={t("shortcuts.title")} onClose={onClose}>
      <Group title={t("shortcuts.workspace")} rows={WORKSPACE} />
      <Group title={t("shortcuts.plate")} rows={PLATE} />
      <Group title={t("shortcuts.placement")} rows={PLACEMENT} />
    </Modal>
  );
}
