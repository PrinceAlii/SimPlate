import type { AnnotationRotation } from "@simplate/domain";
import { clampUnit, fromDisplay } from "../annotations/geometry";

/**
 * A keyboard cursor on the displayed sheet, as fractions of its width and height. The fractions
 * follow the screen, so an arrow key always moves the cursor the way it points, at any rotation.
 */
export interface Cursor {
  u: number;
  v: number;
}

export const STEP_PIXELS = 8;
export const FINE_STEP_PIXELS = 1;

const DIRECTIONS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export const isCursorKey = (key: string): boolean => key in DIRECTIONS;

/** Moves one step in CSS pixels. Returns null for a key that is not an arrow key or for an empty sheet. */
export function moveCursor(cursor: Cursor, key: string, fine: boolean, size: { width: number; height: number }): Cursor | null {
  const direction = DIRECTIONS[key];
  if (!direction || size.width <= 0 || size.height <= 0) return null;
  const step = fine ? FINE_STEP_PIXELS : STEP_PIXELS;
  return { u: clampUnit(cursor.u + (direction[0] * step) / size.width), v: clampUnit(cursor.v + (direction[1] * step) / size.height) };
}

export function cursorPixel(cursor: Cursor, size: { width: number; height: number }): { x: number; y: number } {
  return { x: cursor.u * size.width, y: cursor.v * size.height };
}

/** The cursor as a normalized position on the upright page, undoing the reader's rotation. */
export function cursorToPage(cursor: Cursor, rotation: AnnotationRotation): { x: number; y: number } {
  const [x, y] = fromDisplay([cursor.u, cursor.v], rotation);
  return { x: clampUnit(x), y: clampUnit(y) };
}

export const cursorPercent = (cursor: Cursor): [number, number] => [Math.round(cursor.u * 100), Math.round(cursor.v * 100)];
