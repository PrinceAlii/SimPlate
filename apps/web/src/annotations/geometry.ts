import type { AnnotationElement, AnnotationRotation, NormalizedPoint } from "@simplate/domain";

/**
 * Annotation points are stored in the page's upright space: x and y from 0 to 1, origin at the
 * top left of the page as the PDF draws it with no view rotation. The reader's rotation only
 * changes how they are shown, so an annotation made in one rotation appears correctly in another.
 */

export type Point = readonly [number, number];
export interface PixelPoint { x: number; y: number }

/** Upright space to the displayed sheet for a clockwise view rotation. Both are normalised 0 to 1. */
export function toDisplay(point: Point, rotation: AnnotationRotation): Point {
  const [x, y] = point;
  switch (rotation) {
    case 90:
      return [1 - y, x];
    case 180:
      return [1 - x, 1 - y];
    case 270:
      return [y, 1 - x];
    default:
      return [x, y];
  }
}

/** The reverse of {@link toDisplay}. */
export function fromDisplay(point: Point, rotation: AnnotationRotation): Point {
  const [u, v] = point;
  switch (rotation) {
    case 90:
      return [v, 1 - u];
    case 180:
      return [1 - u, 1 - v];
    case 270:
      return [1 - v, u];
    default:
      return [u, v];
  }
}

export const clampUnit = (value: number): number => Math.min(1, Math.max(0, value));

export interface Sheet {
  /** Displayed sheet size in CSS pixels. */
  width: number;
  height: number;
  rotation: AnnotationRotation;
  /** CSS pixels per PDF point. */
  scale: number;
}

/** Upright page size in CSS pixels at the current scale. */
export function uprightSize(sheet: Sheet): { width: number; height: number } {
  const turned = sheet.rotation === 90 || sheet.rotation === 270;
  return turned ? { width: sheet.height, height: sheet.width } : { width: sheet.width, height: sheet.height };
}

export function toPixels(point: Point, sheet: Sheet): PixelPoint {
  const [u, v] = toDisplay(point, sheet.rotation);
  return { x: u * sheet.width, y: v * sheet.height };
}

/** A pointer position on the displayed sheet to an upright point, clamped to the page. */
export function fromPixels(x: number, y: number, sheet: Sheet): NormalizedPoint {
  const [px, py] = fromDisplay([x / sheet.width, y / sheet.height], sheet.rotation);
  return [clampUnit(px), clampUnit(py)];
}

export function distance(a: PixelPoint, b: PixelPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function distanceToSegment(p: PixelPoint, a: PixelPoint, b: PixelPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return distance(p, a);
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
  return distance(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** Default stroke width in PDF points. Text size for labels is {@link LABEL_SIZE}. */
export const DEFAULT_WIDTH = { pen: 2, highlight: 14, shape: 2 } as const;
export const LABEL_SIZE = 14;
export const PIN_RADIUS = 7;

/** Width of the element in CSS pixels. */
export function strokePixels(element: AnnotationElement, scale: number): number {
  const fallback = element.kind === "highlight" ? DEFAULT_WIDTH.highlight : element.kind === "pen" ? DEFAULT_WIDTH.pen : DEFAULT_WIDTH.shape;
  return (element.width ?? fallback) * scale;
}

/** Radius of a circle element in CSS pixels: centre is the first point, the second is on the edge. */
export function circleRadius(first: Point, second: Point, sheet: Sheet): number {
  const size = uprightSize(sheet);
  return Math.hypot((second[0] - first[0]) * size.width, (second[1] - first[1]) * size.height);
}

/** Whether a pointer at `at` (displayed pixels) touches the element. `slop` is extra reach in pixels. */
export function hitsElement(element: AnnotationElement, at: PixelPoint, sheet: Sheet, slop = 6): boolean {
  const points = (element.points ?? []).map((point) => toPixels(point, sheet));
  const reach = strokePixels(element, sheet.scale) / 2 + slop;
  const first = points[0];
  if (first === undefined) return false;
  switch (element.kind) {
    case "pen":
    case "highlight": {
      if (points.length === 1) return distance(at, first) <= reach;
      return points.some((point, index) => index > 0 && distanceToSegment(at, points[index - 1] as PixelPoint, point) <= reach);
    }
    case "line":
    case "arrow": {
      const second = points[1];
      return second !== undefined && distanceToSegment(at, first, second) <= reach;
    }
    case "rect": {
      const second = points[1];
      if (second === undefined) return false;
      const corners = [first, { x: second.x, y: first.y }, second, { x: first.x, y: second.y }];
      return corners.some((corner, index) => distanceToSegment(at, corner, corners[(index + 1) % 4] as PixelPoint) <= reach);
    }
    case "circle": {
      const edge = element.points?.[1];
      const center = element.points?.[0];
      if (edge === undefined || center === undefined) return false;
      const radius = circleRadius(center, edge, sheet);
      return Math.abs(distance(at, first) - radius) <= reach;
    }
    case "pin":
      return distance(at, first) <= PIN_RADIUS + slop;
    case "label": {
      const size = LABEL_SIZE * sheet.scale;
      const text = element.text ?? "";
      const width = Math.max(size, text.length * size * 0.6);
      // Labels are drawn upright, so the box is measured in the displayed orientation.
      return at.x >= first.x - slop && at.x <= first.x + width + slop && at.y >= first.y - size - slop && at.y <= first.y + slop;
    }
  }
}

/** Drops points closer than `minimum` (upright units) to the previous kept point, so a long stroke stays small. */
export function thinPoints(points: readonly NormalizedPoint[], minimum = 0.0015): NormalizedPoint[] {
  const kept: NormalizedPoint[] = [];
  for (const point of points) {
    const last = kept.at(-1);
    if (last === undefined || Math.hypot(point[0] - last[0], point[1] - last[1]) >= minimum) kept.push(point);
  }
  const final = points.at(-1);
  const end = kept.at(-1);
  if (final !== undefined && end !== undefined && (end[0] !== final[0] || end[1] !== final[1])) kept.push(final);
  return kept;
}
