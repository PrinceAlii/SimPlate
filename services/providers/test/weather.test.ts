import { describe, expect, it } from "vitest";
import {
  assessWeatherFreshness,
  createWeatherProvider,
  createWeatherService,
  parseMetarResponse,
  runwayWindComponents,
  type MetarWind,
} from "../src";
import { brokenJsonResponse, jsonResponse, metarEntry, queuedFetch, T0 } from "./helpers";
import { globalFetchSpy } from "./noLiveNetwork";

const OBS = Math.floor(Date.parse("2030-03-05T01:30:00Z") / 1000) * 1000;

describe("weather adapter", () => {
  it("requests METARs for the given stations through the injected fetch", async () => {
    const { fetch, calls } = queuedFetch(jsonResponse([metarEntry()]));
    const provider = createWeatherProvider({ fetch, now: () => T0 });
    const result = await provider.fetch({ icaoIds: ["ytst", "YTSU", "YTST"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://aviationweather.gov/api/data/metar?ids=YTST,YTSU&format=json");
    expect(result.ok).toBe(true);
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("uses a replacement base URL and passes headers", async () => {
    const { fetch, calls } = queuedFetch(jsonResponse([]));
    const provider = createWeatherProvider({
      fetch,
      now: () => T0,
      baseUrl: "https://proxy.test",
      headers: { "user-agent": "SimPlate-test" },
    });
    await provider.fetch({ icaoIds: ["YTST"] });
    expect(calls[0]?.url.startsWith("https://proxy.test/api/data/metar?")).toBe(true);
    expect(calls[0]?.init?.headers).toEqual({ "user-agent": "SimPlate-test" });
  });

  it("rejects malformed station identifiers before any request", async () => {
    const { fetch, calls } = queuedFetch(jsonResponse([]));
    const provider = createWeatherProvider({ fetch });
    await expect(provider.fetch({ icaoIds: ["YT"] })).rejects.toThrow(RangeError);
    await expect(provider.fetch({ icaoIds: [] })).rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });

  it("takes the observation time from the source field, not from receipt (VC-PROV-2)", async () => {
    const { fetch } = queuedFetch(jsonResponse([metarEntry()]));
    const result = await createWeatherProvider({ fetch, now: () => T0 }).fetch({ icaoIds: ["YTST"] });
    if (!result.ok) throw new Error("expected success");
    const report = result.data.reports[0];
    expect(report?.observedAt).toBe(OBS);
    expect(report?.observedAt).not.toBe(T0);
    expect(report?.source.name).toBe("Aviation Weather Center");
    expect(report?.wind).toEqual({ directionDeg: 160, speedKt: 12, gustKt: null, reference: "true" });
    expect(report?.altimeterHpa).toBe(1019);
    expect(report?.visibility).toBe("6+");
  });

  it("decodes variable wind and gusts", () => {
    const data = parseMetarResponse([
      metarEntry({ wdir: "VRB", wspd: 3 }),
      metarEntry({ icaoId: "YTSU", wdir: 270, wspd: 18, wgst: 27 }),
    ]);
    expect(data?.reports[0]?.wind).toMatchObject({ directionDeg: null, speedKt: 3 });
    expect(data?.reports[1]?.wind).toMatchObject({ directionDeg: 270, speedKt: 18, gustKt: 27 });
  });

  it("drops entries without a usable observation time and counts them", () => {
    const data = parseMetarResponse([
      metarEntry(),
      metarEntry({ obsTime: undefined }),
      metarEntry({ obsTime: "1798795800" }),
      metarEntry({ icaoId: "<b>" }),
      metarEntry({ rawOb: "" }),
      "text",
      null,
    ]);
    expect(data?.reports).toHaveLength(1);
    expect(data?.rejectedCount).toBe(6);
  });

  it("treats a 204 as no data, and other bodies as an invalid response", async () => {
    const empty = await createWeatherProvider({ fetch: queuedFetch(jsonResponse(null, { status: 204 })).fetch }).fetch({
      icaoIds: ["YTST"],
    });
    expect(empty).toMatchObject({ ok: true, data: { reports: [], rejectedCount: 0 } });
    const odd = await createWeatherProvider({ fetch: queuedFetch(jsonResponse({ error: "x" })).fetch }).fetch({
      icaoIds: ["YTST"],
    });
    expect(odd).toMatchObject({ ok: false, error: { code: "invalid_response" } });
    const broken = await createWeatherProvider({ fetch: queuedFetch(brokenJsonResponse()).fetch }).fetch({
      icaoIds: ["YTST"],
    });
    expect(broken).toMatchObject({ ok: false, error: { code: "invalid_response" } });
  });

  it("maps failures to codes without carrying the response body", async () => {
    const http = await createWeatherProvider({
      fetch: queuedFetch(jsonResponse({ secret: "body" }, { status: 503 })).fetch,
    }).fetch({ icaoIds: ["YTST"] });
    expect(http).toMatchObject({ ok: false, error: { code: "http_error", status: 503 } });
    expect(JSON.stringify(http)).not.toContain("secret");
    const limited = await createWeatherProvider({
      fetch: queuedFetch(jsonResponse({}, { status: 429, headers: { "retry-after": "30" } })).fetch,
    }).fetch({ icaoIds: ["YTST"] });
    expect(limited).toMatchObject({ ok: false, error: { code: "rate_limited", retryAfterSeconds: 30 } });
    const offline = await createWeatherProvider({ fetch: queuedFetch(new TypeError("fetch failed")).fetch }).fetch({
      icaoIds: ["YTST"],
    });
    expect(offline).toMatchObject({ ok: false, error: { code: "offline" } });
  });

  it("times out a request that never answers", async () => {
    const provider = createWeatherProvider({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      timeoutMs: 10,
    });
    expect(await provider.fetch({ icaoIds: ["YTST"] })).toMatchObject({ ok: false, error: { code: "timeout" } });
  });

  it("reports a caller abort as aborted", async () => {
    const controller = new AbortController();
    const provider = createWeatherProvider({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          controller.abort();
        }),
    });
    expect(await provider.fetch({ icaoIds: ["YTST"] }, { signal: controller.signal })).toMatchObject({
      ok: false,
      error: { code: "aborted" },
    });
  });
});

describe("weather freshness (VC-PROV-2)", () => {
  it("measures age from the observation time", () => {
    expect(assessWeatherFreshness(OBS, OBS + 35 * 60_000)).toEqual({ ageSeconds: 2100, state: "current" });
  });

  it("becomes stale after 90 minutes by default and at a given limit", () => {
    expect(assessWeatherFreshness(OBS, OBS + 90 * 60_000).state).toBe("current");
    expect(assessWeatherFreshness(OBS, OBS + 90 * 60_000 + 1000).state).toBe("stale");
    expect(assessWeatherFreshness(OBS, OBS + 31 * 60_000, 30 * 60).state).toBe("stale");
  });

  it("counts an observation ahead of the clock as age zero", () => {
    expect(assessWeatherFreshness(OBS + 60_000, OBS).ageSeconds).toBe(0);
  });
});

describe("runway wind components", () => {
  const wind = (directionDeg: number | null, speedKt: number, gustKt: number | null = null): MetarWind => ({
    directionDeg,
    speedKt,
    gustKt,
    reference: "true",
  });
  const rwy16 = { headingDeg: 160, reference: "true" } as const;

  it("gives a pure headwind", () => {
    const c = runwayWindComponents(wind(160, 10), rwy16);
    expect(c?.steady.headwindKt).toBeCloseTo(10);
    expect(c?.steady.crosswindKt).toBe(0);
    expect(c?.steady.crosswindFrom).toBeNull();
  });

  it("gives a tailwind as a negative headwind", () => {
    expect(runwayWindComponents(wind(340, 10), rwy16)?.steady.headwindKt).toBeCloseTo(-10);
  });

  it("names the crosswind side looking along the runway", () => {
    const right = runwayWindComponents(wind(250, 10), rwy16)?.steady;
    expect(right?.crosswindKt).toBeCloseTo(10);
    expect(right?.crosswindFrom).toBe("right");
    expect(right?.headwindKt).toBeCloseTo(0);
    const left = runwayWindComponents(wind(70, 10), rwy16)?.steady;
    expect(left?.crosswindFrom).toBe("left");
    // Runway 36, wind from 090 comes from the right.
    expect(runwayWindComponents(wind(90, 10), { headingDeg: 360, reference: "true" })?.steady.crosswindFrom).toBe("right");
  });

  it("handles a 30 degree offset across north", () => {
    const c = runwayWindComponents(wind(350, 20), { headingDeg: 20, reference: "true" });
    expect(c?.steady.headwindKt).toBeCloseTo(20 * Math.cos((30 * Math.PI) / 180));
    expect(c?.steady.crosswindKt).toBeCloseTo(10);
    expect(c?.steady.crosswindFrom).toBe("left");
  });

  it("computes gust components separately", () => {
    const c = runwayWindComponents(wind(250, 10, 20), rwy16);
    expect(c?.steady.crosswindKt).toBeCloseTo(10);
    expect(c?.gust?.crosswindKt).toBeCloseTo(20);
  });

  it("returns zero for calm and null for variable direction", () => {
    expect(runwayWindComponents(wind(0, 0), rwy16)?.steady).toEqual({ headwindKt: 0, crosswindKt: 0, crosswindFrom: null });
    expect(runwayWindComponents(wind(null, 3), rwy16)).toBeNull();
  });

  it("converts a magnetic runway heading with the given variation", () => {
    const magneticRunway = { headingDeg: 160, reference: "magnetic" } as const;
    // Variation 12 degrees east: runway true heading 172.
    const c = runwayWindComponents(wind(172, 10), magneticRunway, 12);
    expect(c?.steady.headwindKt).toBeCloseTo(10);
    expect(c?.steady.crosswindKt).toBe(0);
    expect(runwayWindComponents(wind(172, 10), magneticRunway)).toBeNull();
  });
});

describe("weather service retention (VC-PROV-3)", () => {
  const station = "YTST";

  it("keeps the last report when the feed fails, and keeps ageing it", async () => {
    let clock = OBS + 10 * 60_000;
    const { fetch } = queuedFetch(jsonResponse([metarEntry()]), jsonResponse({}, { status: 503 }));
    const service = createWeatherService({
      provider: createWeatherProvider({ fetch, now: () => clock }),
      now: () => clock,
    });
    const first = await service.refresh([station]);
    expect(first[0]?.feed).toMatchObject({ state: "ok", error: null });
    expect(first[0]?.freshness).toEqual({ ageSeconds: 600, state: "current" });

    clock = OBS + 120 * 60_000;
    const second = await service.refresh([station]);
    expect(second[0]?.report?.observedAt).toBe(OBS);
    expect(second[0]?.feed).toMatchObject({ state: "failed", error: "http_error", lastSuccessAt: OBS + 10 * 60_000 });
    expect(second[0]?.freshness).toEqual({ ageSeconds: 7200, state: "stale" });
  });

  it("keeps the report through offline and empty answers", async () => {
    const { fetch } = queuedFetch(
      jsonResponse([metarEntry()]),
      new TypeError("fetch failed"),
      jsonResponse(null, { status: 204 }),
    );
    const service = createWeatherService({ provider: createWeatherProvider({ fetch }), now: () => OBS + 60_000 });
    await service.refresh([station]);
    const offline = await service.refresh([station]);
    expect(offline[0]?.report?.observedAt).toBe(OBS);
    expect(offline[0]?.feed.state).toBe("failed");
    const empty = await service.refresh([station]);
    expect(empty[0]?.report?.observedAt).toBe(OBS);
    expect(empty[0]?.feed.state).toBe("ok");
  });

  it("never replaces a newer report with an older one", async () => {
    const newer = metarEntry({ obsTime: OBS / 1000 + 1800, rawOb: "METAR YTST 050200Z 18008KT" });
    const { fetch } = queuedFetch(jsonResponse([newer]), jsonResponse([metarEntry()]));
    const service = createWeatherService({ provider: createWeatherProvider({ fetch }), now: () => OBS + 3_600_000 });
    await service.refresh([station]);
    await service.refresh([station]);
    expect(service.get(station).report?.observedAt).toBe(OBS + 1_800_000);
  });

  it("picks the latest of several reports in one answer", async () => {
    const later = metarEntry({ obsTime: OBS / 1000 + 1800 });
    const { fetch } = queuedFetch(jsonResponse([metarEntry(), later]));
    const service = createWeatherService({ provider: createWeatherProvider({ fetch }), now: () => OBS });
    await service.refresh([station]);
    expect(service.get(station).report?.observedAt).toBe(OBS + 1_800_000);
  });

  it("reports no report for an unknown station, and restores persisted reports", async () => {
    const { fetch } = queuedFetch(jsonResponse([metarEntry()]));
    const provider = createWeatherProvider({ fetch });
    const service = createWeatherService({ provider, now: () => OBS });
    expect(service.get("YZZZ")).toEqual({
      icao: "YZZZ",
      report: null,
      freshness: null,
      feed: { state: "never", lastAttemptAt: null, lastSuccessAt: null, error: null },
    });
    await service.refresh([station]);
    const restored = createWeatherService({ provider, now: () => OBS + 3_600_000, initial: service.reports() });
    expect(restored.get(station).report?.observedAt).toBe(OBS);
    expect(restored.get(station).freshness?.ageSeconds).toBe(3600);
    expect(restored.get(station).feed.state).toBe("never");
  });

  it("does not keep a report for a station that was not requested", async () => {
    const { fetch } = queuedFetch(jsonResponse([metarEntry({ icaoId: "YTSU" })]));
    const service = createWeatherService({ provider: createWeatherProvider({ fetch }), now: () => OBS });
    await service.refresh([station]);
    expect(service.reports()).toHaveLength(0);
  });
});
