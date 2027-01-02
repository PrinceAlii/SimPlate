import type { AnnotationRotation } from "@simplate/domain";
import { describe, expect, it } from "vitest";
import { fromDisplay, fromPixels, hitsElement, thinPoints, toDisplay, toPixels, type Sheet } from "./geometry";

const ROTATIONS: AnnotationRotation[] = [0, 90, 180, 270];

describe("view rotation", () => {
  it("maps the page corners as the PDF viewer turns them", () => {
    expect(toDisplay([0, 0], 90)).toEqual([1, 0]);
    expect(toDisplay([1, 0], 90)).toEqual([1, 1]);
    expect(toDisplay([0, 0], 180)).toEqual([1, 1]);
    expect(toDisplay([0, 0], 270)).toEqual([0, 1]);
  });

  it("round-trips every rotation", () => {
    for (const rotation of ROTATIONS) {
      for (const point of [[0.2, 0.7], [0, 1], [0.5, 0.5]] as const) {
        const back = fromDisplay(toDisplay(point, rotation), rotation);
        expect(back[0]).toBeCloseTo(point[0], 10);
        expect(back[1]).toBeCloseTo(point[1], 10);
      }
    }
  });

  it("keeps a point on the same spot of the page when the view turns", () => {
    // The sheet is 300 wide and 400 tall upright. Turned 90 degrees it is 400 wide and 300 tall.
    const upright: Sheet = { width: 300, height: 400, rotation: 0, scale: 1 };
    const turned: Sheet = { width: 400, height: 300, rotation: 90, scale: 1 };
    expect(toPixels([0.25, 0.5], upright)).toEqual({ x: 75, y: 200 });
    expect(toPixels([0.25, 0.5], turned)).toEqual({ x: 200, y: 75 });
    const back = fromPixels(200, 75, turned);
    expect(back[0]).toBeCloseTo(0.25, 10);
    expect(back[1]).toBeCloseTo(0.5, 10);
  });

  it("clamps a pointer outside the page", () => {
    expect(fromPixels(-10, 500, { width: 300, height: 400, rotation: 0, scale: 1 })).toEqual([0, 1]);
  });
});

describe("hit testing for the eraser", () => {
  const sheet: Sheet = { width: 400, height: 400, rotation: 0, scale: 1 };
  it("hits a pen stroke near its line and not far from it", () => {
    const pen = { kind: "pen" as const, points: [[0.1, 0.5], [0.9, 0.5]] as [number, number][], width: 2 };
    expect(hitsElement(pen, { x: 200, y: 203 }, sheet)).toBe(true);
    expect(hitsElement(pen, { x: 200, y: 260 }, sheet)).toBe(false);
  });
  it("hits a circle on its edge and not at its centre", () => {
    const circle = { kind: "circle" as const, points: [[0.5, 0.5], [0.75, 0.5]] as [number, number][], width: 2 };
    expect(hitsElement(circle, { x: 300, y: 200 }, sheet)).toBe(true);
    expect(hitsElement(circle, { x: 200, y: 200 }, sheet)).toBe(false);
  });
  it("hits a rectangle on its outline and not inside", () => {
    const rect = { kind: "rect" as const, points: [[0.25, 0.25], [0.75, 0.75]] as [number, number][], width: 2 };
    expect(hitsElement(rect, { x: 100, y: 200 }, sheet)).toBe(true);
    expect(hitsElement(rect, { x: 200, y: 200 }, sheet)).toBe(false);
  });
  it("hits a pin and a label", () => {
    expect(hitsElement({ kind: "pin", points: [[0.5, 0.5]] }, { x: 203, y: 198 }, sheet)).toBe(true);
    expect(hitsElement({ kind: "label", points: [[0.5, 0.5]], text: "RWY" }, { x: 210, y: 195 }, sheet)).toBe(true);
    expect(hitsElement({ kind: "label", points: [[0.5, 0.5]], text: "RWY" }, { x: 210, y: 260 }, sheet)).toBe(false);
  });
  it("finds the same stroke when the view is rotated", () => {
    const turned: Sheet = { width: 400, height: 400, rotation: 90, scale: 1 };
    const pen = { kind: "pen" as const, points: [[0.5, 0.1], [0.5, 0.9]] as [number, number][], width: 2 };
    // Upright vertical line x=0.5 becomes a horizontal line at y=0.5 after a quarter turn.
    expect(hitsElement(pen, { x: 200, y: 202 }, turned)).toBe(true);
    expect(hitsElement(pen, { x: 100, y: 100 }, turned)).toBe(false);
  });
});

describe("thinning a stroke", () => {
  it("drops points that barely move and keeps the end", () => {
    const points: [number, number][] = [[0, 0], [0.0001, 0], [0.5, 0.5], [0.5001, 0.5], [0.9, 0.9], [0.90001, 0.9]];
    const kept = thinPoints(points);
    expect(kept).toEqual([[0, 0], [0.5, 0.5], [0.9, 0.9], [0.90001, 0.9]]);
  });
});
