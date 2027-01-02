import { describe, expect, it } from "vitest";
import {
  MAX_CANVAS_PIXELS,
  MAX_SCALE,
  MIN_SCALE,
  centerFromScroll,
  clampPage,
  effectiveScale,
  fitScale,
  normalizeRotation,
  outputScale,
  rotate,
  sanitizeViewport,
  scrollFromCenter,
  stepZoom,
} from "./viewport";

describe("zoom", () => {
  it("fits width and page", () => {
    const container = { width: 800, height: 600 };
    const page = { width: 400, height: 800 };
    expect(fitScale("fit-width", container, page)).toBe(2);
    expect(fitScale("fit-page", container, page)).toBe(0.75);
  });
  it("uses the chosen scale and clamps it", () => {
    const c = { width: 800, height: 600 };
    const p = { width: 400, height: 800 };
    expect(effectiveScale({ mode: "scale", scale: 1.5 }, c, p)).toBe(1.5);
    expect(effectiveScale({ mode: "scale", scale: 99 }, c, p)).toBe(MAX_SCALE);
    expect(effectiveScale({ mode: "scale", scale: 0.001 }, c, p)).toBe(MIN_SCALE);
  });
  it("steps in and out and stops at the limits", () => {
    expect(stepZoom(1, "in")).toBe(1.25);
    expect(stepZoom(1, "out")).toBe(0.8);
    expect(stepZoom(MAX_SCALE, "in")).toBe(MAX_SCALE);
    expect(stepZoom(MIN_SCALE, "out")).toBe(MIN_SCALE);
  });
  it("returns scale 1 for an empty container", () => {
    expect(fitScale("fit-width", { width: 0, height: 0 }, { width: 10, height: 10 })).toBe(1);
  });
});

describe("rotation and pages", () => {
  it("rotates in quarter turns both ways", () => {
    expect(rotate(0, "right")).toBe(90);
    expect(rotate(0, "left")).toBe(270);
    expect(rotate(270, "right")).toBe(0);
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
  });
  it("clamps pages", () => {
    expect(clampPage(0, 5)).toBe(1);
    expect(clampPage(9, 5)).toBe(5);
    expect(clampPage(Number.NaN, 5)).toBe(1);
    expect(clampPage(2.6, 5)).toBe(3);
  });
});

describe("centre and scroll", () => {
  it("round-trips a centre through scroll position", () => {
    const scroll = scrollFromCenter(0.7, 500, 16, 2000);
    expect(centerFromScroll(scroll, 500, 16, 2000)).toBeCloseTo(0.7, 6);
  });
  it("cannot scroll before the start", () => {
    expect(scrollFromCenter(0, 500, 16, 2000)).toBe(0);
  });
});

describe("bitmap size", () => {
  it("keeps the device pixel ratio when small", () => {
    expect(outputScale(800, 600, 2)).toBe(2);
  });
  it("reduces output scale so the bitmap stays under the cap", () => {
    const s = outputScale(8000, 8000, 2);
    expect(8000 * s * 8000 * s).toBeLessThanOrEqual(MAX_CANVAS_PIXELS + 1);
  });
});

describe("sanitizeViewport", () => {
  it("returns the default for junk", () => {
    expect(sanitizeViewport(null, 3)).toEqual({ page: 1, zoom: { mode: "fit-width" }, rotation: 0, cx: 0.5, cy: 0 });
    expect(sanitizeViewport("x", 3).page).toBe(1);
  });
  it("clamps every field", () => {
    const v = sanitizeViewport({ page: 99, zoom: { mode: "scale", scale: 50 }, rotation: 100, cx: 4, cy: -1 }, 3);
    expect(v).toEqual({ page: 3, zoom: { mode: "scale", scale: MAX_SCALE }, rotation: 90, cx: 1, cy: 0 });
  });
  it("keeps a valid view", () => {
    const v = { page: 2, zoom: { mode: "fit-page" as const }, rotation: 180 as const, cx: 0.25, cy: 0.75 };
    expect(sanitizeViewport(v, 3)).toEqual(v);
  });
});
