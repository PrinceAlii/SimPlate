import { describe, expect, it } from "vitest";
import { flightEngine } from "../flight/engine";
import type { LibraryItem } from "../storage/libraryStore";
import { chartIdFor } from "../storage/libraryStore";
import type { Footprint } from "./footprint";
import { FOOTPRINT_KEY, readFootprint, writeFootprint } from "./footprint";
import { formatBytes, freeBytes, readStorageInfo, requestPersistence } from "./quota";
import { chartReadiness, computeReadiness, flightChartHashes, readinessLabel, type ReadinessInput } from "./readiness";

const item = (n: number): LibraryItem => ({ sha256: String(n).repeat(64).slice(0, 64), name: `Plate ${n}.pdf`, size: 10, pageCount: 1, importedAt: "2027-01-01T00:00:00Z" });
const footprint = (over: Partial<Footprint> = {}): Footprint => ({ flights: 1, charts: [item(1), item(2)].map(({ sha256, name }) => ({ sha256, name })), shellReady: true, recordedAt: "2027-01-01T00:00:00Z", ...over });
const input = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({
  library: [item(1), item(2)],
  storedHashes: new Set([item(1).sha256, item(2).sha256]),
  flightCount: 1,
  footprint: footprint(),
  shell: { state: "ready", version: "v1" },
  shellLostAtLaunch: false,
  ...over,
});

describe("readiness from storage", () => {
  it("is ready when the files, charts and flights match the last record", () => {
    const readiness = computeReadiness(input());
    expect(readiness.lost).toBeNull();
    expect(readiness.charts).toEqual({ total: 2, ready: 2, missing: [] });
    expect(readinessLabel(readiness)).toBe("ready");
  });

  it("reports a library entry whose bytes are gone as missing, not lost", () => {
    const readiness = computeReadiness(input({ storedHashes: new Set([item(1).sha256]) }));
    expect(readiness.charts.ready).toBe(1);
    expect(readiness.charts.missing.map((c) => c.name)).toEqual(["Plate 2.pdf"]);
    expect(readiness.lost).toBeNull();
    expect(readinessLabel(readiness)).toBe("chartsMissing");
  });

  it("names charts and flights that the last record had and the database no longer has", () => {
    const readiness = computeReadiness(input({ library: [item(1)], storedHashes: new Set([item(1).sha256]), flightCount: 0 }));
    expect(readiness.lost).toEqual({ flights: 1, charts: [{ sha256: item(2).sha256, name: "Plate 2.pdf" }], shell: false });
    expect(readinessLabel(readiness)).toBe("chartsMissing");
  });

  it("reports lost flights on their own", () => {
    const readiness = computeReadiness(input({ flightCount: 0 }));
    expect(readinessLabel(readiness)).toBe("flightsMissing");
  });

  it("reports lost app files when the launch decided they were lost", () => {
    expect(computeReadiness(input({ shellLostAtLaunch: true })).lost?.shell).toBe(true);
    expect(computeReadiness(input({ shellLostAtLaunch: false })).lost).toBeNull();
  });

  it("finds no loss on a first launch", () => {
    expect(computeReadiness(input({ footprint: null, library: [], storedHashes: new Set(), flightCount: 0 })).lost).toBeNull();
  });

  it("puts the app files before the charts in the label", () => {
    const readiness = computeReadiness(input({ shell: { state: "incomplete" }, storedHashes: new Set() }));
    expect(readinessLabel(readiness)).toBe("notReady");
    expect(readinessLabel(computeReadiness(input({ shell: { state: "preparing" } })))).toBe("preparing");
    expect(readinessLabel(computeReadiness(input({ shell: { state: "unsupported" } })))).toBe("unavailable");
  });

  it("judges only a flight's own charts when given them", () => {
    const readiness = computeReadiness(input({ storedHashes: new Set([item(1).sha256]) }));
    const own = chartReadiness([{ sha256: item(1).sha256, name: "Plate 1.pdf" }], new Set([item(1).sha256]));
    expect(readinessLabel(readiness, own)).toBe("ready");
  });

  it("lists the open plate and linked pins of a flight", () => {
    const created = flightEngine.createManual({ departure: "YSSY", destination: "YMML", alternates: [] }, { id: "flt_abcdef123456", now: "2027-01-01T00:00:00Z" });
    if (!created.ok) throw new Error("flight");
    const library = [item(1), item(2), item(3)];
    let flight = flightEngine.pinChart(created.flight, { phase: "approach", chartId: chartIdFor(item(1).sha256), slotLabel: "ILS" });
    flight = flightEngine.openPlate(flight, { chartId: chartIdFor(item(3).sha256), assetSha256: item(3).sha256, page: 1 });
    expect(flightChartHashes(flight, library).map((c) => c.name).sort()).toEqual(["Plate 1.pdf", "Plate 3.pdf"]);
  });
});

describe("footprint record", () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  };

  it("round-trips and ignores malformed records", () => {
    const storage = memory();
    expect(readFootprint(storage)).toBeNull();
    expect(writeFootprint(footprint(), storage)).toBe(true);
    expect(readFootprint(storage)).toEqual(footprint());
    storage.setItem(FOOTPRINT_KEY, "{not json");
    expect(readFootprint(storage)).toBeNull();
    storage.setItem(FOOTPRINT_KEY, JSON.stringify({ flights: "x", charts: [], recordedAt: "t" }));
    expect(readFootprint(storage)).toBeNull();
  });

  it("reports a refused write instead of throwing", () => {
    const full = { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } };
    expect(writeFootprint(footprint(), full)).toBe(false);
  });
});

describe("storage estimate", () => {
  it("reads usage, quota and persistence", async () => {
    const info = await readStorageInfo({ estimate: () => Promise.resolve({ usage: 50, quota: 200 }), persisted: () => Promise.resolve(false), persist: () => Promise.resolve(true) });
    expect(info).toEqual({ usage: 50, quota: 200, persisted: false });
    expect(freeBytes(info)).toBe(150);
  });

  it("gives no free figure when the browser gives no estimate", async () => {
    const info = await readStorageInfo(undefined);
    expect(info).toEqual({ usage: null, quota: null, persisted: null });
    expect(freeBytes(info)).toBeUndefined();
  });

  it("treats a refused persistence request as not persisted", async () => {
    expect(await requestPersistence({ estimate: () => Promise.resolve({}), persisted: () => Promise.resolve(false), persist: () => Promise.reject(new Error("no")) })).toBe(false);
    expect(await requestPersistence(undefined)).toBe(false);
  });

  it("formats sizes in decimal units", () => {
    expect(formatBytes(0, "en-US")).toBe("0 B");
    expect(formatBytes(1500, "en-US")).toBe("1.5 KB");
    expect(formatBytes(12_345_678, "en-US")).toBe("12.3 MB");
    expect(formatBytes(2_100_000_000, "en-US")).toBe("2.1 GB");
    expect(formatBytes(250_000_000, "en-US")).toBe("250 MB");
  });
});
