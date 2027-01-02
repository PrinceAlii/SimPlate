import { runwayWindComponents, type MetarReport } from "@simplate/providers";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, SETTINGS_KEY, effectiveServiceUrl, normalizeServiceUrl, readSettings, weatherEnabled, writeSettings } from "./config";
import { formatAge, formatObserved, formatRunwayWind, formatWind } from "./format";
import { REPORTS_KEY, loadReports, saveReports } from "./retention";
import { RUNWAYS_KEY, loadRunways, readRunwayForm, runwayKey, saveRunways } from "./runways";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    raw: (key: string) => values.get(key),
  };
}

describe("normalizeServiceUrl", () => {
  it("accepts https and drops the trailing slash", () => {
    expect(normalizeServiceUrl("https://cloud.example.test/")).toEqual({ ok: true, url: "https://cloud.example.test" });
    expect(normalizeServiceUrl("  https://cloud.example.test/api/  ")).toEqual({ ok: true, url: "https://cloud.example.test/api" });
  });

  it("accepts http only for a local development host", () => {
    expect(normalizeServiceUrl("http://localhost:8787")).toEqual({ ok: true, url: "http://localhost:8787" });
    expect(normalizeServiceUrl("http://127.0.0.1:8787/")).toEqual({ ok: true, url: "http://127.0.0.1:8787" });
    expect(normalizeServiceUrl("http://cloud.example.test")).toEqual({ ok: false, reason: "insecure" });
  });

  it("refuses credentials, a query, a fragment, other schemes and nonsense", () => {
    expect(normalizeServiceUrl("https://user:pw@cloud.example.test")).toEqual({ ok: false, reason: "not_plain" });
    expect(normalizeServiceUrl("https://cloud.example.test/?key=1")).toEqual({ ok: false, reason: "not_plain" });
    expect(normalizeServiceUrl("https://cloud.example.test/#x")).toEqual({ ok: false, reason: "not_plain" });
    expect(normalizeServiceUrl("javascript:alert(1)")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeServiceUrl("ftp://cloud.example.test")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeServiceUrl("cloud.example.test")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeServiceUrl("   ")).toEqual({ ok: false, reason: "empty" });
  });
});

describe("settings", () => {
  it("uses the pilot's address before the build's, and none when neither is valid", () => {
    expect(effectiveServiceUrl(DEFAULT_SETTINGS, undefined)).toBeNull();
    expect(effectiveServiceUrl(DEFAULT_SETTINGS, "https://build.example.test/")).toBe("https://build.example.test");
    expect(effectiveServiceUrl({ ...DEFAULT_SETTINGS, serviceUrl: "https://mine.example.test" }, "https://build.example.test")).toBe("https://mine.example.test");
    expect(effectiveServiceUrl(DEFAULT_SETTINGS, "not a url")).toBeNull();
  });

  it("turns weather on by default only when an address exists", () => {
    expect(weatherEnabled(DEFAULT_SETTINGS, null)).toBe(false);
    expect(weatherEnabled(DEFAULT_SETTINGS, "https://x.example.test")).toBe(true);
    expect(weatherEnabled({ ...DEFAULT_SETTINGS, weather: false }, "https://x.example.test")).toBe(false);
    expect(weatherEnabled({ ...DEFAULT_SETTINGS, weather: true }, null)).toBe(false);
  });

  it("round-trips and ignores stored junk", () => {
    const storage = memoryStorage();
    expect(readSettings(storage)).toEqual(DEFAULT_SETTINGS);
    const settings = { serviceUrl: "https://cloud.example.test", weather: false, network: "ivao" as const };
    expect(writeSettings(storage, settings)).toBe(true);
    expect(readSettings(storage)).toEqual(settings);
    expect(readSettings(memoryStorage({ [SETTINGS_KEY]: "not json" }))).toEqual(DEFAULT_SETTINGS);
    expect(readSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ serviceUrl: "javascript:1", weather: "yes", network: "other" }) }))).toEqual(DEFAULT_SETTINGS);
    expect(writeSettings(undefined, settings)).toBe(false);
  });
});

const report = (icao: string, observedAt: number, extra: Partial<MetarReport> = {}): MetarReport => ({
  icao,
  observedAt,
  rawText: `METAR ${icao} 010000Z 16012KT`,
  wind: { directionDeg: 160, speedKt: 12, gustKt: null, reference: "true" },
  temperatureC: 20,
  dewpointC: 10,
  altimeterHpa: 1013,
  visibility: "6+",
  source: { providerId: "weather", name: "Aviation Weather Center" },
  ...extra,
});

describe("retained reports", () => {
  it("keeps what it saved and checks what it reads", () => {
    const storage = memoryStorage();
    expect(loadReports(storage)).toEqual([]);
    const reports = [report("YSSY", 1000), report("YMML", 2000)];
    expect(saveReports(storage, reports)).toBe(true);
    expect(loadReports(storage)).toEqual([reports[1], reports[0]]);
    const tampered = JSON.stringify([report("YSSY", 1000), { ...report("YMML", 2000), rawText: "" }, "x", { icao: "YSSY" }]);
    expect(loadReports(memoryStorage({ [REPORTS_KEY]: tampered }))).toEqual([report("YSSY", 1000)]);
    expect(loadReports(memoryStorage({ [REPORTS_KEY]: "{" }))).toEqual([]);
  });

  it("keeps the newest 40", () => {
    const storage = memoryStorage();
    const many = Array.from({ length: 60 }, (_, i) => report(`Y${String(i).padStart(3, "0")}`, 1000 + i));
    saveReports(storage, many);
    const loaded = loadReports(storage);
    expect(loaded).toHaveLength(40);
    expect(loaded[0]?.icao).toBe("Y059");
  });
});

describe("runway entries", () => {
  it("reads the form with a side for the variation", () => {
    expect(readRunwayForm("340", "12.5", "east")).toEqual({ ok: true, value: { headingDeg: 340, variationDegEast: 12.5 } });
    expect(readRunwayForm("340", "12", "west")).toEqual({ ok: true, value: { headingDeg: 340, variationDegEast: -12 } });
    expect(readRunwayForm("0", "12", "east")).toEqual({ ok: false, field: "heading" });
    expect(readRunwayForm("361", "12", "east")).toEqual({ ok: false, field: "heading" });
    expect(readRunwayForm("", "12", "east")).toEqual({ ok: false, field: "heading" });
    expect(readRunwayForm("340", "", "east")).toEqual({ ok: false, field: "variation" });
    expect(readRunwayForm("340", "-3", "east")).toEqual({ ok: false, field: "variation" });
    expect(readRunwayForm("340", "181", "east")).toEqual({ ok: false, field: "variation" });
  });

  it("stores entries by airport and runway and drops bad keys and values", () => {
    const storage = memoryStorage();
    const table = { [runwayKey("yssy", "34l")]: { headingDeg: 337, variationDegEast: 12 } };
    expect(Object.keys(table)).toEqual(["YSSY/34L"]);
    expect(saveRunways(storage, table)).toBe(true);
    expect(loadRunways(storage)).toEqual(table);
    const junk = JSON.stringify({ "YSSY/34L": { headingDeg: 337, variationDegEast: 12 }, "YSSY/99": { headingDeg: 1, variationDegEast: 1 }, "YMML/16R": { headingDeg: "x", variationDegEast: 1 }, "bad": 1 });
    expect(Object.keys(loadRunways(memoryStorage({ [RUNWAYS_KEY]: junk })))).toEqual(["YSSY/34L"]);
  });
});

describe("text", () => {
  it("ages", () => {
    expect(formatAge(0)).toBe("0 seconds");
    expect(formatAge(1)).toBe("1 second");
    expect(formatAge(8)).toBe("8 seconds");
    expect(formatAge(60)).toBe("1 minute");
    expect(formatAge(59 * 60 + 59)).toBe("59 minutes");
    expect(formatAge(3600)).toBe("1 hour");
    expect(formatAge(2 * 3600 + 5 * 60)).toBe("2 h 5 min");
    expect(formatAge(26 * 3600)).toBe("1 day");
    expect(formatAge(3 * 86400 + 5)).toBe("3 days");
    expect(formatAge(-5)).toBe("0 seconds");
  });

  it("writes the observation time in UTC, with the date when it is not today", () => {
    const now = Date.UTC(2027, 0, 5, 3, 0);
    expect(formatObserved(Date.UTC(2027, 0, 5, 1, 30), now)).toBe("0130Z");
    expect(formatObserved(Date.UTC(2027, 0, 4, 23, 50), now)).toBe("2350Z 4 Jan");
  });

  it("writes wind", () => {
    expect(formatWind({ directionDeg: 70, speedKt: 12, gustKt: null, reference: "true" })).toBe("070°T 12 kt");
    expect(formatWind({ directionDeg: 70, speedKt: 12, gustKt: 18, reference: "true" })).toBe("070°T 12 kt gusting 18 kt");
    expect(formatWind({ directionDeg: 0, speedKt: 5, gustKt: null, reference: "true" })).toBe("360°T 5 kt");
    expect(formatWind({ directionDeg: null, speedKt: 3, gustKt: null, reference: "true" })).toBe("Variable 3 kt");
    expect(formatWind({ directionDeg: 200, speedKt: 0, gustKt: null, reference: "true" })).toBe("Calm");
    expect(formatWind({ directionDeg: 200, speedKt: 6, gustKt: null, reference: "magnetic" })).toBe("200°M 6 kt");
  });

  it("writes runway wind for a known heading and variation", () => {
    // Wind 160 true, runway 16 at 160 magnetic with 10 east: runway is 170 true, so the wind is 10 degrees left of the nose.
    const wind = { directionDeg: 160, speedKt: 20, gustKt: 30, reference: "true" as const };
    const result = runwayWindComponents(wind, { headingDeg: 160, reference: "magnetic" }, 10);
    expect(result).not.toBeNull();
    const text = formatRunwayWind(result!);
    expect(text.steady).toBe("Headwind 20 kt, Crosswind 3 kt from the left");
    expect(text.gust).toBe("Headwind 30 kt, Crosswind 5 kt from the left");
  });

  it("names a tailwind", () => {
    const result = runwayWindComponents({ directionDeg: 340, speedKt: 10, gustKt: null, reference: "true" }, { headingDeg: 160, reference: "true" });
    expect(formatRunwayWind(result!).steady).toBe("Tailwind 10 kt, Crosswind 0 kt");
  });

  it("gives no runway wind for a variable wind", () => {
    expect(runwayWindComponents({ directionDeg: null, speedKt: 3, gustKt: null, reference: "true" }, { headingDeg: 160, reference: "magnetic" }, 10)).toBeNull();
  });
});
