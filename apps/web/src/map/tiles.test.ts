import { describe, expect, it } from "vitest";
import { corridorTiles, planTiles, tileNorth, tileUrl, tileWest, tileX, tileY, tilesBounds } from "./tiles";

const SYDNEY = { lon: 151.18, lat: -33.95 };
const MELBOURNE = { lon: 144.84, lat: -37.67 };
const PERTH = { lon: 115.97, lat: -31.94 };

describe("tile maths", () => {
  it("matches the slippy-map reference for a known tile", () => {
    // Reference values from the standard slippy-map formula, computed independently.
    expect(Math.floor(tileX(0, 0))).toBe(0);
    expect(Math.floor(tileX(SYDNEY.lon, 8))).toBe(235);
    expect(Math.floor(tileY(SYDNEY.lat, 8))).toBe(153);
  });

  it("returns the corner of a tile that maps back to the same tile", () => {
    expect(tileWest(235, 8)).toBeLessThanOrEqual(SYDNEY.lon);
    expect(tileWest(236, 8)).toBeGreaterThan(SYDNEY.lon);
    expect(tileNorth(153, 8)).toBeGreaterThan(SYDNEY.lat);
    expect(tileNorth(154, 8)).toBeLessThan(SYDNEY.lat);
  });

  it("fills a template", () => {
    expect(tileUrl("https://h/p/v/{z}/{x}/{y}.pbf", { z: 3, x: 4, y: 5 })).toBe("https://h/p/v/3/4/5.pbf");
  });
});

describe("corridorTiles", () => {
  it("covers the whole world with one tile at zoom 0", () => {
    expect(corridorTiles([SYDNEY, MELBOURNE], 0)).toEqual([{ z: 0, x: 0, y: 0 }]);
  });

  it("surrounds a single point with a ring of tiles and keeps it inside the world", () => {
    const tiles = corridorTiles([SYDNEY], 6);
    expect(tiles).toHaveLength(9);
    expect(tiles.some((t) => t.x === Math.floor(tileX(SYDNEY.lon, 6)) && t.y === Math.floor(tileY(SYDNEY.lat, 6)))).toBe(true);
    expect(corridorTiles([{ lon: 0, lat: 89 }], 3).every((t) => t.y >= 0)).toBe(true);
  });

  it("leaves no gap along a long leg", () => {
    const tiles = corridorTiles([SYDNEY, PERTH], 9);
    const keys = new Set(tiles.map((t) => `${t.x},${t.y}`));
    const steps = 400;
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const x = Math.floor(tileX(SYDNEY.lon + (PERTH.lon - SYDNEY.lon) * f, 9));
      const y = Math.floor(tileY(SYDNEY.lat + (PERTH.lat - SYDNEY.lat) * f, 9));
      expect(keys.has(`${x},${y}`)).toBe(true);
    }
  });

  it("wraps across the antimeridian and lists each tile once", () => {
    const tiles = corridorTiles([{ lon: 179.9, lat: 0 }, { lon: 181, lat: 0 }], 5);
    expect(new Set(tiles.map((t) => `${t.x},${t.y}`)).size).toBe(tiles.length);
    expect(tiles.every((t) => t.x >= 0 && t.x < 32)).toBe(true);
    expect(tiles.some((t) => t.x === 31)).toBe(true);
    expect(tiles.some((t) => t.x === 0)).toBe(true);
  });

  it("is empty with no points", () => {
    expect(corridorTiles([], 4)).toEqual([]);
  });
});

describe("planTiles", () => {
  it("keeps every zoom level while the total fits", () => {
    const plan = planTiles([SYDNEY, MELBOURNE], { minZoom: 0, maxZoom: 6, maxTiles: 3000 });
    expect(plan.levels.map((l) => l.z)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(plan.limited).toBe(false);
    expect(plan.total).toBe(plan.levels.reduce((n, l) => n + l.tiles.length, 0));
  });

  it("stops at the last complete level when the limit would be passed", () => {
    const plan = planTiles([SYDNEY, PERTH], { minZoom: 0, maxZoom: 14, maxTiles: 2900 });
    expect(plan.limited).toBe(true);
    expect(plan.total).toBeLessThanOrEqual(2900);
    const top = plan.levels[plan.levels.length - 1]?.z ?? -1;
    expect(top).toBeGreaterThan(5);
    expect(top).toBeLessThan(14);
    // The next level up would not have fitted.
    expect(plan.total + corridorTiles([SYDNEY, PERTH], top + 1).length).toBeGreaterThan(2900);
  });

  it("returns no level when the first does not fit", () => {
    expect(planTiles([SYDNEY], { minZoom: 6, maxZoom: 8, maxTiles: 4 }).levels).toEqual([]);
  });
});

describe("tilesBounds", () => {
  it("returns the degrees covered by the tiles", () => {
    const bounds = tilesBounds(corridorTiles([SYDNEY], 6));
    expect(bounds).not.toBeNull();
    const [w, s, e, n] = bounds ?? [0, 0, 0, 0];
    expect(w).toBeLessThan(SYDNEY.lon);
    expect(e).toBeGreaterThan(SYDNEY.lon);
    expect(s).toBeLessThan(SYDNEY.lat);
    expect(n).toBeGreaterThan(SYDNEY.lat);
  });

  it("is null for no tiles", () => {
    expect(tilesBounds([])).toBeNull();
  });
});
