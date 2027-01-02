/**
 * The page frame that calibration points and annotations are stored in. It is a port of
 * `CalibrationPageGeometry.swift` in `apps/ios/SimPlateCore`, and both follow
 * `contracts/testdata/calibration/page-frame-vectors.synthetic.json`.
 *
 * The frame is the upright page as displayed: the crop rect with the page's own `/Rotate` applied,
 * origin at the top left, x to the right, y down, both axes normalized 0 to 1. A viewer's own
 * rotate control turns the display above this frame and never changes a stored point.
 *
 * The older web frame was the stored page: the crop rect before `/Rotate`. `uprightPagePoint` converts
 * a point from that frame. `/Rotate` is part of the PDF bytes, so the conversion is exact for a
 * calibration bound to a SHA-256.
 */
import type { CalibrationPagePoint } from "./calibration";

export type IntrinsicRotation = 0 | 90 | 180 | 270;

/**
 * Reduces a page rotation to 0, 90, 180 or 270 degrees clockwise. Returns null for anything that is
 * not a finite multiple of 90, as the Swift initializer throws.
 */
export function intrinsicRotation(degrees: number): IntrinsicRotation | null {
  if (!Number.isInteger(degrees)) return null;
  const reduced = ((degrees % 360) + 360) % 360;
  return reduced % 90 === 0 ? (reduced as IntrinsicRotation) : null;
}

/** The crop rect in PDF points before the page's own rotation, and that rotation. */
export interface CalibrationPageGeometry {
  readonly cropWidth: number;
  readonly cropHeight: number;
  readonly intrinsicRotationDegrees: IntrinsicRotation;
  /** Width of the upright surface in PDF points. */
  readonly surfaceWidth: number;
  /** Height of the upright surface in PDF points. */
  readonly surfaceHeight: number;
}

/** Returns null for an unusable crop rect or a rotation that is not a multiple of 90 degrees. */
export function makeCalibrationPageGeometry(cropWidth: number, cropHeight: number, rotationDegrees: number): CalibrationPageGeometry | null {
  if (!Number.isFinite(cropWidth) || !Number.isFinite(cropHeight) || cropWidth <= 0 || cropHeight <= 0) return null;
  const rotation = intrinsicRotation(rotationDegrees);
  if (rotation === null) return null;
  const quarterTurn = rotation === 90 || rotation === 270;
  return {
    cropWidth,
    cropHeight,
    intrinsicRotationDegrees: rotation,
    surfaceWidth: quarterTurn ? cropHeight : cropWidth,
    surfaceHeight: quarterTurn ? cropWidth : cropHeight,
  };
}

/** Returns null when the surface point is outside the page or not finite. */
export function normalizedPagePoint(geometry: CalibrationPageGeometry, surfaceX: number, surfaceY: number): CalibrationPagePoint | null {
  const { surfaceWidth, surfaceHeight } = geometry;
  if (!Number.isFinite(surfaceX) || !Number.isFinite(surfaceY)) return null;
  if (surfaceX < 0 || surfaceY < 0 || surfaceX > surfaceWidth || surfaceY > surfaceHeight) return null;
  return { x: surfaceX / surfaceWidth, y: surfaceY / surfaceHeight };
}

export function surfacePoint(geometry: CalibrationPageGeometry, point: CalibrationPagePoint): { x: number; y: number } {
  return { x: point.x * geometry.surfaceWidth, y: point.y * geometry.surfaceHeight };
}

/** A point on the stored page (crop rect before `/Rotate`, normalized) to the same spot on the upright page. */
export function uprightPagePoint(stored: CalibrationPagePoint, rotation: IntrinsicRotation): CalibrationPagePoint {
  const { x, y } = stored;
  switch (rotation) {
    case 90:
      return { x: 1 - y, y: x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    case 270:
      return { x: y, y: 1 - x };
    default:
      return { x, y };
  }
}

/** The reverse of {@link uprightPagePoint}. */
export function storedPagePoint(upright: CalibrationPagePoint, rotation: IntrinsicRotation): CalibrationPagePoint {
  const { x: u, y: v } = upright;
  switch (rotation) {
    case 90:
      return { x: v, y: 1 - u };
    case 180:
      return { x: 1 - u, y: 1 - v };
    case 270:
      return { x: 1 - v, y: u };
    default:
      return { x: u, y: v };
  }
}
