import { validate } from "@simplate/contracts";
import { describe, expect, it } from "vitest";
import { memoryCaches, memoryMarkers } from "../test/memoryCaches";
import { OPENFREEMAP_DOWNLOAD_LIMITS, OPENFREEMAP_ORIGIN, OPENFREEMAP_STYLE_URL } from "./basemap";
import { cacheKey, cacheNameFor, createPackResponder, downloadBasemap, fontStacks, packAddress, parseManifest, readBasemap, removeBasemap, sourceVersionOf, type PackDeps } from "./basemapPack";

/** A synthetic style, TileJSON and tiles. Nothing here is OpenFreeMap data and nothing calls the service. */
const TILE_TEMPLATE = `${OPENFREEMAP_ORIGIN}/planet/20270101_000000_pt/{z}/{x}/{y}.pbf`;
const STYLE = {
  version: 8,
  sources: { openmaptiles: { type: "vector", url: `${OPENFREEMAP_ORIGIN}/planet` } },
  sprite: `${OPENFREEMAP_ORIGIN}/sprites/test/sprite`,
  glyphs: `${OPENFREEMAP_ORIGIN}/fonts/{fontstack}/{range}.pbf`,
  layers: [
    { id: "background", type: "background" },
    { id: "place", type: "symbol", source: "openmaptiles", layout: { "text-field": "{name}", "text-font": ["Noto Sans Regular"] } },
    { id: "road", type: "symbol", source: "openmaptiles", layout: { "text-field": "{ref}", "text-font": ["Noto Sans Bold", "Noto Sans Regular"] } },
  ],
};
const TILEJSON = { tilejson: "3.0.0", tiles: [TILE_TEMPLATE], minzoom: 0, maxzoom: 14 };

const SYDNEY = { lon: 151.18, lat: -33.95 };
const MELBOURNE = { lon: 144.84, lat: -37.67 };
const PERTH = { lon: 115.97, lat: -31.94 };

interface Options {
  tileBytes?: number;
  style?: unknown;
  status?: (url: string) => number | undefined;
  onFetch?: (url: string) => void | Promise<void>;
}

function world(options: Options = {}) {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let received = 0;
  const fetcher: PackDeps["fetch"] = async (url) => {
    calls.push(url);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await options.onFetch?.(url);
      const forced = options.status?.(url);
      if (forced !== undefined) return new Response(null, { status: forced });
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
      if (url === OPENFREEMAP_STYLE_URL) return json(options.style ?? STYLE);
      if (url === `${OPENFREEMAP_ORIGIN}/planet`) return json(TILEJSON);
      const body = url.includes("/planet/2027") ? new Uint8Array(options.tileBytes ?? 40).fill(7) : new Uint8Array(64).fill(3);
      received += body.byteLength;
      return new Response(body, { status: 200, headers: { "content-type": "application/octet-stream" } });
    } finally {
      inFlight -= 1;
    }
  };
  const caches = memoryCaches();
  const markers = memoryMarkers();
  const deps: PackDeps = { caches, fetch: fetcher, markers, sleep: () => Promise.resolve(), now: () => Date.UTC(2027, 0, 2) };
  return { deps, caches, markers, calls, stats: () => ({ maxInFlight, received }) };
}

describe("downloadBasemap", () => {
  it("stores the style, TileJSON, sprites, glyphs and tiles and lists them in a manifest", async () => {
    const w = world();
    const progress: number[] = [];
    const result = await downloadBasemap({ flightId: "flt_pack0000000000001", points: [SYDNEY, MELBOURNE] }, w.deps, { onProgress: (p) => progress.push(p.done) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const m = result.manifest;
    const b = m.groups.basemap;
    expect(m.revision).toBe(1);
    expect(b.minZoom).toBe(0);
    expect(b.maxZoom).toBeGreaterThan(8);
    expect(b.sourceVersion).toBe("20270101_000000_pt");
    expect(b.attribution).toEqual(["OpenFreeMap © OpenMapTiles Data from OpenStreetMap"]);
    expect(b.sprites).toHaveLength(4);
    // Two font stacks, two ranges each.
    expect(b.glyphs).toHaveLength(4);
    expect(b.glyphs.map((g) => g.path)).toContain(cacheKey(`${OPENFREEMAP_ORIGIN}/fonts/Noto Sans Bold,Noto Sans Regular/0-255.pbf`));
    expect(b.tiles.length).toBeGreaterThan(20);
    expect(b.bounds[0]).toBeLessThan(SYDNEY.lon);
    expect(m.totals.requests).toBe(w.calls.length);
    // Every listed file is stored, and progress never goes backwards.
    expect(w.caches.entries(cacheNameFor(m.flightId, 1))).toHaveLength(1 + 1 + b.sprites.length + b.glyphs.length + b.tiles.length + 1);
    expect(progress).toEqual([...progress].sort((a, c) => a - c));
    expect(parseManifest(JSON.parse(JSON.stringify(m)))).toEqual(m);
    expect(await readBasemap(m.flightId, w.deps)).toEqual({ state: "ready", manifest: m });
  });

  it("writes a basemap group that satisfies the manifest contract", async () => {
    const w = world();
    const result = await downloadBasemap({ flightId: "flt_pack0000000000020", points: [SYDNEY, MELBOURNE] }, w.deps);
    if (!result.ok) throw new Error(result.reason);
    const { manifest } = result;
    const charts = { files: [{ path: "charts/a.pdf", sha256: "a".repeat(64), bytes: 1 }] };
    const wrapped = {
      schemaVersion: "1.0",
      packId: manifest.packId,
      revision: manifest.revision,
      flightId: manifest.flightId,
      groups: { charts, basemap: manifest.groups.basemap },
      readiness: { charts: "ready", basemap: "ready" },
    };
    expect(validate("manifest", wrapped)).toEqual({ ok: true });
  });

  it("asks only OpenFreeMap, with at most 4 requests at once and 3,000 in all", async () => {
    const w = world();
    const result = await downloadBasemap({ flightId: "flt_pack0000000000002", points: [SYDNEY, PERTH] }, w.deps);
    expect(result.ok).toBe(true);
    expect(w.calls.every((url) => new URL(url).origin === OPENFREEMAP_ORIGIN)).toBe(true);
    expect(w.stats().maxInFlight).toBeLessThanOrEqual(OPENFREEMAP_DOWNLOAD_LIMITS.maxParallel);
    expect(w.stats().maxInFlight).toBeGreaterThan(1);
    expect(w.calls.length).toBeLessThanOrEqual(OPENFREEMAP_DOWNLOAD_LIMITS.maxRequests);
    expect(new Set(w.calls).size).toBe(w.calls.length);
  });

  it("stops at the highest zoom that fits the request limit and says so", async () => {
    const w = world();
    const result = await downloadBasemap({ flightId: "flt_pack0000000000003", points: [SYDNEY, PERTH] }, w.deps);
    if (!result.ok) throw new Error(result.reason);
    expect(result.manifest.limited).toBe(true);
    expect(result.manifest.groups.basemap.maxZoom).toBeLessThan(14);
    expect(result.manifest.groups.basemap.tiles.length).toBeLessThanOrEqual(OPENFREEMAP_DOWNLOAD_LIMITS.maxRequests - 100);
  });

  it("keeps a short route complete to the source's top zoom", async () => {
    const w = world();
    const result = await downloadBasemap({ flightId: "flt_pack0000000000004", points: [SYDNEY] }, w.deps);
    if (!result.ok) throw new Error(result.reason);
    expect(result.manifest.groups.basemap.maxZoom).toBe(14);
    expect(result.manifest.limited).toBe(false);
  });

  it("stays under 50 MB by leaving out the levels that would not fit", async () => {
    // 120 KB per tile: the low zoom levels fit and the high ones cannot.
    const w = world({ tileBytes: 120_000 });
    const result = await downloadBasemap({ flightId: "flt_pack0000000000005", points: [SYDNEY, MELBOURNE] }, w.deps);
    if (!result.ok) throw new Error(result.reason);
    expect(w.stats().received).toBeLessThanOrEqual(OPENFREEMAP_DOWNLOAD_LIMITS.maxBytes);
    expect(result.manifest.limited).toBe(true);
    expect(result.manifest.groups.basemap.maxZoom).toBeLessThan(14);
    expect(result.manifest.totals.bytes).toBeLessThanOrEqual(OPENFREEMAP_DOWNLOAD_LIMITS.maxBytes);
    const stored = result.manifest.groups.basemap.tiles.reduce((n, f) => n + f.bytes, 0);
    expect(stored).toBeGreaterThan(0);
  });

  it("refuses a file larger than one tile should be", async () => {
    const w = world({ tileBytes: 1_300_000 });
    expect(await downloadBasemap({ flightId: "flt_pack0000000000006", points: [SYDNEY] }, w.deps)).toEqual({ ok: false, reason: "invalid" });
    expect(w.caches.names()).toEqual([]);
  });

  it("treats an empty tile as stored and empty", async () => {
    const w = world({ status: (url) => (url.endsWith("/0/0/0.pbf") ? 404 : undefined) });
    const result = await downloadBasemap({ flightId: "flt_pack0000000000007", points: [SYDNEY] }, w.deps);
    if (!result.ok) throw new Error(result.reason);
    expect(result.manifest.groups.basemap.tiles[0]?.bytes).toBe(0);
  });

  it("refuses a style that points off OpenFreeMap and fetches nothing from that host", async () => {
    const w = world({ style: { ...STYLE, glyphs: "https://fonts.example.test/{fontstack}/{range}.pbf" } });
    const result = await downloadBasemap({ flightId: "flt_pack0000000000008", points: [SYDNEY] }, w.deps);
    expect(result).toEqual({ ok: false, reason: "invalid" });
    expect(w.calls.some((url) => url.includes("example.test"))).toBe(false);
    const viaTiles = world({ style: { ...STYLE, sources: { s: { type: "vector", url: "http://tiles.openfreemap.org/planet" } } } });
    expect(await downloadBasemap({ flightId: "flt_pack0000000000008", points: [SYDNEY] }, viaTiles.deps)).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses a TileJSON whose tiles live elsewhere", async () => {
    const w = world();
    const original = w.deps.fetch;
    w.deps.fetch = async (url, init) => {
      if (url === `${OPENFREEMAP_ORIGIN}/planet`) return new Response(JSON.stringify({ ...TILEJSON, tiles: ["https://cdn.example.test/{z}/{x}/{y}.pbf"] }), { status: 200 });
      return original(url, init);
    };
    expect(await downloadBasemap({ flightId: "flt_pack0000000000009", points: [SYDNEY] }, w.deps)).toEqual({ ok: false, reason: "invalid" });
  });

  it("reports rate limiting, service failure and a missing connection", async () => {
    expect(await downloadBasemap({ flightId: "flt_pack0000000000010", points: [SYDNEY] }, world({ status: () => 429 }).deps)).toEqual({ ok: false, reason: "rate_limited" });
    expect(await downloadBasemap({ flightId: "flt_pack0000000000010", points: [SYDNEY] }, world({ status: () => 403 }).deps)).toEqual({ ok: false, reason: "service" });
    const down = world();
    down.deps.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
    expect(await downloadBasemap({ flightId: "flt_pack0000000000010", points: [SYDNEY] }, down.deps)).toEqual({ ok: false, reason: "offline" });
  });

  it("needs route positions", async () => {
    const w = world();
    expect(await downloadBasemap({ flightId: "flt_pack0000000000011", points: [] }, w.deps)).toEqual({ ok: false, reason: "no_positions" });
    expect(w.calls).toEqual([]);
  });

  it("keeps the previous revision when an update fails and when it is cancelled", async () => {
    const id = "flt_pack0000000000012";
    const w = world();
    const first = await downloadBasemap({ flightId: id, points: [SYDNEY] }, w.deps);
    if (!first.ok) throw new Error(first.reason);

    const failing: PackDeps = { ...w.deps, fetch: (url, init) => (url.includes("/planet/2027") && !url.endsWith("/0/0/0.pbf") ? Promise.resolve(new Response(null, { status: 403 })) : w.deps.fetch(url, init)) };
    expect(await downloadBasemap({ flightId: id, points: [SYDNEY] }, failing)).toEqual({ ok: false, reason: "service" });
    expect(w.caches.names()).toEqual([cacheNameFor(id, 1)]);
    expect((await readBasemap(id, w.deps)).state).toBe("ready");

    const controller = new AbortController();
    const second = downloadBasemap({ flightId: id, points: [SYDNEY] }, w.deps, { signal: controller.signal, onProgress: (p) => p.done > 10 && controller.abort() });
    expect(await second).toEqual({ ok: false, reason: "cancelled" });
    expect(w.caches.names()).toEqual([cacheNameFor(id, 1)]);
    const status = await readBasemap(id, w.deps);
    expect(status.state === "ready" && status.manifest.revision).toBe(1);
  });

  it("replaces the old revision only after the new one is complete", async () => {
    const id = "flt_pack0000000000013";
    const w = world();
    await downloadBasemap({ flightId: id, points: [SYDNEY] }, w.deps);
    const second = await downloadBasemap({ flightId: id, points: [SYDNEY, MELBOURNE] }, w.deps);
    if (!second.ok) throw new Error(second.reason);
    expect(second.manifest.revision).toBe(2);
    expect(w.caches.names()).toEqual([cacheNameFor(id, 2)]);
  });

  it("removes a leftover from an unfinished download before it starts", async () => {
    const id = "flt_pack0000000000014";
    const w = world();
    const leftover = await w.caches.open(cacheNameFor(id, 1));
    await leftover.put("https://tiles.openfreemap.org/x", new Response("x"));
    const result = await downloadBasemap({ flightId: id, points: [SYDNEY] }, w.deps);
    if (!result.ok) throw new Error(result.reason);
    expect(result.manifest.revision).toBe(1);
    expect(w.caches.names()).toEqual([cacheNameFor(id, 1)]);
    expect(w.caches.entries(cacheNameFor(id, 1))).not.toContain("https://tiles.openfreemap.org/x");
  });
});

describe("readBasemap and removeBasemap", () => {
  it("says none, ready, missing and none again", async () => {
    const id = "flt_pack0000000000015";
    const w = world();
    expect(await readBasemap(id, w.deps)).toEqual({ state: "none" });
    const result = await downloadBasemap({ flightId: id, points: [SYDNEY] }, w.deps);
    if (!result.ok) throw new Error(result.reason);

    // The browser dropped one tile.
    w.caches.evict(cacheNameFor(id, 1), result.manifest.groups.basemap.tiles[3]?.path ?? "");
    expect((await readBasemap(id, w.deps)).state).toBe("missing");

    // The browser dropped everything but the marker on this device survived.
    for (const name of w.caches.names()) await w.caches.delete(name);
    expect(await readBasemap(id, w.deps)).toEqual({ state: "missing", manifest: null });

    await removeBasemap(id, w.deps);
    expect(await readBasemap(id, w.deps)).toEqual({ state: "none" });
  });

  it("does not mix flights", async () => {
    const w = world();
    await downloadBasemap({ flightId: "flt_pack0000000000016", points: [SYDNEY] }, w.deps);
    expect(await readBasemap("flt_pack0000000000017", w.deps)).toEqual({ state: "none" });
  });

  it("rejects a manifest that is not complete", () => {
    expect(parseManifest({})).toBeNull();
    expect(parseManifest({ schemaVersion: "2.0" })).toBeNull();
    expect(parseManifest(null)).toBeNull();
  });
});

describe("style helpers", () => {
  it("reads font stacks the way MapLibre writes them into glyph addresses", () => {
    expect(fontStacks(STYLE.layers)).toEqual(["Noto Sans Regular", "Noto Sans Bold,Noto Sans Regular"]);
    expect(fontStacks([{ layout: { "text-field": "x", "text-font": ["literal", ["A B"]] } }])).toEqual(["A B"]);
    expect(fontStacks([{ layout: { "text-field": "x" } }])).toEqual(["Open Sans Regular,Arial Unicode MS Regular"]);
    expect(fontStacks([{ layout: {} }])).toEqual([]);
  });

  it("finds the dated part of a tile address", () => {
    expect(sourceVersionOf(TILE_TEMPLATE)).toBe("20270101_000000_pt");
    expect(sourceVersionOf("https://tiles.openfreemap.org/{z}/{x}/{y}.pbf")).toBe("unknown");
  });
});

describe("createPackResponder", () => {
  async function ready() {
    const id = "flt_pack0000000000018";
    const w = world();
    const result = await downloadBasemap({ flightId: id, points: [SYDNEY] }, w.deps);
    if (!result.ok) throw new Error(result.reason);
    return { w, id, result };
  }

  it("answers from the stored files without a request", async () => {
    const { w, id } = await ready();
    const before = w.calls.length;
    const respond = createPackResponder({ caches: w.caches, fetch: () => Promise.reject(new Error("no network")), online: () => false, activeCache: () => cacheNameFor(id, 1) });
    const style = await respond({ url: packAddress(OPENFREEMAP_STYLE_URL), type: "json" });
    expect((style.data as typeof STYLE).sprite).toBe(STYLE.sprite);
    const glyph = await respond({ url: packAddress(`${OPENFREEMAP_ORIGIN}/fonts/Noto Sans Regular/0-255.pbf`), type: "arrayBuffer" });
    expect((glyph.data as ArrayBuffer).byteLength).toBe(64);
    expect(w.calls.length).toBe(before);
  });

  it("fetches a file that is not stored while online, and fails while offline", async () => {
    const { w, id } = await ready();
    const url = `${OPENFREEMAP_ORIGIN}/planet/20270101_000000_pt/2/0/0.pbf-outside`;
    const online = createPackResponder({ caches: w.caches, fetch: () => Promise.resolve(new Response(new Uint8Array([1, 2, 3]))), online: () => true, activeCache: () => cacheNameFor(id, 1) });
    expect(((await online({ url: packAddress(url), type: "arrayBuffer" })).data as ArrayBuffer).byteLength).toBe(3);
    const offline = createPackResponder({ caches: w.caches, fetch: () => Promise.reject(new Error("no network")), online: () => false, activeCache: () => cacheNameFor(id, 1) });
    await expect(offline({ url: packAddress(url), type: "arrayBuffer" })).rejects.toThrow();
  });

  it("refuses an address that is not OpenFreeMap", async () => {
    const { w } = await ready();
    const respond = createPackResponder({ caches: w.caches, fetch: () => Promise.resolve(new Response("x")), online: () => true, activeCache: () => null });
    await expect(respond({ url: packAddress("https://example.test/tile.pbf"), type: "arrayBuffer" })).rejects.toThrow();
  });
});
