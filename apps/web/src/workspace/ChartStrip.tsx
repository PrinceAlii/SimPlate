import { useRef, useState, type KeyboardEvent } from "react";
import { errorMessages } from "@simplate/domain";
import type { PinRef } from "@simplate/domain";
import { t } from "../i18n/strings";
import { Icon } from "../ui/Icon";

export interface ChartItem {
  kind: "chart";
  key: string;
  label: string;
  /** The plate's own name, when it differs from the slot label. */
  plateName?: string;
  fullName: string;
  open: boolean;
  pinned: boolean;
  available: boolean;
  sha256?: string;
}

/** A named slot with no confirmed plate. `suggestion` is a plate the pilot has not confirmed. */
export interface SlotItem {
  kind: "slot";
  key: string;
  ref: PinRef;
  label: string;
  suggestion?: { chartId: string; name: string };
}

export type StripItem = ChartItem | SlotItem;

interface ChartStripProps {
  phaseLabel: string;
  items: StripItem[];
  onOpen: (item: ChartItem) => void;
  onFind: (slot: SlotItem) => void;
  onImportFor: (slot: SlotItem) => void;
  onConfirm: (slot: SlotItem) => void;
  onLibrary: () => void;
  onImport: () => void;
}

/** Toolbar with one tab stop. Left and Right arrows move between charts, slot actions and the strip actions. */
export function ChartStrip({ phaseLabel, items, onOpen, onFind, onImportFor, onConfirm, onLibrary, onImport }: ChartStripProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string | null>(null);

  const ids: string[] = [];
  for (const item of items) {
    if (item.kind === "chart") {
      if (item.available) ids.push(item.key);
    } else {
      if (item.suggestion) ids.push(`${item.key}:confirm`);
      ids.push(`${item.key}:find`, `${item.key}:import`);
    }
  }
  ids.push("library", "import");
  const tabStop = active !== null && ids.includes(active) ? active : ids[0];
  const stop = (id: string) => ({ tabIndex: id === tabStop ? 0 : -1, onFocus: () => setActive(id) });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return (
    <div ref={ref} className="chart-strip" data-region="charts" role="toolbar" aria-label={t("strip.label")} onKeyDown={onKeyDown}>
      <div className="chart-list">
        {items.length === 0 ? <p className="strip-status">{t("strip.empty", phaseLabel)}</p> : null}
        {items.map((item) =>
          item.kind === "chart" ? (
            <button
              key={item.key}
              type="button"
              className="chart-item"
              aria-current={item.open ? "true" : undefined}
              disabled={!item.available}
              title={item.available ? item.fullName : errorMessages.asset_missing}
              {...stop(item.key)}
              onClick={() => onOpen(item)}
            >
              <span className="chart-name">{item.label}</span>
              {item.plateName ? <span className="chart-note">{item.plateName}</span> : null}
              {!item.pinned ? <span className="chart-note">{t("strip.notPinned")}</span> : null}
            </button>
          ) : (
            <div key={item.key} className="chart-slot" role="group" aria-label={item.label}>
              <span className="chart-name" title={item.label}>{item.label}</span>
              <span className="chart-note">{item.suggestion ? t("strip.suggested", item.suggestion.name) : t("strip.noPlate")}</span>
              {item.suggestion ? (
                <button type="button" className="slot-action slot-confirm" aria-label={t("strip.useNamed", item.suggestion.name, item.label)} {...stop(`${item.key}:confirm`)} onClick={() => onConfirm(item)}>
                  {t("strip.use")}
                </button>
              ) : null}
              <button type="button" className="slot-action" aria-label={t("strip.findNamed", item.label)} {...stop(`${item.key}:find`)} onClick={() => onFind(item)}>
                {t("strip.find")}
              </button>
              <button type="button" className="slot-action" aria-label={t("strip.importNamed", item.label)} {...stop(`${item.key}:import`)} onClick={() => onImportFor(item)}>
                {t("strip.importShort")}
              </button>
            </div>
          ),
        )}
      </div>
      <div className="chart-actions">
        <button type="button" className="text-button" {...stop("library")} onClick={onLibrary}>
          <Icon name="list" />
          <span>{t("strip.library")}</span>
        </button>
        <button type="button" className="text-button" {...stop("import")} onClick={onImport}>
          <Icon name="upload" />
          <span>{t("strip.import")}</span>
        </button>
      </div>
    </div>
  );
}
