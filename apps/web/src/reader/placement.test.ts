import { describe, expect, it } from "vitest";
import { toDisplay } from "../annotations/geometry";
import { cursorPercent, cursorToPage, isCursorKey, moveCursor } from "./placement";

const size = { width: 800, height: 400 };

describe("keyboard placement cursor", () => {
  it("moves eight pixels, or one with Shift, in the direction of the arrow", () => {
    const start = { u: 0.5, v: 0.5 };
    expect(moveCursor(start, "ArrowRight", false, size)).toEqual({ u: 0.51, v: 0.5 });
    expect(moveCursor(start, "ArrowLeft", true, size)).toEqual({ u: 0.5 - 1 / 800, v: 0.5 });
    expect(moveCursor(start, "ArrowDown", false, size)).toEqual({ u: 0.5, v: 0.52 });
    expect(moveCursor(start, "ArrowUp", true, size)).toEqual({ u: 0.5, v: 0.5 - 1 / 400 });
  });

  it("stops at the edge of the sheet", () => {
    expect(moveCursor({ u: 1, v: 0 }, "ArrowRight", false, size)).toEqual({ u: 1, v: 0 });
    expect(moveCursor({ u: 0, v: 0 }, "ArrowUp", false, size)).toEqual({ u: 0, v: 0 });
  });

  it("ignores other keys and an empty sheet", () => {
    expect(moveCursor({ u: 0.5, v: 0.5 }, "a", false, size)).toBeNull();
    expect(moveCursor({ u: 0.5, v: 0.5 }, "ArrowUp", false, { width: 0, height: 0 })).toBeNull();
    expect(isCursorKey("ArrowUp")).toBe(true);
    expect(isCursorKey("Enter")).toBe(false);
  });

  it("maps a screen position back to the page's own frame at every rotation", () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      const page: [number, number] = [0.2, 0.7];
      const [u, v] = toDisplay(page, rotation);
      const back = cursorToPage({ u, v }, rotation);
      expect(back.x).toBeCloseTo(0.2, 10);
      expect(back.y).toBeCloseTo(0.7, 10);
    }
  });

  it("reports whole percentages for the announcement", () => {
    expect(cursorPercent({ u: 0.456, v: 0.5 })).toEqual([46, 50]);
  });
});
