import { useState, type CSSProperties } from "react";
import { t } from "../i18n/strings";
import { Icon } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import type { AnnotationController } from "./controller";
import { COLORS, TOOLS, WIDTHS, type ActiveTool } from "./tools";
import type { AnnotationScope } from "@simplate/domain";

interface ToolbarProps {
  controller: AnnotationController;
  scope: AnnotationScope;
  tool: ActiveTool;
  onTool: (tool: ActiveTool) => void;
  color: string;
  onColor: (color: string) => void;
  width: number;
  onWidth: (width: number) => void;
}

const USES_WIDTH: readonly ActiveTool[] = ["pen", "line", "arrow", "circle", "rect"];
const USES_COLOR: readonly ActiveTool[] = ["pen", "highlight", "line", "arrow", "circle", "rect", "label", "pin"];

export function AnnotationToolbar({ controller, scope, tool, onTool, color, onColor, width, onWidth }: ToolbarProps) {
  const [setsOpen, setSetsOpen] = useState(false);
  const visible = controller.state.annotationsVisible;
  return (
    <>
    <div className="toolbar markup-toolbar" role="toolbar" aria-label={t("markup.tools")}>
      <div className="tool-group" role="group" aria-label={t("markup.toolGroup")}>
        {TOOLS.map((entry) => (
          <button
            key={entry.tool}
            type="button"
            className="icon-button"
            aria-label={t(entry.label)}
            title={t(entry.label)}
            aria-pressed={tool === entry.tool}
            onClick={() => onTool(entry.tool)}
          >
            <Icon name={entry.icon} />
          </button>
        ))}
      </div>
      <div className="tool-group" role="group" aria-label={t("markup.colorGroup")}>
        {COLORS.map((entry) => (
          <button
            key={entry.value}
            type="button"
            className="swatch"
            style={{ "--swatch": entry.value } as CSSProperties}
            aria-label={t(entry.label)}
            title={t(entry.label)}
            aria-pressed={color.toLowerCase() === entry.value}
            disabled={!USES_COLOR.includes(tool)}
            onClick={() => onColor(entry.value)}
          />
        ))}
        <label className="inline-field">
          <span>{t("markup.width")}</span>
          <select value={String(width)} disabled={!USES_WIDTH.includes(tool)} onChange={(event) => onWidth(Number(event.target.value))}>
            {WIDTHS.map((entry) => (
              <option key={entry.value} value={String(entry.value)}>
                {t(entry.label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="tool-group">
        <button type="button" className="text-button" disabled={!controller.canUndo(scope)} onClick={() => controller.undo(scope)}>
          <Icon name="undo" />
          <span>{t("markup.undo")}</span>
        </button>
        <button type="button" className="text-button" disabled={!controller.canRedo(scope)} onClick={() => controller.redo(scope)}>
          <Icon name="redo" />
          <span>{t("markup.redo")}</span>
        </button>
        <button type="button" className="text-button" aria-pressed={!visible} onClick={() => controller.setAllVisible(!visible)}>
          <Icon name={visible ? "eyeOff" : "eye"} />
          <span>{visible ? t("markup.hide") : t("markup.show")}</span>
        </button>
        <button type="button" className="text-button" onClick={() => setSetsOpen(true)}>
          <Icon name="layers" />
          <span>{t("markup.sets")}</span>
        </button>
      </div>
    </div>
    {setsOpen ? <SetsDialog controller={controller} onClose={() => setSetsOpen(false)} /> : null}
    </>
  );
}

function SetsDialog({ controller, onClose }: { controller: AnnotationController; onClose: () => void }) {
  const sets = [...controller.state.sets.values()];
  // The default set exists before the first mark, so it is listed and can be hidden.
  const listed = sets.some((set) => set.id === controller.activeSetId)
    ? sets
    : [{ id: controller.activeSetId, name: null, visible: true }, ...sets];
  return (
    <Modal
      title={t("markup.setsTitle")}
      onClose={onClose}
      footer={
        <button type="button" className="button" onClick={() => controller.newSet(t("markup.setNumbered", listed.length + 1))}>
          {t("markup.newSet")}
        </button>
      }
    >
      <ul className="set-list">
        {listed.map((set, index) => {
          const name = set.name ?? t(index === 0 ? "markup.setMain" : "markup.setNumbered", index + 1);
          return (
            <li key={set.id} className="set-row">
              <label className="set-visible">
                <input type="checkbox" checked={set.visible} onChange={(event) => controller.setVisible(set.id, event.target.checked)} />
                <span>{t("markup.setVisible")}</span>
              </label>
              <input
                className="set-name"
                type="text"
                aria-label={t("markup.setName")}
                defaultValue={name}
                maxLength={40}
                onBlur={(event) => controller.renameSet(set.id, event.target.value)}
              />
              <label className="set-active">
                <input type="radio" name="active-set" checked={controller.activeSetId === set.id} onChange={() => controller.setActiveSet(set.id)} />
                <span>{t("markup.setDraw")}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
