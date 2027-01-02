import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { errorMessages, remedyLabels } from "@simplate/domain";
import { t } from "../i18n/strings";
import { fromDisplay } from "../annotations/geometry";
import { AnnotationLayer, type AnnotationLayerHandle } from "../annotations/AnnotationLayer";
import { AnnotationToolbar } from "../annotations/AnnotationToolbar";
import type { AnnotationController } from "../annotations/controller";
import { DEFAULT_HIGHLIGHT_COLOR, DEFAULT_PEN_COLOR, type ActiveTool } from "../annotations/tools";
import { CalibrationLayer } from "../calibration/CalibrationLayer";
import type { CalibrationInputs } from "../calibration/inputs";
import type { CalibrationOverlay, PreviewOverlay } from "../calibration/overlay";
import { pageCalibrationStatus } from "../calibration/status";
import { Icon } from "../ui/Icon";
import { PlacementCursor } from "./PlacementCursor";
import { cursorPercent, cursorPixel, cursorToPage, isCursorKey, moveCursor, type Cursor } from "./placement";
import type { DeviceStore } from "../storage/deviceStore";
import { displayName, type LibraryItem, type LibraryStore } from "../storage/libraryStore";
import { isRenderCancelled, openPdf, type OpenedPdf, type PDFDocumentProxy, type PDFPageProxy } from "./pdfEngine";
import {
  DEFAULT_VIEWPORT,
  centerFromScroll,
  clampPage,
  clampScale,
  effectiveScale,
  outputScale,
  rotate,
  scrollFromCenter,
  stepZoom,
  type SavedViewport,
  type Size,
  type ZoomMode,
} from "./viewport";

const STAGE_PADDING = 16;

export interface PlateViewerProps {
  flightId: string;
  item: LibraryItem;
  /** Page stored in the flight, used when this device has no saved view for the plate. */
  flightPage: number;
  library: LibraryStore;
  device: DeviceStore;
  viewerRef: RefObject<HTMLDivElement | null>;
  onPageChange: (page: number) => void;
  onLocate: () => void;
  onOpenLibrary: () => void;
  pin: { label: string; pinned: boolean; onToggle: () => void };
  focusMode: boolean;
  onToggleFocus: () => void;
  annotations: AnnotationController;
  /** Saved calibrations for this file. The reader states the status of the page on screen. */
  calibrations: CalibrationInputs[];
  /** Set while the calibration editor is open. The page then stays put and a click or Enter places a point. */
  calibration: CalibrationOverlay | null;
  /** A typed position to draw, or null. */
  preview: PreviewOverlay | null;
  calibrationOpen: boolean;
  onToggleCalibration: () => void;
}

type Load =
  | { kind: "loading" }
  | { kind: "ready"; doc: PDFDocumentProxy }
  | { kind: "missing" }
  | { kind: "failed" };

export function PlateViewer(props: PlateViewerProps) {
  const { flightId, item, library, device, viewerRef, onPageChange } = props;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [view, setView] = useState<SavedViewport>({ ...DEFAULT_VIEWPORT, page: clampPage(props.flightPage, item.pageCount) });
  const [restored, setRestored] = useState(false);
  const [pageSize, setPageSize] = useState<Size | null>(null);
  const [container, setContainer] = useState<Size>({ width: 0, height: 0 });
  const [renderFailed, setRenderFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [markupOpen, setMarkupOpen] = useState(false);
  const [tool, setTool] = useState<ActiveTool>("read");
  const [penColor, setPenColor] = useState(DEFAULT_PEN_COLOR);
  const [highlightColor, setHighlightColor] = useState(DEFAULT_HIGHLIGHT_COLOR);
  const [penWidth, setPenWidth] = useState(3);
  const { annotations, calibration, preview } = props;
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const layerRef = useRef<AnnotationLayerHandle>(null);
  const pointerDown = useRef<{ x: number; y: number } | null>(null);

  const pageRef = useRef<PDFPageProxy | null>(null);
  const [pageObject, setPageObject] = useState<PDFPageProxy | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const centerRef = useRef({ cx: DEFAULT_VIEWPORT.cx, cy: DEFAULT_VIEWPORT.cy });
  const viewRef = useRef(view);
  viewRef.current = view;
  const saveTimer = useRef<number | undefined>(undefined);
  const describeId = useId();
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [panning, setPanning] = useState(false);

  // Open the document and the saved view for this plate on this device.
  useEffect(() => {
    let cancelled = false;
    let opened: OpenedPdf | undefined;
    setLoad({ kind: "loading" });
    setRestored(false);
    setPageSize(null);
    void (async () => {
      try {
        const bytes = await library.readBytes(item.sha256);
        if (cancelled) return;
        if (!bytes) {
          setLoad({ kind: "missing" });
          return;
        }
        const next = await openPdf(bytes);
        if (cancelled) {
          next.close();
          return;
        }
        opened = next;
        const doc = next.doc;
        const saved = await device.getViewport(flightId, item.sha256, doc.numPages);
        if (cancelled) return;
        const start: SavedViewport = saved ?? { ...DEFAULT_VIEWPORT, page: clampPage(props.flightPage, doc.numPages) };
        centerRef.current = { cx: start.cx, cy: start.cy };
        setView(start);
        setLoad({ kind: "ready", doc });
        setRestored(true);
        if (start.page !== props.flightPage) onPageChange(start.page);
      } catch {
        if (!cancelled) setLoad({ kind: "failed" });
      }
    })();
    return () => {
      cancelled = true;
      opened?.close();
    };
    // The plate identity decides what is loaded. The flight page only seeds a first view.
  }, [flightId, item.sha256, library, device]);

  const doc = load.kind === "ready" ? load.doc : null;
  const pageCount = doc?.numPages ?? item.pageCount;

  // Fetch the current page and its size at scale 1 in the current rotation.
  useEffect(() => {
    if (!doc || !restored) return;
    let cancelled = false;
    void doc.getPage(view.page).then(
      (page) => {
        if (cancelled) return;
        pageRef.current = page;
        setPageObject(page);
        const vp = page.getViewport({ scale: 1, rotation: (page.rotate + view.rotation) % 360 });
        setPageSize({ width: vp.width, height: vp.height });
      },
      () => {
        if (!cancelled) setRenderFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [doc, restored, view.page, view.rotation]);

  // Track the scroll area size.
  const scrollerRef = viewerRef;
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const measure = () => setContainer({ width: Math.max(0, el.clientWidth - STAGE_PADDING * 2), height: Math.max(0, el.clientHeight - STAGE_PADDING * 2) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollerRef, load.kind]);

  const scale = pageSize ? effectiveScale(view.zoom, container, pageSize) : 1;
  const cssWidth = pageSize ? Math.round(pageSize.width * scale) : 0;
  const cssHeight = pageSize ? Math.round(pageSize.height * scale) : 0;

  // Draw the page into an offscreen canvas, then swap it in so the old bitmap stays until the new one is ready.
  useEffect(() => {
    const page = pageObject;
    const visible = canvasRef.current;
    if (!page || !visible || !pageSize || cssWidth === 0 || container.width === 0) return;
    let cancelled = false;
    const out = outputScale(cssWidth, cssHeight, window.devicePixelRatio || 1);
    const viewport = page.getViewport({ scale: scale * out, rotation: (page.rotate + view.rotation) % 360 });
    const offscreen = document.createElement("canvas");
    offscreen.width = Math.max(1, Math.floor(viewport.width));
    offscreen.height = Math.max(1, Math.floor(viewport.height));
    const task = page.render({ canvas: offscreen, viewport });
    setBusy(true);
    task.promise.then(
      () => {
        if (cancelled) return;
        visible.width = offscreen.width;
        visible.height = offscreen.height;
        visible.getContext("2d")?.drawImage(offscreen, 0, 0);
        visible.dataset["rendered"] = `${page.pageNumber}:${view.rotation}:${cssWidth}`;
        setRenderFailed(false);
        setBusy(false);
      },
      (error: unknown) => {
        if (cancelled || isRenderCancelled(error)) return;
        setRenderFailed(true);
        setBusy(false);
      },
    );
    return () => {
      cancelled = true;
      task.cancel();
    };
  }, [pageObject, pageSize, cssWidth, cssHeight, scale, view.rotation, view.page, container.width]);

  // Keep the centre of the view fixed when the page size or zoom changes.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (!scroller || !sheet || !pageSize) return;
    scroller.scrollLeft = scrollFromCenter(centerRef.current.cx, scroller.clientWidth, sheet.offsetLeft, sheet.offsetWidth);
    scroller.scrollTop = scrollFromCenter(centerRef.current.cy, scroller.clientHeight, sheet.offsetTop, sheet.offsetHeight);
  }, [scrollerRef, pageSize, cssWidth, cssHeight, container.width, container.height]);

  const flushSave = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    if (!restored) return;
    const current = viewRef.current;
    void device.setViewport(flightId, item.sha256, { ...current, cx: centerRef.current.cx, cy: centerRef.current.cy }).catch(() => undefined);
  }, [device, flightId, item.sha256, restored]);

  const scheduleSave = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flushSave, 250);
  }, [flushSave]);

  useEffect(() => {
    if (restored) scheduleSave();
  }, [view, restored, scheduleSave]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flushSave);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flushSave);
      if (saveTimer.current !== undefined) flushSave();
    };
  }, [flushSave]);

  const onScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (!scroller || !sheet || !restored) return;
    centerRef.current = {
      cx: centerFromScroll(scroller.scrollLeft, scroller.clientWidth, sheet.offsetLeft, sheet.offsetWidth),
      cy: centerFromScroll(scroller.scrollTop, scroller.clientHeight, sheet.offsetTop, sheet.offsetHeight),
    };
    scheduleSave();
  }, [scrollerRef, restored, scheduleSave]);

  const announce = useCallback((page: number, zoomPercent: number) => {
    setAnnouncement(t("reader.announce", page, pageCount, zoomPercent));
  }, [pageCount]);

  const goToPage = useCallback(
    (page: number) => {
      const next = clampPage(page, pageCount);
      if (next === viewRef.current.page || calibration) return;
      centerRef.current = { cx: 0.5, cy: 0 };
      setView((v) => ({ ...v, page: next, cx: 0.5, cy: 0 }));
      onPageChange(next);
      announce(next, Math.round(scale * 100));
    },
    [pageCount, onPageChange, announce, scale, calibration],
  );

  const setZoom = useCallback(
    (zoom: ZoomMode) => {
      setView((v) => ({ ...v, zoom }));
      const next = pageSize ? effectiveScale(zoom, container, pageSize) : 1;
      announce(viewRef.current.page, Math.round(next * 100));
    },
    [announce, container, pageSize],
  );

  const zoomBy = useCallback(
    (direction: "in" | "out") => setZoom({ mode: "scale", scale: stepZoom(scale, direction) }),
    [scale, setZoom],
  );

  const rotateBy = useCallback(
    (direction: "left" | "right") => {
      centerRef.current = { cx: 0.5, cy: 0 };
      setView((v) => ({ ...v, rotation: rotate(v.rotation, direction), cx: 0.5, cy: 0 }));
    },
    [],
  );

  // Ctrl or Meta plus wheel (and trackpad pinch) zooms about the centre. Plain wheel scrolls natively.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || load.kind !== "ready") return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.01);
      setView((v) => {
        const base = pageSize ? effectiveScale(v.zoom, container, pageSize) : 1;
        return { ...v, zoom: { mode: "scale", scale: clampScale(Math.round(base * factor * 1000) / 1000) } };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [scrollerRef, load.kind, pageSize, container]);

  // ---- keyboard placement: arrows move a cursor on the sheet, Enter places at it ----
  const sheetSize = { width: cssWidth, height: cssHeight };
  const placing = !!calibration || (markupOpen && tool !== "read");

  // The cursor starts at the middle of what is on screen and is dropped when nothing can be placed.
  const startCursor = (): Cursor => ({ u: centerRef.current.cx, v: Math.min(1, Math.max(0, centerRef.current.cy)) });
  useEffect(() => {
    if (!placing) setCursor(null);
  }, [placing]);

  const revealCursor = (next: Cursor) => {
    const scroller = scrollerRef.current;
    const sheetEl = sheetRef.current;
    if (!scroller || !sheetEl) return;
    const { x, y } = cursorPixel(next, sheetSize);
    const margin = 32;
    const left = sheetEl.offsetLeft + x;
    const top = sheetEl.offsetTop + y;
    if (left < scroller.scrollLeft + margin) scroller.scrollLeft = left - margin;
    else if (left > scroller.scrollLeft + scroller.clientWidth - margin) scroller.scrollLeft = left - scroller.clientWidth + margin;
    if (top < scroller.scrollTop + margin) scroller.scrollTop = top - margin;
    else if (top > scroller.scrollTop + scroller.clientHeight - margin) scroller.scrollTop = top - scroller.clientHeight + margin;
  };

  const placeAtCursor = (at: Cursor) => {
    if (calibration) {
      setAnnouncement(calibration.onPlace(cursorToPage(at, view.rotation)));
      return;
    }
    const result = layerRef.current?.press(cursorPixel(at, sheetSize));
    if (result === "placed") setAnnouncement(t("placement.added"));
    else if (result === "started") setAnnouncement(t("placement.started"));
  };

  /** Returns true when the key was used for placement. */
  const handlePlacementKey = (event: ReactKeyboardEvent<HTMLDivElement>): boolean => {
    if (cssWidth === 0) return false;
    if (isCursorKey(event.key)) {
      event.preventDefault();
      const next = moveCursor(cursor ?? startCursor(), event.key, event.shiftKey, sheetSize);
      if (!next) return true;
      setCursor(next);
      revealCursor(next);
      layerRef.current?.move(cursorPixel(next, sheetSize));
      const [across, down] = cursorPercent(next);
      setAnnouncement(t("placement.moved", across, down));
      return true;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const at = cursor ?? startCursor();
      setCursor(at);
      if (event.shiftKey && event.key === "Enter" && layerRef.current?.finish()) {
        setAnnouncement(t("placement.added"));
        return true;
      }
      placeAtCursor(at);
      return true;
    }
    if (event.key === "Escape" && layerRef.current?.cancel()) {
      event.preventDefault();
      return true;
    }
    return false;
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && markupOpen) {
      const key = event.key.toLowerCase();
      if (key === "z" || key === "y") {
        event.preventDefault();
        if (key === "y" || event.shiftKey) annotations.redo(scope);
        else annotations.undo(scope);
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (placing && handlePlacementKey(event)) return;
    if (event.key === "Escape" && tool !== "read") {
      event.preventDefault();
      setTool("read");
      return;
    }
    let handled = true;
    switch (event.key) {
      case "PageDown":
        goToPage(view.page + 1);
        break;
      case "PageUp":
        goToPage(view.page - 1);
        break;
      case "+":
      case "=":
        zoomBy("in");
        break;
      case "-":
      case "_":
        zoomBy("out");
        break;
      case "0":
        setZoom({ mode: "fit-page" });
        break;
      case "w":
      case "W":
        setZoom({ mode: "fit-width" });
        break;
      case "r":
        rotateBy("right");
        break;
      case "R":
        rotateBy("left");
        break;
      default:
        handled = false;
    }
    if (handled) event.preventDefault();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointerDown.current = { x: event.clientX, y: event.clientY };
    const scroller = scrollerRef.current;
    if (!scroller || event.button !== 0 || event.pointerType === "touch") return;
    if (event.target instanceof Element && event.target.closest("button, a, input")) return;
    pan.current = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
    scroller.setPointerCapture(event.pointerId);
    setPanning(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current;
    const start = pan.current;
    if (!scroller || !start) return;
    scroller.scrollLeft = start.left - (event.clientX - start.x);
    scroller.scrollTop = start.top - (event.clientY - start.y);
  };
  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pan.current) return;
    pan.current = null;
    setPanning(false);
    if (scrollerRef.current?.hasPointerCapture(event.pointerId)) scrollerRef.current.releasePointerCapture(event.pointerId);
  };

  // A click that did not drag places a calibration point. A drag pans as usual.
  const onViewerClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const down = pointerDown.current;
    const sheetEl = sheetRef.current;
    if (!calibration || !down || !sheetEl || cssWidth === 0) return;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
    const rect = sheetEl.getBoundingClientRect();
    const u = (event.clientX - rect.left) / rect.width;
    const v = (event.clientY - rect.top) / rect.height;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    const [x, y] = fromDisplay([u, v], view.rotation);
    setAnnouncement(calibration.onPlace({ x, y }));
  };

  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const commitPage = () => {
    if (pageDraft !== null) {
      const parsed = Number.parseInt(pageDraft, 10);
      if (Number.isFinite(parsed)) goToPage(parsed);
      setPageDraft(null);
    }
  };

  const title = displayName(item.name);
  const scope = annotations.scopeFor(item.sha256, view.page);
  const noteCount = annotations.countForAsset(item.sha256);
  const sheet = { width: cssWidth, height: cssHeight, rotation: view.rotation, scale };
  const calibrationStatus = pageCalibrationStatus(props.calibrations, item.sha256, view.page);
  const statusText =
    calibrationStatus.state === "valid"
      ? t("calibration.status.valid", calibrationStatus.edition)
      : calibrationStatus.state === "needsReview"
        ? t("calibration.status.review", calibrationStatus.edition)
        : calibrationStatus.state === "recalibrate"
          ? t("calibration.status.recalibrate", calibrationStatus.edition)
          : t("reader.notCalibrated");
  const toolColor = tool === "highlight" ? highlightColor : penColor;
  const zoomPercent = Math.round(scale * 100);
  const ready = load.kind === "ready";

  return (
    <div className="plate">
      <div className="plate-head">
        <div className="plate-title">
          <h2 title={item.name}>{title}</h2>
          <span className="plate-meta">{t("reader.source")}</span>
          <span className={calibrationStatus.state === "needsReview" || calibrationStatus.state === "recalibrate" ? "plate-meta is-problem" : "plate-meta"}>{statusText}</span>
        </div>
        <div className="plate-actions">
          <button type="button" className="text-button" aria-pressed={markupOpen} disabled={!!calibration} onClick={() => {
            setMarkupOpen((open) => !open);
            setTool("read");
          }}>
            <Icon name="pen" />
            <span>{t("markup.open")}</span>
          </button>
          <button type="button" className="text-button" onClick={props.pin.onToggle}>
            <Icon name="pin" />
            <span>{props.pin.label}</span>
          </button>
          <button
            type="button"
            className="text-button"
            aria-pressed={props.calibrationOpen}
            onClick={() => {
              setMarkupOpen(false);
              setTool("read");
              props.onToggleCalibration();
            }}
          >
            <Icon name="target" />
            <span>{t("calibration.open")}</span>
          </button>
          <button type="button" className="text-button" onClick={props.onToggleFocus}>
            <Icon name={props.focusMode ? "collapse" : "expand"} />
            <span>{props.focusMode ? t("header.exitFocus") : t("header.focus")}</span>
          </button>
        </div>
      </div>

      {ready ? (
      <div className="toolbar" role="toolbar" aria-label={t("reader.tools")}>
        <div className="tool-group">
          <button type="button" className="icon-button" aria-label={t("reader.prev")} title={t("reader.prev")} disabled={!ready || !!calibration || view.page <= 1} onClick={() => goToPage(view.page - 1)}>
            <Icon name="chevronLeft" />
          </button>
          <label className="page-field">
            <span>{t("reader.page")}</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={pageCount}
              value={pageDraft ?? String(view.page)}
              disabled={!ready || !!calibration}
              onChange={(e) => setPageDraft(e.target.value)}
              onBlur={commitPage}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitPage();
                if (e.key === "Escape") setPageDraft(null);
              }}
            />
          </label>
          <span className="page-total">{t("reader.pageOf", pageCount)}</span>
          <button type="button" className="icon-button" aria-label={t("reader.next")} title={t("reader.next")} disabled={!ready || !!calibration || view.page >= pageCount} onClick={() => goToPage(view.page + 1)}>
            <Icon name="chevronRight" />
          </button>
        </div>
        <div className="tool-group">
          <button type="button" className="icon-button" aria-label={t("reader.zoomOut")} title={t("reader.zoomOut")} disabled={!ready} onClick={() => zoomBy("out")}>
            <Icon name="minus" />
          </button>
          <output className="zoom-value" aria-label={t("reader.zoomValue", zoomPercent)}>
            {t("reader.zoomValue", zoomPercent)}
          </output>
          <button type="button" className="icon-button" aria-label={t("reader.zoomIn")} title={t("reader.zoomIn")} disabled={!ready} onClick={() => zoomBy("in")}>
            <Icon name="plus" />
          </button>
          <button type="button" className="text-button" aria-pressed={view.zoom.mode === "fit-width"} disabled={!ready} onClick={() => setZoom({ mode: "fit-width" })}>
            {t("reader.fitWidth")}
          </button>
          <button type="button" className="text-button" aria-pressed={view.zoom.mode === "fit-page"} disabled={!ready} onClick={() => setZoom({ mode: "fit-page" })}>
            {t("reader.fitPage")}
          </button>
        </div>
        <div className="tool-group">
          <button type="button" className="icon-button" aria-label={t("reader.rotateLeft")} title={t("reader.rotateLeft")} disabled={!ready} onClick={() => rotateBy("left")}>
            <Icon name="rotateLeft" />
          </button>
          <button type="button" className="icon-button" aria-label={t("reader.rotateRight")} title={t("reader.rotateRight")} disabled={!ready} onClick={() => rotateBy("right")}>
            <Icon name="rotateRight" />
          </button>
        </div>
      </div>
      ) : null}
      {ready && markupOpen ? (
        <AnnotationToolbar
          controller={annotations}
          scope={scope}
          tool={tool}
          onTool={setTool}
          color={toolColor}
          onColor={tool === "highlight" ? setHighlightColor : setPenColor}
          width={penWidth}
          onWidth={setPenWidth}
        />
      ) : null}

      <div
        ref={viewerRef}
        className={panning ? "viewer is-panning" : "viewer"}
        data-region="reader"
        tabIndex={0}
        role="region"
        aria-label={t("reader.viewer")}
        aria-busy={busy || load.kind === "loading"}
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        aria-describedby={placing ? `${describeId}-placing` : undefined}
        onClick={onViewerClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
      >
        {load.kind === "loading" ? <p className="viewer-state">{t("reader.loading", title)}</p> : null}
        {load.kind === "missing" ? (
          <div className="viewer-state">
            <p>{errorMessages.asset_missing}</p>
            {noteCount > 0 ? <p>{t("markup.locateToView")}</p> : null}
            <button type="button" className="button" onClick={props.onLocate}>
              {remedyLabels.locate_pdf}
            </button>
          </div>
        ) : null}
        {load.kind === "failed" ? (
          <div className="viewer-state">
            <p>{t("reader.openFailed")}</p>
            <button type="button" className="button" onClick={props.onOpenLibrary}>
              {t("reader.openLibrary")}
            </button>
          </div>
        ) : null}
        {ready && renderFailed ? <p className="viewer-state">{t("reader.renderFailed")}</p> : null}
        {ready && pageSize ? (
          <div className="stage" style={{ padding: STAGE_PADDING }}>
            <div ref={sheetRef} className="sheet" style={{ width: cssWidth, height: cssHeight }}>
              <canvas
                ref={canvasRef}
                className="page-canvas"
                style={{ width: cssWidth, height: cssHeight }}
                role="img"
                aria-label={t("reader.pageImage", view.page, pageCount, title)}
              />
              <AnnotationLayer
                ref={layerRef}
                onTextClosed={() => viewerRef.current?.focus()}
                controller={annotations}
                scope={scope}
                sheet={sheet}
                tool={markupOpen ? tool : "read"}
                style={{ color: penColor, width: penWidth }}
                highlightColor={highlightColor}
              />
              <CalibrationLayer sheet={sheet} calibration={calibration} preview={preview?.page === view.page ? preview : null} />
              {placing && cursor ? <PlacementCursor cursor={cursor} width={cssWidth} height={cssHeight} /> : null}
            </div>
          </div>
        ) : null}
      </div>
      <p id={`${describeId}-placing`} className="sr-only">
        {t("placement.description")}
      </p>
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
}

