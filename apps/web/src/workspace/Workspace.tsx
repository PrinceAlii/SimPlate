import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { errorMessages, remedyLabels, type AnnotationStep, type ChoiceKey, type CycleName, type PinRef } from "@simplate/domain";
import { CalibrationPanel, type PanelMode } from "../calibration/CalibrationPanel";
import { useCalibrationEditor, usePreviewSession } from "../calibration/session";
import type { CalibrationInputs } from "../calibration/inputs";
import { storageFailure } from "../offline/errors";
import { chartReadiness, flightChartHashes } from "../offline/readiness";
import { freeBytes, readStorageInfo } from "../offline/quota";
import type { OfflineView } from "../offline/useOffline";
import { useAnnotations } from "../annotations/controller";
import { exportErrorMessage } from "../flight/importErrors";
import { filenameSuggestsSlot, suggestSlotForFilename } from "../flight/linking";
import { downloadText } from "../ui/download";
import { t, type StringKey } from "../i18n/strings";
import type { Services } from "../services";
import type { FlightDoc, Phase, StoredFlight } from "../flight/types";
import {
  MAX_MAP_FRACTION,
  MIN_MAP_FRACTION,
  type WorkspaceLayout,
} from "../storage/deviceStore";
import { ImportError, chartIdFor, displayName, type LibraryItem } from "../storage/libraryStore";
import type { Appearance } from "../ui/appearance";
import { Icon } from "../ui/Icon";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { ChartStrip, type ChartItem, type SlotItem, type StripItem } from "./ChartStrip";
import { FlightDetailsDialog } from "./FlightDetailsDialog";
import { Header } from "./Header";
import { LibraryDialog } from "./LibraryDialog";
import { MapPane } from "./MapPane";
import { plotRoute } from "../map/geo";
import { useBasemap } from "../map/useBasemap";
import { LostBanner } from "./OfflineBits";
import { StorageDialog } from "./StorageDialog";
import { PhaseStrip } from "./PhaseStrip";
import { ReaderPane } from "./ReaderPane";
import { ShortcutsDialog } from "./ShortcutsDialog";

export interface WorkspaceInitial {
  stored: StoredFlight;
  layout: WorkspaceLayout;
  library: LibraryItem[];
  deviceId: string;
  annotationSteps: AnnotationStep[];
  /** A status to show when the flight opens, for example what an import skipped. */
  notice?: string;
}

interface WorkspaceProps {
  services: Services;
  initial: WorkspaceInitial;
  appearance: Appearance;
  onAppearance: (next: Appearance) => void;
  onExit: () => void;
  offline: OfflineView;
}

interface Notice {
  message: string;
  /** `error` is announced at once and marked. `info` is a plain status. */
  tone?: "error" | "info";
  action?: { label: string; run: () => void };
}

type Dialog = "library" | "shortcuts" | "details" | "find" | "storage" | null;

const AUTO_MAP_FRACTION_WITH_PLATE = 0.3;
const AUTO_MAP_FRACTION_WITHOUT_PLATE = 0.42;
const SPLIT_STEP = 0.02;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  if (target instanceof HTMLInputElement) return !["radio", "checkbox", "button", "submit", "range", "file"].includes(target.type);
  return false;
}

export function Workspace({ services, initial, appearance, onAppearance, onExit, offline }: WorkspaceProps) {
  const { engine, flights, device, library: libraryStore } = services;
  const [stored, setStored] = useState(initial.stored);
  const storedRef = useRef(stored);
  const [library, setLibrary] = useState(initial.library);
  const [layout, setLayout] = useState(initial.layout);
  const [focusMode, setFocusMode] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<Notice | null>(initial.notice ? { message: initial.notice, tone: "info" } : null);
  const [findSlot, setFindSlot] = useState<PinRef | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  /** Bumped when a file is restored for the open plate, so the viewer loads it again. */
  const [assetEpoch, setAssetEpoch] = useState(0);

  // ---- calibration ----
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [calibrations, setCalibrations] = useState<CalibrationInputs[]>([]);
  const [calibrationRevision, setCalibrationRevision] = useState(0);
  const [confirmClose, setConfirmClose] = useState(false);

  const viewerRef = useRef<HTMLDivElement | null>(null);
  const panesRef = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingImport = useRef<{ expectedSha256?: string; slot?: PinRef }>({});
  const layoutSaved = useRef(false);

  const flight = stored.flight;
  const phase = flight.phase;
  // The map draws only what the route holds, so it is read again when the route changes.
  const plot = useMemo(() => plotRoute(flight), [flight.route]);
  const basemap = useBasemap(flight.flightId, plot);
  const phaseLabel = t(`phase.${phase}` as StringKey);

  // A full store offers to free space. Any other failure says storage is blocked. Readiness is measured again either way.
  const refreshOffline = offline.refresh;
  const reportStorageFailure = useCallback(
    (error: unknown) => {
      const failure = storageFailure(error);
      setNotice({
        message: failure.message,
        tone: "error",
        ...(failure.quota ? { action: { label: remedyLabels.free_storage, run: () => setDialog("storage") } } : {}),
      });
      void refreshOffline();
    },
    [refreshOffline],
  );

  // ---- flight changes ----
  const change = useCallback(
    (fn: (f: FlightDoc) => FlightDoc) => {
      const next = fn(storedRef.current.flight);
      if (next === storedRef.current.flight) return;
      const nextStored: StoredFlight = { flight: next, updatedAt: new Date().toISOString() };
      storedRef.current = nextStored;
      setStored(nextStored);
      flights.save(nextStored).catch((error: unknown) => reportStorageFailure(error));
    },
    [flights, reportStorageFailure],
  );

  const onAnnotationStorageError = useCallback((error: unknown) => reportStorageFailure(error), [reportStorageFailure]);
  const annotations = useAnnotations({
    flightId: flight.flightId,
    deviceId: initial.deviceId,
    initialSteps: initial.annotationSteps,
    store: services.annotations,
    onStorageError: onAnnotationStorageError,
  });

  // ---- layout persistence ----
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const layoutDirty = useRef(false);
  const flushLayout = useCallback(() => {
    if (!layoutDirty.current) return;
    layoutDirty.current = false;
    device.setLayout(flight.flightId, layoutRef.current).catch(() => undefined);
  }, [device, flight.flightId]);

  useEffect(() => {
    if (!layoutSaved.current) {
      layoutSaved.current = true;
      return;
    }
    layoutDirty.current = true;
    const timer = window.setTimeout(flushLayout, 200);
    return () => window.clearTimeout(timer);
  }, [layout, flushLayout]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushLayout();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flushLayout);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flushLayout);
      flushLayout();
    };
  }, [flushLayout]);

  // ---- derived chart strip ----
  const plate = flight.openPlate;
  const byChartId = useMemo(() => new Map(library.map((item) => [chartIdFor(item.sha256), item])), [library]);
  const openItem = plate?.assetSha256 ? library.find((i) => i.sha256 === plate.assetSha256) : plate ? byChartId.get(plate.chartId) : undefined;

  const openSha = openItem?.sha256;
  useEffect(() => {
    let cancelled = false;
    setCalibrations([]);
    if (openSha) {
      services.calibrations
        .listForAsset(openSha)
        .then((records) => {
          if (!cancelled) setCalibrations(records);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [openSha, calibrationRevision, services.calibrations]);

  const calibrationPage = plate?.page ?? 1;
  const editor = useCalibrationEditor({
    active: panel === "calibrate" && !!openItem,
    item: openItem,
    page: calibrationPage,
    library: libraryStore,
    store: services.calibrations,
    onSaved: () => setCalibrationRevision((n) => n + 1),
  });
  const previewSession = usePreviewSession({
    active: panel === "preview" && !!openItem,
    item: openItem,
    page: calibrationPage,
    library: libraryStore,
    store: services.calibrations,
    revision: calibrationRevision,
  });

  // Nothing is left half open when the plate goes away.
  useEffect(() => {
    if (!openItem) setPanel(null);
  }, [openItem]);

  const closePanel = () => {
    if (panel === "calibrate" && editor.dirty) setConfirmClose(true);
    else setPanel(null);
  };
  const switchMode = (mode: PanelMode) => {
    if (panel === "calibrate" && mode !== "calibrate" && editor.dirty) setConfirmClose(true);
    else setPanel(mode);
  };

  const stripItems: StripItem[] = useMemo(() => {
    const items: StripItem[] = [];
    for (const slot of engine.slotsForPhase(flight, phase)) {
      const key = `slot:${slot.phase}:${slot.slotLabel}`;
      const linked = slot.state === "linked" && slot.chartId !== undefined ? byChartId.get(slot.chartId) : undefined;
      if (slot.state === "linked") {
        const plateName = linked ? displayName(linked.name) : undefined;
        items.push({
          kind: "chart",
          key,
          label: slot.slotLabel,
          ...(plateName !== undefined && plateName !== slot.slotLabel ? { plateName } : {}),
          fullName: linked?.name ?? slot.slotLabel,
          open: !!linked && linked.sha256 === openItem?.sha256,
          pinned: true,
          available: !!linked,
          ...(linked ? { sha256: linked.sha256 } : {}),
        });
        continue;
      }
      const suggestedId = slot.suggestedChartIds[0];
      const suggested = slot.state === "suggested" && suggestedId !== undefined ? byChartId.get(suggestedId) : undefined;
      items.push({
        kind: "slot",
        key,
        ref: { phase: slot.phase, slotLabel: slot.slotLabel },
        label: slot.slotLabel,
        ...(suggested && suggestedId !== undefined ? { suggestion: { chartId: suggestedId, name: displayName(suggested.name) } } : {}),
      });
    }
    const shown = items.some((i) => i.kind === "chart" && i.sha256 === openItem?.sha256);
    if (openItem && !shown) {
      items.push({ kind: "chart", key: chartIdFor(openItem.sha256), label: displayName(openItem.name), fullName: openItem.name, open: true, pinned: false, available: true, sha256: openItem.sha256 });
    }
    return items;
  }, [engine, flight, phase, byChartId, openItem]);

  // Charts this flight depends on, judged by whether their bytes are stored. The library-wide view is in the dialog.
  const flightCharts = useMemo(() => {
    const missing = new Set(offline.readiness?.charts.missing.map((chart) => chart.sha256));
    const own = flightChartHashes(flight, library);
    return chartReadiness(own, new Set(own.filter((chart) => !missing.has(chart.sha256)).map((chart) => chart.sha256)));
  }, [flight, library, offline.readiness]);

  const openPlateFor = useCallback(
    (item: LibraryItem) => {
      change((f) => engine.openPlate(f, { chartId: chartIdFor(item.sha256), assetSha256: item.sha256, page: f.openPlate?.assetSha256 === item.sha256 ? f.openPlate.page : 1 }));
    },
    [change, engine],
  );

  const focusViewer = useCallback(() => {
    window.setTimeout(() => (viewerRef.current ?? panesRef.current?.querySelector<HTMLElement>("section button"))?.focus(), 0);
  }, []);

  // ---- import ----
  const requestImport = useCallback((expectedSha256?: string, slot?: PinRef) => {
    pendingImport.current = { ...(expectedSha256 ? { expectedSha256 } : {}), ...(slot ? { slot } : {}) };
    fileInput.current?.click();
  }, []);

  // Read when an import fails, without rebuilding the import callbacks on every plate change.
  const plateSha = useRef<string | undefined>(undefined);
  plateSha.current = plate?.assetSha256;

  const describeImportError = useCallback((error: unknown, expected?: string): Notice => {
    const retry = { label: expected ? remedyLabels.locate_pdf : remedyLabels.import_pdf, run: () => requestImport(expected, pendingImport.current.slot) };
    if (error instanceof ImportError) {
      switch (error.reason) {
        case "not_pdf":
          return { message: t("import.notPdf"), tone: "error", action: retry };
        case "unreadable":
          return { message: t("import.unreadable"), tone: "error", action: retry };
        case "encrypted":
          return { message: t("import.encrypted"), tone: "error", action: retry };
        case "hash_mismatch":
          return { message: errorMessages.asset_hash_mismatch, tone: "error", ...(expected !== undefined && expected === plateSha.current ? {} : { action: retry }) };
        case "storage_quota_exceeded":
          return { message: errorMessages.storage_quota_exceeded, tone: "error", action: { label: remedyLabels.free_storage, run: () => setDialog("storage") } };
        case "storage_unavailable":
          return { message: t("storage.unavailable"), tone: "error" };
      }
    }
    return { message: errorMessages.internal, tone: "error" };
  }, [requestImport]);

  const runImport = useCallback(
    async (file: File) => {
      const { expectedSha256, slot } = pendingImport.current;
      setNotice(null);
      setImporting(file.name);
      try {
        // The browser's estimate of free space stops a file that cannot fit before anything is written.
        const available = freeBytes(await readStorageInfo());
        const { item } = await libraryStore.importFile(file, services.inspect, {
          ...(expectedSha256 ? { expectedSha256 } : {}),
          ...(available !== undefined ? { availableBytes: available } : {}),
        });
        setLibrary(await libraryStore.list());
        setAssetEpoch((n) => n + 1);
        const chartId = chartIdFor(item.sha256);
        // A plate imported for a slot, or one the matcher supports, is suggested for that slot. The pilot confirms.
        change((f) => {
          const opened = engine.openPlate(f, { chartId, assetSha256: item.sha256, page: f.openPlate?.assetSha256 === item.sha256 ? f.openPlate.page : 1 });
          if (expectedSha256) return opened;
          const target = slot ?? suggestSlotForFilename(opened, item.name);
          return target ? engine.suggestSlot(opened, target, chartId) : opened;
        });
        setDialog(null);
        focusViewer();
      } catch (error) {
        setNotice(describeImportError(error, expectedSha256));
      } finally {
        setImporting(null);
        // Readiness follows what storage holds after the attempt, whether it worked or not.
        void refreshOffline();
      }
    },
    [libraryStore, services.inspect, change, engine, focusViewer, describeImportError, refreshOffline],
  );

  // ---- pins ----
  const pinned = !!plate && (flight.pins ?? []).some((p) => p.phase === phase && p.chartId === plate.chartId && p.linkState === "linked");
  const pinControl = {
    label: pinned ? t("reader.unpin", phaseLabel) : t("reader.pin", phaseLabel),
    pinned,
    onToggle: () => {
      if (!plate || !openItem) return;
      change((f) => (pinned ? engine.unpinChart(f, phase, plate.chartId) : engine.pinChart(f, { phase, chartId: plate.chartId, slotLabel: displayName(openItem.name) })));
    },
  };

  // ---- layout ----
  const sidePanel = panel !== null && !focusMode && !!openItem;
  const mapHidden = layout.mapHidden || focusMode || sidePanel;
  const showRail = layout.mapHidden && !focusMode && !sidePanel;
  const fraction = layout.mapFraction ?? (plate ? AUTO_MAP_FRACTION_WITH_PLATE : AUTO_MAP_FRACTION_WITHOUT_PLATE);
  const setFraction = (value: number) => setLayout((l) => ({ ...l, mapFraction: Math.min(MAX_MAP_FRACTION, Math.max(MIN_MAP_FRACTION, value)) }));

  const onSplitPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
    if (event.type === "pointermove" && !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = panesRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    setFraction((rect.right - event.clientX) / rect.width);
  };
  const onSplitKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") setFraction(fraction + SPLIT_STEP);
    else if (event.key === "ArrowRight") setFraction(fraction - SPLIT_STEP);
    else if (event.key === "Enter") setLayout((l) => ({ ...l, mapFraction: null }));
    else return;
    event.preventDefault();
  };

  // ---- keyboard: F6 pane cycle, focus reading, shortcut list ----
  const focusRegion = useCallback(
    (name: string) => {
      // The empty reader has no viewer, so its pane stands in for the region.
      const root = document.querySelector<HTMLElement>(name === "reader" ? '[data-region="reader"], [data-region="reader-pane"]' : `[data-region="${name}"]`);
      if (!root) return false;
      let target: HTMLElement | null;
      if (name === "phase") target = root.querySelector<HTMLElement>("input:checked");
      else if (name === "charts") target = root.querySelector<HTMLElement>('button[tabindex="0"]:not(:disabled)');
      else if (name === "reader") target = viewerRef.current ?? document.querySelector<HTMLElement>('[data-region="reader-pane"] button');
      else target = root;
      target?.focus();
      return !!target;
    },
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (event.key === "F6") {
        event.preventDefault();
        const order = focusMode ? ["reader"] : ["phase", "charts", "reader", ...(sidePanel ? ["panel"] : []), ...(mapHidden ? [] : ["map"])];
        const current = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-region]");
        const currentName = current?.dataset["region"] === "reader-pane" ? "reader" : current?.dataset["region"];
        const index = order.indexOf(currentName ?? "");
        const step = event.shiftKey ? -1 : 1;
        const next = order[(index < 0 ? (step > 0 ? 0 : order.length - 1) : index + step + order.length) % order.length];
        if (next) focusRegion(next);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
      if (event.key === "?") {
        event.preventDefault();
        setDialog("shortcuts");
      } else if (event.key === "F" && event.shiftKey) {
        event.preventDefault();
        setFocusMode((v) => !v);
      } else if (event.key === "Escape" && focusMode) {
        setFocusMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusMode, mapHidden, sidePanel, focusRegion]);

  const toggleFocus = useCallback(() => {
    setFocusMode((v) => !v);
    focusViewer();
  }, [focusViewer]);

  const paneStyle = { "--map-fraction": `${fraction * 100}%` } as CSSProperties;

  return (
    <div className={focusMode ? "workspace is-focus" : "workspace"}>
      <a className="skip-link" href="#plate" onClick={(e) => { e.preventDefault(); focusRegion("reader"); }}>
        {t("skip.plate")}
      </a>
      {!focusMode ? (
        <>
          <Header
            flight={flight}
            appearance={appearance}
            onAppearance={onAppearance}
            onFlights={onExit}
            onDetails={() => setDialog("details")}
            onShortcuts={() => setDialog("shortcuts")}
            offline={offline}
            flightCharts={flightCharts}
            onOffline={() => setDialog("storage")}
            basemap={basemap}
          />
          <PhaseStrip phase={phase} onChange={(p: Phase) => change((f) => engine.setPhase(f, p))} />
        </>
      ) : null}

      {importing !== null ? (
        <Banner>
          <p>{t("import.importing", importing)}</p>
        </Banner>
      ) : null}
      {offline.readiness?.lost ? <LostBanner lost={offline.readiness.lost} onDismiss={() => void offline.acknowledge()} /> : null}
      {notice ? (
        <Banner
          tone={notice.tone === "info" ? "info" : "error"}
          actions={
            <>
              {notice.action ? (
                <Button size="sm" onClick={notice.action.run}>
                  {notice.action.label}
                </Button>
              ) : null}
              <Button size="sm" onClick={() => setNotice(null)}>
                {t("common.dismiss")}
              </Button>
            </>
          }
        >
          <p>{notice.message}</p>
        </Banner>
      ) : null}

      <main id="plate" ref={panesRef} className={["panes", mapHidden ? "is-single" : "", showRail ? "has-rail" : "", sidePanel ? "has-panel" : "", plate ? "has-plate" : ""].filter(Boolean).join(" ")} style={paneStyle}>
        <ReaderPane
          flightId={flight.flightId}
          plate={plate}
          item={openItem}
          epoch={assetEpoch}
          libraryCount={library.length}
          library={libraryStore}
          device={device}
          viewerRef={viewerRef}
          onPageChange={(page) => change((f) => engine.setOpenPage(f, page))}
          onImport={() => requestImport()}
          onLocate={(sha) => requestImport(sha)}
          onOpenLibrary={() => setDialog("library")}
          pin={pinControl}
          focusMode={focusMode}
          onToggleFocus={toggleFocus}
          annotations={annotations}
          calibrations={calibrations}
          calibration={panel === "calibrate" ? editor.overlay : null}
          preview={panel === "preview" ? previewSession.overlay : null}
          calibrationOpen={panel !== null}
          onToggleCalibration={() => (panel === null ? setPanel("calibrate") : closePanel())}
        />
        {sidePanel ? (
          <CalibrationPanel mode={panel} onMode={switchMode} page={calibrationPage} editor={editor} preview={previewSession} onClose={closePanel} />
        ) : null}
        {!mapHidden ? (
          <>
            <div
              className="splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("map.resize")}
              aria-valuemin={Math.round(MIN_MAP_FRACTION * 100)}
              aria-valuemax={Math.round(MAX_MAP_FRACTION * 100)}
              aria-valuenow={Math.round(fraction * 100)}
              tabIndex={0}
              onPointerDown={onSplitPointer}
              onPointerMove={onSplitPointer}
              onKeyDown={onSplitKey}
              onDoubleClick={() => setLayout((l) => ({ ...l, mapFraction: null }))}
            />
            <MapPane flight={flight} plot={plot} basemap={basemap} onHide={() => setLayout((l) => ({ ...l, mapHidden: true }))} />
          </>
        ) : null}
        {showRail ? (
          <button type="button" className="map-tab" onClick={() => setLayout((l) => ({ ...l, mapHidden: false }))}>
            <Icon name="panelRight" />
            <span>{t("map.show")}</span>
          </button>
        ) : null}
      </main>

      {!focusMode ? (
        <ChartStrip
          phaseLabel={phaseLabel}
          items={stripItems}
          onOpen={(item: ChartItem) => {
            const found = item.sha256 ? library.find((i) => i.sha256 === item.sha256) : undefined;
            if (found) openPlateFor(found);
          }}
          onFind={(slot: SlotItem) => {
            setFindSlot(slot.ref);
            setDialog("find");
          }}
          onImportFor={(slot: SlotItem) => requestImport(undefined, slot.ref)}
          onConfirm={(slot: SlotItem) => {
            const chartId = slot.suggestion?.chartId;
            const found = chartId ? byChartId.get(chartId) : undefined;
            if (!chartId || !found) return;
            change((f) => engine.confirmSlot(f, slot.ref, chartId));
            openPlateFor(found);
            focusViewer();
          }}
          onLibrary={() => setDialog("library")}
          onImport={() => requestImport()}
        />
      ) : null}

      {dialog === "library" ? (
        <LibraryDialog
          items={library}
          onOpen={(item) => {
            openPlateFor(item);
            setDialog(null);
            focusViewer();
          }}
          onImport={() => requestImport()}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "find" && findSlot ? (
        <LibraryDialog
          items={library}
          linkTo={{ label: findSlot.slotLabel, suggests: (item) => filenameSuggestsSlot(flight, findSlot, item.name) }}
          onOpen={(item) => {
            // Choosing a plate for a named slot is the pilot's confirmation.
            change((f) => engine.confirmSlot(f, findSlot, chartIdFor(item.sha256)));
            openPlateFor(item);
            setDialog(null);
            focusViewer();
          }}
          onImport={() => requestImport(undefined, findSlot)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "details" ? (
        <FlightDetailsDialog
          flight={flight}
          onChoice={(key: ChoiceKey, value: string) => change((f) => {
            const result = engine.setChoice(f, key, value, { at: new Date().toISOString(), deviceId: initial.deviceId });
            return result.ok ? result.flight : f;
          })}
          onRestore={(key: ChoiceKey, rev: number) => change((f) => {
            const result = engine.restoreChoice(f, key, rev, { at: new Date().toISOString(), deviceId: initial.deviceId });
            return result.ok ? result.flight : f;
          })}
          onCycle={(name: CycleName, value) => change((f) => engine.setCycle(f, name, value))}
          onNotes={(notes) => change((f) => engine.setNotes(f, notes))}
          onExport={() => {
            const result = engine.exportPln(flight);
            if (!result.ok) return { ok: false, message: exportErrorMessage(result.errors) };
            downloadText(`${flight.route.departure}-${flight.route.destination}.pln`, result.pln, "application/xml");
            return { ok: true };
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {confirmClose ? (
        <ConfirmDialog
          title={t("calibration.discardTitle")}
          body={t("calibration.discardBody")}
          confirmLabel={t("calibration.discard")}
          cancelLabel={t("calibration.keepEditing")}
          onCancel={() => setConfirmClose(false)}
          onConfirm={() => {
            setConfirmClose(false);
            setPanel(null);
          }}
        />
      ) : null}
      {dialog === "shortcuts" ? <ShortcutsDialog onClose={() => setDialog(null)} /> : null}
      {dialog === "storage" ? (
        <StorageDialog
          offline={offline}
          library={library}
          flightCharts={flightCharts}
          basemap={basemap}
          hasPositions={plot.line.length > 0}
          updateAllowed={false}
          onLocate={(sha256) => requestImport(sha256)}
          onRemove={async (item) => {
            await offline.remove(item);
            setLibrary(await libraryStore.list());
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}

      <input
        ref={fileInput}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        data-testid="pdf-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void runImport(file);
        }}
      />
    </div>
  );
}

