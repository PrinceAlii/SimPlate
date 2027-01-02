import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page, Route } from "@playwright/test";

/**
 * Stand-ins for every online service the map uses. Nothing in the tests reaches a live provider:
 * OpenFreeMap and the SimPlate provider proxy are answered here, and any other host that a test
 * touches is refused.
 */

const OFM = "https://tiles.openfreemap.org";
export const CLOUD = "https://cloud.simplate.test";

// A 1x1 transparent PNG, for the sprite sheet.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const STYLE = {
  version: 8,
  name: "synthetic",
  sources: { openmaptiles: { type: "vector", url: `${OFM}/planet` } },
  sprite: `${OFM}/sprites/synthetic/sprite`,
  glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`,
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#dfe7ec" } },
    { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water", paint: { "fill-color": "#b9d3e6" } },
    { id: "place", type: "symbol", source: "openmaptiles", "source-layer": "place", layout: { "text-field": "{name}", "text-font": ["Noto Sans Regular"] } },
  ],
};

export interface OpenFreeMapFake {
  /** Every URL requested from the fake OpenFreeMap, in order. */
  requests: string[];
  /** The most requests in flight at once. */
  maxInFlight: () => number;
  /** While true, every request fails as if the service were unreachable. */
  fail: (value: boolean) => void;
}

export async function fakeOpenFreeMap(target: Page | BrowserContext): Promise<OpenFreeMapFake> {
  const requests: string[] = [];
  let inFlight = 0;
  let max = 0;
  let failing = false;
  await target.route(`${OFM}/**`, async (route: Route) => {
    const url = route.request().url();
    requests.push(url);
    if (failing) return route.abort("connectionrefused");
    inFlight += 1;
    max = Math.max(max, inFlight);
    try {
      // A short delay lets requests overlap, so the parallel limit is observable.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const headers = { "access-control-allow-origin": "*" };
      const path = new URL(url).pathname;
      if (path === "/styles/liberty") return await route.fulfill({ json: STYLE, headers });
      if (path === "/planet") return await route.fulfill({ json: { tilejson: "3.0.0", tiles: [`${OFM}/planet/20270101_000000_pt/{z}/{x}/{y}.pbf`], minzoom: 0, maxzoom: 14 }, headers });
      if (path.endsWith(".json")) return await route.fulfill({ json: {}, headers });
      if (path.endsWith(".png")) return await route.fulfill({ body: PNG, contentType: "image/png", headers });
      // Tiles and glyph ranges: an empty body is a valid, empty tile.
      return await route.fulfill({ body: Buffer.alloc(0), contentType: "application/x-protobuf", headers });
    } finally {
      inFlight -= 1;
    }
  });
  return { requests, maxInFlight: () => max, fail: (value) => void (failing = value) };
}

interface Doc {
  provider: Record<string, unknown>;
  snapshot: Record<string, unknown>;
  stations: { icao: string; fetchedAt: number; report: Record<string, unknown> | null }[];
}

const golden = (path: string): Doc => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../contracts/golden/${path}`, import.meta.url)), "utf8")) as Doc;

export interface CloudFake {
  requests: string[];
  /** Set what the weather route answers. `report` is null for a station with no METAR. */
  weather: (answer: { status?: number; retryAfter?: number; reports?: Record<string, Partial<Record<string, unknown>> | null> }) => void;
  network: (answer: { status?: number; pilots?: number; feedAgeSeconds?: number }) => void;
}

/** The provider proxy, answering in the shape of the contract's golden documents. */
export async function fakeCloud(target: Page | BrowserContext, now: () => number = Date.now): Promise<CloudFake> {
  const requests: string[] = [];
  let weatherAnswer: Parameters<CloudFake["weather"]>[0] = {};
  let networkAnswer: Parameters<CloudFake["network"]>[0] = {};
  await target.route(`${CLOUD}/**`, async (route: Route) => {
    const url = new URL(route.request().url());
    requests.push(`${url.pathname}${url.search}`);
    const headers = { "access-control-allow-origin": "*" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-headers": "*" } });
    if (url.pathname === "/v1/providers/weather/metar") {
      if (weatherAnswer.status && weatherAnswer.status !== 200) {
        return route.fulfill({ status: weatherAnswer.status, json: { schemaVersion: "1.0", code: "rate_limited", remedy: "retry" }, headers: { ...headers, ...(weatherAnswer.retryAfter ? { "retry-after": String(weatherAnswer.retryAfter) } : {}) } });
      }
      const base = golden("provider-weather/valid/one_station.json");
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      base.stations = ids.map((icao) => {
        const override = weatherAnswer.reports?.[icao];
        const report = override === null ? null : { ...base.stations[0]?.report, icao, rawText: `METAR ${icao} 050130Z 16012KT 9999 SCT035 21/14 Q1019`, observedAt: now() - 8 * 60_000, ...override };
        return { icao, fetchedAt: now(), report };
      });
      return route.fulfill({ json: base, headers });
    }
    const network = /^\/v1\/providers\/network\/(vatsim|ivao)$/.exec(url.pathname)?.[1];
    if (network) {
      if (networkAnswer.status && networkAnswer.status !== 200) return route.fulfill({ status: networkAnswer.status, json: { schemaVersion: "1.0", code: "provider_unavailable", remedy: "retry" }, headers });
      const base = golden("provider-network/valid/vatsim.json");
      const feedUpdatedAt = now() - (networkAnswer.feedAgeSeconds ?? 6) * 1000;
      const count = networkAnswer.pilots ?? 3;
      base.provider = { ...base.provider, id: network, name: network === "vatsim" ? "VATSIM" : "IVAO", attribution: { text: network === "vatsim" ? "VATSIM" : "IVAO", url: null } };
      base.snapshot = {
        ...base.snapshot,
        network,
        feedUpdatedAt,
        fetchedAt: now(),
        pilots: Array.from({ length: count }, (_, i) => ({ callsign: `TST${100 + i}`, latitude: -34 + i * 0.4, longitude: 150 - i * 0.6, altitudeFt: 12000, groundspeedKt: 250, headingDeg: 200, lastUpdatedAt: feedUpdatedAt - 1000 })),
        controllers: [
          { callsign: "YSSY_TWR", frequencyMhz: 120.5, position: "TWR", lastUpdatedAt: feedUpdatedAt - 1000 },
          { callsign: "YBBB_CTR", frequencyMhz: 132.1, position: "CTR", lastUpdatedAt: feedUpdatedAt - 1000 },
        ],
        rejectedCount: 0,
      };
      return route.fulfill({ json: base, headers });
    }
    return route.fulfill({ status: 404, json: { schemaVersion: "1.0", code: "internal", remedy: "none" }, headers });
  });
  return { requests, weather: (a) => void (weatherAnswer = a), network: (a) => void (networkAnswer = a) };
}
