/** Pure viewport math for the reader. Nothing here touches the DOM or PDF.js. */

export type Rotation = 0 | 90 | 180 | 270;

export type ZoomMode = { mode: "fit-width" } | { mode: "fit-page" } | { mode: "scale"; scale: number };

/**
 * A saved view. `cx` and `cy` are the centre of the visible area as fractions of the rotated page,
 * so the same view restores at any window size or zoom.
 */
export interface SavedViewport {
  page: number;
  zoom: ZoomMode;
  rotation: Rotation;
  cx: number;
  cy: number;
}

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 8;
export const ZOOM_STEP = 1.25;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampScale(scale: number): number {
  return clamp(scale, MIN_SCALE, MAX_SCALE);
}

export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page)) return 1;
  return clamp(Math.round(page), 1, Math.max(1, pageCount));
}

export function normalizeRotation(degrees: number): Rotation {
  const r = ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
  return r as Rotation;
}

export function rotate(current: Rotation, direction: "left" | "right"): Rotation {
  return normalizeRotation(current + (direction === "right" ? 90 : -90));
}

export interface Size {
  width: number;
  height: number;
}

/** Scale at which the page (at scale 1, already rotated) fits the container. */
export function fitScale(mode: "fit-width" | "fit-page", container: Size, page: Size): number {
  if (page.width <= 0 || page.height <= 0 || container.width <= 0 || container.height <= 0) return 1;
  const byWidth = container.width / page.width;
  if (mode === "fit-width") return clampScale(byWidth);
  return clampScale(Math.min(byWidth, container.height / page.height));
}

export function effectiveScale(zoom: ZoomMode, container: Size, page: Size): number {
  return zoom.mode === "scale" ? clampScale(zoom.scale) : fitScale(zoom.mode, container, page);
}

export function stepZoom(current: number, direction: "in" | "out"): number {
  const next = direction === "in" ? current * ZOOM_STEP : current / ZOOM_STEP;
  return clampScale(Math.round(next * 1000) / 1000);
}

/** Centre of the visible area as fractions of the page, from scroll position and layout. */
export function centerFromScroll(scroll: number, viewSize: number, pageOffset: number, pageSize: number): number {
  if (pageSize <= 0) return 0.5;
  return clamp((scroll + viewSize / 2 - pageOffset) / pageSize, 0, 1);
}

export function scrollFromCenter(center: number, viewSize: number, pageOffset: number, pageSize: number): number {
  return Math.max(0, pageOffset + center * pageSize - viewSize / 2);
}

/** Largest canvas bitmap the reader will allocate, in pixels. */
export const MAX_CANVAS_PIXELS = 16_777_216;

/** Output scale for the bitmap: device pixel ratio, reduced so the bitmap stays under the pixel cap. */
export function outputScale(cssWidth: number, cssHeight: number, devicePixelRatio: number): number {
  const wanted = Math.max(1, devicePixelRatio);
  const area = cssWidth * cssHeight;
  if (area <= 0) return wanted;
  const maxScale = Math.sqrt(MAX_CANVAS_PIXELS / area);
  return Math.max(0.1, Math.min(wanted, maxScale));
}

export const DEFAULT_VIEWPORT: SavedViewport = { page: 1, zoom: { mode: "fit-width" }, rotation: 0, cx: 0.5, cy: 0 };

/** Accepts a stored value of unknown shape and returns a valid view, or the default for the page. */
export function sanitizeViewport(raw: unknown, pageCount: number): SavedViewport {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_VIEWPORT };
  const r = raw as Record<string, unknown>;
  const zoomRaw = r["zoom"] as Record<string, unknown> | undefined;
  let zoom: ZoomMode = { mode: "fit-width" };
  if (zoomRaw && typeof zoomRaw === "object") {
    if (zoomRaw["mode"] === "fit-page") zoom = { mode: "fit-page" };
    else if (zoomRaw["mode"] === "scale" && typeof zoomRaw["scale"] === "number" && Number.isFinite(zoomRaw["scale"])) {
      zoom = { mode: "scale", scale: clampScale(zoomRaw["scale"]) };
    }
  }
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  return {
    page: clampPage(num(r["page"], 1), pageCount),
    zoom,
    rotation: normalizeRotation(num(r["rotation"], 0)),
    cx: clamp(num(r["cx"], 0.5), 0, 1),
    cy: clamp(num(r["cy"], 0), 0, 1),
  };
}
