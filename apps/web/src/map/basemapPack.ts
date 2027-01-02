import { OPENFREEMAP_ATTRIBUTION_TEXT, OPENFREEMAP_DOWNLOAD_LIMITS, OPENFREEMAP_STYLE_URL, RETRY_RESERVE, isOpenFreeMapUrl } from "./basemap";
import type { LonLat } from "./geo";
import { planTiles, tilesBounds, tileUrl, type ZoomLevel } from "./tiles";

/**
 * Optional flight-area basemap for offline use (R11.3, task 5.2).
 *
 * Terms (docs/providers/openfreemap.md, "Offline"): every download runs on the user's device and
 * starts from the user's action. One download is at most 3,000 requests and 50 MB, with at most 4
 * requests in flight. Nothing is fetched from any other host, and nothing is shared or re-hosted.
 * A route too long for one download is saved up to the highest zoom level that fits.
 *
 * Storage: one Cache Storage cache per flight and revision. Downloads go into a new revision and
 * count as ready only once the manifest is written, so a failed or cancelled download leaves the
 * previous revision untouched.
 */

export interface CacheLike {
  put(request: string, response: Response): Promise<void>;
  match(request: string): Promise<Response | undefined>;
  keys(): Promise<readonly { url: string }[]>;
}

export interface CacheStorageLike {
  open(name: string): Promise<CacheLike>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface KeyValueLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PackDeps {
  caches: CacheStorageLike;
  fetch: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  /** Small marker per flight, so a cleared cache is reported as missing and not as never downloaded. */
  markers: KeyValueLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface FileEntry {
  path: string;
  sha256: string;
  bytes: number;
}

/**
 * The basemap group of `contracts/schemas/manifest.schema.json`, plus what a client needs around
 * it. The TileJSON file has no place in the contract group, so it is listed beside it.
 */
export interface BasemapManifest {
  schemaVersion: "1.0";
  packId: string;
  revision: number;
  flightId: string;
  createdAt: string;
  groups: {
    basemap: {
      bounds: [number, number, number, number];
      minZoom: number;
      maxZoom: number;
      sourceVersion: string;
      attribution: string[];
      style: FileEntry;
      glyphs: FileEntry[];
      sprites: FileEntry[];
      tiles: FileEntry[];
    };
  };
  tilejson: FileEntry[];
  /** Requests made and bytes stored by the download that made this revision. */
  totals: { requests: number; bytes: number };
  /** A higher zoom level within the source's range was left out to stay inside the download limits. */
  limited: boolean;
}

export type BasemapStatus =
  | { state: "none" }
  | { state: "ready"; manifest: BasemapManifest }
  /** A download was committed on this device and part of it is gone. */
  | { state: "missing"; manifest: BasemapManifest | null };

export type DownloadFailure = "no_positions" | "offline" | "rate_limited" | "service" | "invalid" | "too_large" | "storage_full" | "cancelled";

export type DownloadResult = { ok: true; manifest: BasemapManifest } | { ok: false; reason: DownloadFailure };

export interface DownloadProgress {
  /** Requests finished and requests planned, style and sprites included. */
  done: number;
  total: number;
  bytes: number;
}

const CACHE_PREFIX = "simplate-basemap|";
const MANIFEST_URL = "https://simplate.invalid/basemap-manifest.json";
const MARKER_PREFIX = "simplate.basemap.";
/** One response larger than this is refused. With 4 requests in flight, the overshoot past the byte limit stays within 4 of these. */
const MAX_FILE_BYTES = 1_250_000;
const MAX_JSON_BYTES = 1_250_000;
/** Kept free for the requests in flight when the limit is reached. */
const BYTE_MARGIN = OPENFREEMAP_DOWNLOAD_LIMITS.maxParallel * MAX_FILE_BYTES;
const GLYPH_RANGES = ["0-255", "256-511"] as const;
/** MapLibre requests this stack for a text layer that names none. */
const DEFAULT_FONT_STACK = "Open Sans Regular,Arial Unicode MS Regular";

export const cacheNameFor = (flightId: string, revision: number) => `${CACHE_PREFIX}${flightId}|${revision}`;

function revisionsOf(names: readonly string[], flightId: string): { name: string; revision: number }[] {
  const prefix = `${CACHE_PREFIX}${flightId}|`;
  return names
    .filter((name) => name.startsWith(prefix))
    .flatMap((name) => {
      const revision = Number(name.slice(prefix.length));
      return Number.isInteger(revision) && revision > 0 ? [{ name, revision }] : [];
    })
    .sort((a, b) => b.revision - a.revision);
}

/** One key for a URL, whichever way it was written. MapLibre leaves spaces in glyph URLs. */
export function cacheKey(url: string): string {
  return new URL(url).href;
}

// ---------------------------------------------------------------------------------------------
// Manifest

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFile(value: unknown): FileEntry | null {
  if (!isRecord(value)) return null;
  const { path, sha256, bytes } = value;
  if (typeof path !== "string" || !isOpenFreeMapUrl(path) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0) return null;
  return { path, sha256, bytes };
}

function parseFiles(value: unknown, minimum: number): FileEntry[] | null {
  if (!Array.isArray(value) || value.length < minimum) return null;
  const files = (value as unknown[]).map(parseFile);
  return files.every((file): file is FileEntry => file !== null) ? files : null;
}

/** Reads a stored manifest. Returns null for anything that is not a complete manifest of this version. */
export function parseManifest(value: unknown): BasemapManifest | null {
  if (!isRecord(value) || value["schemaVersion"] !== "1.0") return null;
  const { packId, revision, flightId, createdAt, groups, tilejson, totals, limited } = value;
  if (typeof packId !== "string" || typeof flightId !== "string" || typeof createdAt !== "string") return null;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1 || typeof limited !== "boolean") return null;
  if (!isRecord(groups) || !isRecord(groups["basemap"]) || !isRecord(totals)) return null;
  const b = groups["basemap"];
  const { bounds, minZoom, maxZoom, sourceVersion, attribution } = b;
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  if (typeof minZoom !== "number" || typeof maxZoom !== "number" || !Number.isInteger(minZoom) || !Number.isInteger(maxZoom) || minZoom > maxZoom) return null;
  if (typeof sourceVersion !== "string" || !Array.isArray(attribution) || !attribution.every((s) => typeof s === "string")) return null;
  const style = parseFile(b["style"]);
  const glyphs = parseFiles(b["glyphs"], 1);
  const sprites = parseFiles(b["sprites"], 1);
  const tiles = parseFiles(b["tiles"], 1);
  const tj = parseFiles(tilejson, 0);
  const requests = totals["requests"];
  const bytes = totals["bytes"];
  if (!style || !glyphs || !sprites || !tiles || !tj || typeof requests !== "number" || typeof bytes !== "number") return null;
  return {
    schemaVersion: "1.0",
    packId,
    revision,
    flightId,
    createdAt,
    groups: { basemap: { bounds: bounds as [number, number, number, number], minZoom, maxZoom, sourceVersion, attribution, style, glyphs, sprites, tiles } },
    tilejson: tj,
    totals: { requests, bytes },
    limited,
  };
}

function manifestFiles(manifest: BasemapManifest): FileEntry[] {
  const b = manifest.groups.basemap;
  return [b.style, ...manifest.tilejson, ...b.sprites, ...b.glyphs, ...b.tiles];
}

// ---------------------------------------------------------------------------------------------
// Reading what this device holds

async function readManifest(cache: CacheLike): Promise<BasemapManifest | null> {
  const response = await cache.match(MANIFEST_URL);
  if (!response) return null;
  try {
    return parseManifest(await response.json());
  } catch {
    return null;
  }
}

/**
 * What this device holds for a flight, judged from the stored files. The manifest lists every
 * file, and each one must still be in the cache. Content is hashed when it is downloaded, not again
 * here, so a file changed in place is not detected.
 */
export async function readBasemap(flightId: string, deps: Pick<PackDeps, "caches" | "markers">): Promise<BasemapStatus> {
  const marker = deps.markers.getItem(MARKER_PREFIX + flightId);
  for (const { name } of revisionsOf(await deps.caches.keys(), flightId)) {
    const cache = await deps.caches.open(name);
    const manifest = await readManifest(cache);
    if (!manifest) continue;
    const present = new Set((await cache.keys()).map((request) => request.url));
    const complete = manifestFiles(manifest).every((file) => present.has(cacheKey(file.path)));
    return complete ? { state: "ready", manifest } : { state: "missing", manifest };
  }
  return marker === null ? { state: "none" } : { state: "missing", manifest: null };
}

export async function removeBasemap(flightId: string, deps: Pick<PackDeps, "caches" | "markers">): Promise<void> {
  for (const { name } of revisionsOf(await deps.caches.keys(), flightId)) await deps.caches.delete(name);
  deps.markers.removeItem(MARKER_PREFIX + flightId);
}

// ---------------------------------------------------------------------------------------------
// Style reading

/** Font stacks the style's text layers ask for, as MapLibre writes them into glyph URLs. */
export function fontStacks(layers: readonly unknown[]): string[] {
  const stacks = new Set<string>();
  const literal = (value: unknown): string[][] => {
    if (!Array.isArray(value)) return [];
    const items = value as unknown[];
    if (items.length > 0 && items.every((item) => typeof item === "string") && !["literal", "get", "case", "match", "step", "interpolate"].includes(items[0] as string)) {
      return [items];
    }
    if (items[0] === "literal" && Array.isArray(items[1]) && (items[1] as unknown[]).every((item) => typeof item === "string")) return [items[1] as string[]];
    return items.flatMap(literal);
  };
  let anyTextLayer = false;
  for (const layer of layers) {
    if (!isRecord(layer) || !isRecord(layer["layout"])) continue;
    const layout = layer["layout"];
    if (layout["text-field"] === undefined) continue;
    anyTextLayer = true;
    const fonts = literal(layout["text-font"]);
    if (fonts.length === 0) stacks.add(DEFAULT_FONT_STACK);
    for (const stack of fonts) stacks.add(stack.join(","));
  }
  return anyTextLayer ? [...stacks] : [];
}

interface ParsedStyle {
  tileJsonUrls: string[];
  inlineTiles: { template: string; minzoom: number; maxzoom: number }[];
  sprite: string | null;
  glyphs: string | null;
  fonts: string[];
}

function parseStyle(value: unknown): ParsedStyle | null {
  if (!isRecord(value) || !isRecord(value["sources"]) || !Array.isArray(value["layers"])) return null;
  const tileJsonUrls: string[] = [];
  const inlineTiles: ParsedStyle["inlineTiles"] = [];
  for (const source of Object.values(value["sources"])) {
    if (!isRecord(source)) return null;
    // A source of another kind, or one off this host, could not be stored completely.
    if (source["type"] !== "vector") return null;
    if (typeof source["url"] === "string") {
      if (!isOpenFreeMapUrl(source["url"])) return null;
      tileJsonUrls.push(source["url"]);
    } else if (Array.isArray(source["tiles"]) && typeof source["tiles"][0] === "string") {
      const template = source["tiles"][0];
      if (!isOpenFreeMapUrl(template.replace(/\{[zxy]\}/g, "0"))) return null;
      inlineTiles.push({ template, minzoom: numberOr(source["minzoom"], 0), maxzoom: numberOr(source["maxzoom"], 14) });
    } else return null;
  }
  const sprite = value["sprite"];
  const glyphs = value["glyphs"];
  if (sprite !== undefined && (typeof sprite !== "string" || !isOpenFreeMapUrl(sprite))) return null;
  if (glyphs !== undefined && (typeof glyphs !== "string" || !isOpenFreeMapUrl(glyphs.replace("{fontstack}", "a").replace("{range}", "0-255")))) return null;
  return {
    tileJsonUrls,
    inlineTiles,
    sprite: typeof sprite === "string" ? sprite : null,
    glyphs: typeof glyphs === "string" ? glyphs : null,
    fonts: fontStacks(value["layers"]),
  };
}

const numberOr = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

/** The version part of a tile address such as `/planet/20270101_000000_pt/{z}/{x}/{y}.pbf`, or "unknown". */
export function sourceVersionOf(template: string): string {
  try {
    const parts = new URL(template.replace(/\{[zxy]\}/g, "0")).pathname.split("/").filter(Boolean);
    return template.endsWith("/{z}/{x}/{y}.pbf") || /\/\{z\}\/\{x\}\/\{y\}/.test(template) ? (parts[parts.length - 4] ?? "unknown") : "unknown";
  } catch {
    return "unknown";
  }
}

// ---------------------------------------------------------------------------------------------
// Download

/** Requests the style, TileJSON, sprites and glyphs take, as an allowance for the estimate shown before a download. */
const ASSET_ALLOWANCE = 24;

export interface BasemapPreview {
  minZoom: number;
  maxZoom: number;
  tiles: number;
  /** A higher zoom level would not fit in one download. */
  limited: boolean;
}

/** What a download would cover, from the route alone. The size is bounded by the download limit, not measured. */
export function previewBasemap(points: readonly LonLat[]): BasemapPreview | null {
  if (points.length === 0) return null;
  const plan = planTiles(points, {
    minZoom: 0,
    maxZoom: 14,
    maxTiles: OPENFREEMAP_DOWNLOAD_LIMITS.maxRequests - RETRY_RESERVE - ASSET_ALLOWANCE,
  });
  const top = plan.levels[plan.levels.length - 1];
  return top ? { minZoom: 0, maxZoom: top.z, tiles: plan.total, limited: plan.limited } : null;
}

class Stop extends Error {
  constructor(readonly reason: DownloadFailure) {
    super(reason);
  }
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function isQuota(error: unknown): boolean {
  return error instanceof Error && error.name === "QuotaExceededError";
}

export async function downloadBasemap(
  input: { flightId: string; points: readonly LonLat[] },
  deps: PackDeps,
  hooks: { onProgress?: (progress: DownloadProgress) => void; signal?: AbortSignal } = {},
): Promise<DownloadResult> {
  if (input.points.length === 0) return { ok: false, reason: "no_positions" };
  const limits = OPENFREEMAP_DOWNLOAD_LIMITS;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;

  // A cache with no manifest is the leftover of a download that did not finish.
  const committed: { name: string; revision: number }[] = [];
  for (const entry of revisionsOf(await deps.caches.keys(), input.flightId)) {
    if (await readManifest(await deps.caches.open(entry.name))) committed.push(entry);
    else await deps.caches.delete(entry.name);
  }
  const revision = (committed[0]?.revision ?? 0) + 1;
  const stagingName = cacheNameFor(input.flightId, revision);
  const staging = await deps.caches.open(stagingName);

  let requests = 0;
  /** Bytes received, counted against the limit. A discarded level still counts. */
  let transferred = 0;
  let doneRequests = 0;
  let plannedRequests = 0;
  const report = () => hooks.onProgress?.({ done: doneRequests, total: plannedRequests, bytes: transferred });
  const check = () => {
    if (hooks.signal?.aborted) throw new Stop("cancelled");
  };

  /** One GET, counted against the request limit. 204 and 404 mean an empty tile when `emptyOk`. */
  const get = async (url: string, maxBytes: number, emptyOk = false): Promise<{ data: ArrayBuffer; type: string }> => {
    for (let attempt = 0; ; attempt++) {
      check();
      requests += 1;
      if (requests > limits.maxRequests) throw new Stop("too_large");
      let response: Response;
      try {
        response = await deps.fetch(url, hooks.signal ? { signal: hooks.signal } : {});
      } catch {
        check();
        if (attempt === 0) {
          await sleep(300);
          continue;
        }
        throw new Stop("offline");
      }
      if (response.status === 429) throw new Stop("rate_limited");
      if (emptyOk && (response.status === 204 || response.status === 404)) return { data: new ArrayBuffer(0), type: "application/x-protobuf" };
      if (response.status >= 500 && attempt === 0) {
        await sleep(300);
        continue;
      }
      if (!response.ok) throw new Stop("service");
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > maxBytes) throw new Stop("invalid");
      const data = await response.arrayBuffer();
      if (data.byteLength > maxBytes) throw new Stop("invalid");
      transferred += data.byteLength;
      if (transferred > limits.maxBytes - BYTE_MARGIN) throw new Stop("too_large");
      return { data, type: response.headers.get("content-type") ?? "application/octet-stream" };
    }
  };

  const store = async (cache: CacheLike, url: string, data: ArrayBuffer, type: string): Promise<FileEntry> => {
    const key = cacheKey(url);
    await cache.put(key, new Response(data, { status: 200, headers: { "content-type": type } }));
    return { path: key, sha256: await sha256Hex(data), bytes: data.byteLength };
  };

  const json = (data: ArrayBuffer): unknown => {
    try {
      return JSON.parse(new TextDecoder().decode(data));
    } catch {
      throw new Stop("invalid");
    }
  };

  try {
    // ---- style, TileJSON, sprites, glyphs ----
    plannedRequests = 1;
    const styleResponse = await get(OPENFREEMAP_STYLE_URL, MAX_JSON_BYTES);
    const style = parseStyle(json(styleResponse.data));
    if (!style) throw new Stop("invalid");
    const styleFile = await store(staging, OPENFREEMAP_STYLE_URL, styleResponse.data, styleResponse.type);
    doneRequests += 1;

    const spriteUrls = style.sprite === null ? [] : [".json", ".png", "@2x.json", "@2x.png"].map((suffix) => `${style.sprite}${suffix}`);
    const glyphUrls =
      style.glyphs === null ? [] : style.fonts.flatMap((stack) => GLYPH_RANGES.map((range) => (style.glyphs ?? "").replace("{fontstack}", stack).replace("{range}", range)));
    plannedRequests = 1 + style.tileJsonUrls.length + spriteUrls.length + glyphUrls.length;
    if (plannedRequests > limits.maxRequests - RETRY_RESERVE) throw new Stop("invalid");
    report();

    const tilejson: FileEntry[] = [];
    const sources: { template: string; minzoom: number; maxzoom: number }[] = [...style.inlineTiles];
    for (const url of style.tileJsonUrls) {
      const response = await get(url, MAX_JSON_BYTES);
      const doc = json(response.data);
      const template: unknown = isRecord(doc) && Array.isArray(doc["tiles"]) ? (doc["tiles"] as unknown[])[0] : undefined;
      if (!isRecord(doc) || typeof template !== "string" || !/\{z\}.*\{x\}.*\{y\}/.test(template) || !isOpenFreeMapUrl(template.replace(/\{[zxy]\}/g, "0"))) throw new Stop("invalid");
      tilejson.push(await store(staging, url, response.data, response.type));
      sources.push({ template, minzoom: numberOr(doc["minzoom"], 0), maxzoom: numberOr(doc["maxzoom"], 14) });
      doneRequests += 1;
      report();
    }
    const source = sources[0];
    if (!source) throw new Stop("invalid");

    const sprites: FileEntry[] = [];
    for (const url of spriteUrls) {
      const response = await get(url, MAX_FILE_BYTES);
      sprites.push(await store(staging, url, response.data, response.type));
      doneRequests += 1;
      report();
    }
    const glyphs: FileEntry[] = [];
    for (const url of glyphUrls) {
      const response = await get(url, MAX_FILE_BYTES);
      glyphs.push(await store(staging, url, response.data, response.type));
      doneRequests += 1;
      report();
    }
    // The contract lists at least one sprite and one glyph file, so a style without either cannot be stored.
    if (sprites.length === 0 || glyphs.length === 0) throw new Stop("invalid");

    // ---- tiles ----
    const plan = planTiles(input.points, {
      minZoom: Math.max(0, Math.floor(source.minzoom)),
      maxZoom: Math.floor(source.maxzoom),
      maxTiles: limits.maxRequests - RETRY_RESERVE - requests,
    });
    if (plan.levels.length === 0) throw new Stop("too_large");
    plannedRequests = requests + plan.total;
    report();

    const tiles: FileEntry[] = [];
    const kept: ZoomLevel[] = [];
    let limited = plan.limited;
    let tileBytes = 0;
    let tileCount = 0;
    for (const level of plan.levels) {
      check();
      const average = tileCount > 0 ? tileBytes / tileCount : 0;
      // The projected size of this level from the tiles so far. A level that would not fit is left out.
      if (average > 0 && transferred + average * level.tiles.length > limits.maxBytes - BYTE_MARGIN) {
        limited = true;
        break;
      }
      const before = transferred;
      const fetched: { url: string; data: ArrayBuffer; type: string }[] = [];
      let failure: unknown = null;
      let next = 0;
      // Workers end at the first failure, and every one is awaited, so nothing is still running when the level is judged.
      const worker = async () => {
        while (failure === null && next < level.tiles.length) {
          const tile = level.tiles[next++];
          if (tile === undefined) return;
          const url = tileUrl(source.template, tile);
          try {
            const { data, type } = await get(url, MAX_FILE_BYTES, true);
            fetched.push({ url, data, type });
            doneRequests += 1;
            report();
          } catch (error) {
            failure ??= error;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(limits.maxParallel, level.tiles.length) }, worker));
      if (failure !== null) {
        // Over the size limit part way through a level: keep the levels before it.
        if (failure instanceof Stop && failure.reason === "too_large" && kept.length > 0) {
          doneRequests -= fetched.length;
          limited = true;
          break;
        }
        throw failure instanceof Error ? failure : new Stop("service");
      }
      for (const item of fetched) tiles.push(await store(staging, item.url, item.data, item.type));
      tileBytes += transferred - before;
      tileCount += level.tiles.length;
      kept.push(level);
    }
    const top = kept[kept.length - 1];
    if (!top) throw new Stop("too_large");
    const bounds = tilesBounds(top.tiles);
    if (!bounds) throw new Stop("too_large");

    const manifest: BasemapManifest = {
      schemaVersion: "1.0",
      packId: input.flightId,
      revision,
      flightId: input.flightId,
      createdAt: new Date(now()).toISOString(),
      groups: {
        basemap: {
          bounds,
          minZoom: kept[0]?.z ?? 0,
          maxZoom: top.z,
          sourceVersion: sourceVersionOf(source.template),
          attribution: [OPENFREEMAP_ATTRIBUTION_TEXT],
          style: styleFile,
          glyphs,
          sprites,
          tiles,
        },
      },
      tilejson,
      totals: { requests, bytes: [styleFile, ...tilejson, ...sprites, ...glyphs, ...tiles].reduce((sum, file) => sum + file.bytes, 0) },
      limited,
    };
    // The manifest goes in last. Before this, the new revision is not ready and the old one still is.
    await staging.put(MANIFEST_URL, new Response(JSON.stringify(manifest), { status: 200, headers: { "content-type": "application/json" } }));
    deps.markers.setItem(MARKER_PREFIX + input.flightId, JSON.stringify({ revision, createdAt: manifest.createdAt }));
    for (const old of committed) await deps.caches.delete(old.name);
    return { ok: true, manifest };
  } catch (error) {
    await deps.caches.delete(stagingName).catch(() => false);
    if (error instanceof Stop) return { ok: false, reason: error.reason };
    if (isQuota(error)) return { ok: false, reason: "storage_full" };
    return { ok: false, reason: "service" };
  }
}

// ---------------------------------------------------------------------------------------------
// Serving a stored basemap to MapLibre

export const PACK_PROTOCOL = "simplate-basemap";

/** The address MapLibre asks for instead of the provider's address while a stored basemap is in use. */
export function packAddress(url: string): string {
  return `${PACK_PROTOCOL}://${encodeURIComponent(url)}`;
}

export interface PackResponderDeps {
  caches: Pick<CacheStorageLike, "open">;
  fetch: (url: string) => Promise<Response>;
  online: () => boolean;
  /** Name of the cache to read, or null when no stored basemap is in use. */
  activeCache: () => string | null;
}

export type PackRequestType = "string" | "json" | "arrayBuffer" | "image" | undefined;

/**
 * Answers a MapLibre request from the stored basemap. A file that is not stored is fetched from
 * OpenFreeMap while online, which is ordinary use of the public instance, and is not kept.
 */
export function createPackResponder(deps: PackResponderDeps) {
  return async (params: { url: string; type?: PackRequestType }, abort?: AbortController): Promise<{ data: ArrayBuffer | string | object }> => {
    const original = decodeURIComponent(params.url.slice(PACK_PROTOCOL.length + 3));
    if (!isOpenFreeMapUrl(original)) throw new Error("Address is not part of the basemap");
    const name = deps.activeCache();
    let response: Response | undefined;
    if (name !== null) response = await (await deps.caches.open(name)).match(cacheKey(original));
    if (!response) {
      if (!deps.online()) throw new Error("Not in the downloaded area");
      response = await deps.fetch(original);
      if (abort?.signal.aborted) throw new Error("aborted");
      if (!response.ok) throw new Error(`Basemap request failed with ${response.status}`);
    }
    switch (params.type) {
      case "json":
        return { data: (await response.json()) as object };
      case "string":
        return { data: await response.text() };
      default:
        return { data: await response.arrayBuffer() };
    }
  };
}
