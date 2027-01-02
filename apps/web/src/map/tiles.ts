import type { LonLat } from "./geo";

/** Web Mercator tile maths and the tile set for a flight-area basemap download. */

export interface Tile {
  z: number;
  x: number;
  y: number;
}

/** Latitude limit of the Web Mercator tile scheme. */
const MAX_LAT = 85.0511287798066;

export function tileX(lon: number, z: number): number {
  return ((lon + 180) / 360) * 2 ** z;
}

export function tileY(lat: number, z: number): number {
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  const rad = (clamped * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z;
}

export function tileWest(x: number, z: number): number {
  return (x / 2 ** z) * 360 - 180;
}

export function tileNorth(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
}

/** The URL of one tile from a TileJSON template such as `https://host/planet/v/{z}/{x}/{y}.pbf`. */
export function tileUrl(template: string, tile: Tile): string {
  return template.replace("{z}", String(tile.z)).replace("{x}", String(tile.x)).replace("{y}", String(tile.y));
}

/**
 * Tiles within `margin` tiles of the route at one zoom. The route is walked in half-tile steps, so
 * the set has no gaps. Longitudes wrap around the world, and rows stop at the poles.
 */
export function corridorTiles(points: readonly LonLat[], z: number, margin = 1): Tile[] {
  const n = 2 ** z;
  const seen = new Set<number>();
  const tiles: Tile[] = [];
  const add = (cx: number, cy: number) => {
    for (let dy = -margin; dy <= margin; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= n) continue;
      for (let dx = -margin; dx <= margin; dx++) {
        const x = (((cx + dx) % n) + n) % n;
        const key = y * n + x;
        if (seen.has(key)) continue;
        seen.add(key);
        tiles.push({ z, x, y });
      }
    }
  };
  const at = (p: LonLat): [number, number] => [tileX(p.lon, z), tileY(p.lat, z)];
  const first = points[0];
  if (first === undefined) return tiles;
  {
    const [x, y] = at(first);
    add(Math.floor(x), Math.floor(y));
  }
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a === undefined || b === undefined) continue;
    const [ax, ay] = at(a);
    const [bx, by] = at(b);
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.5));
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      add(Math.floor(ax + (bx - ax) * f), Math.floor(ay + (by - ay) * f));
    }
  }
  return tiles.sort((p, q) => p.y - q.y || p.x - q.x);
}

export interface ZoomLevel {
  z: number;
  tiles: Tile[];
}

export interface TilePlan {
  levels: ZoomLevel[];
  total: number;
  /** A higher zoom inside the source's range was left out because the limit would be exceeded. */
  limited: boolean;
}

/**
 * Zoom levels from `minZoom` upward while the running total stays within `maxTiles`. A level is
 * either complete or left out. An empty plan means even the first level does not fit.
 */
export function planTiles(points: readonly LonLat[], options: { minZoom: number; maxZoom: number; maxTiles: number; margin?: number }): TilePlan {
  const levels: ZoomLevel[] = [];
  let total = 0;
  let limited = false;
  for (let z = options.minZoom; z <= options.maxZoom; z++) {
    const tiles = corridorTiles(points, z, options.margin ?? 1);
    if (total + tiles.length > options.maxTiles) {
      limited = true;
      break;
    }
    levels.push({ z, tiles });
    total += tiles.length;
  }
  return { levels, total, limited };
}

/** West, south, east and north of a tile set at one zoom, in degrees. */
export function tilesBounds(tiles: readonly Tile[]): [number, number, number, number] | null {
  const first = tiles[0];
  if (first === undefined) return null;
  let minX = first.x;
  let maxX = first.x;
  let minY = first.y;
  let maxY = first.y;
  for (const t of tiles) {
    minX = Math.min(minX, t.x);
    maxX = Math.max(maxX, t.x);
    minY = Math.min(minY, t.y);
    maxY = Math.max(maxY, t.y);
  }
  const z = first.z;
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  return [round(tileWest(minX, z)), round(tileNorth(maxY + 1, z)), round(tileWest(maxX + 1, z)), round(tileNorth(minY, z))];
}
