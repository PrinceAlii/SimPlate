import { describe, expect, it } from "vitest";
import { POLICIES } from "../../src/providers/config";
import { createGate } from "../../src/providers/gate";
import { guardedFetch } from "../../src/providers/upstream";
import { json, metarEntry, MemoryKv, scriptedFetcher, T0, vatsimFeed, ivaoFeed, type Answer } from "../support/providers";

const SECOND = 1000;

function setup(...answers: Answer[]) {
  const kv = new MemoryKv();
  const clock = { now: T0 };
  const upstream = scriptedFetcher(...answers);
  const open = () => createGate({ storage: kv, now: () => clock.now, fetcher: upstream.fetcher });
  return { kv, clock, upstream, gate: open(), open };
}

const metars = (...ids: string[]) => json(ids.map((id) => metarEntry(id)));

describe("weather gate: upstream request", () => {
  it("asks the fixed host for the sorted stations, with a generic client name and nothing else", async () => {
    const { gate, upstream } = setup(metars("YMML", "YSSY"));
    const outcome = await gate.metar(["YMML", "YSSY"]);
    expect(upstream.calls).toHaveLength(1);
    expect(upstream.calls[0]?.url).toBe("https://aviationweather.gov/api/data/metar?ids=YMML,YSSY&format=json");
    expect(upstream.calls[0]?.init).toEqual({
      method: "GET",
      redirect: "manual",
      headers: { accept: "application/json", "user-agent": "SimPlate" },
      signal: expect.any(AbortSignal) as AbortSignal,
    });
    expect(outcome).toMatchObject({ ok: true });
    if (!outcome.ok) return;
    expect(outcome.stations.map((s) => [s.icao, s.report?.icao, s.fetchedAt])).toEqual([
      ["YMML", "YMML", T0],
      ["YSSY", "YSSY", T0],
    ]);
  });

  it("keeps only the newest report per requested station and ignores other stations", async () => {
    const older = metarEntry("YSSY", { obsTime: 1_000, rawOb: "METAR YSSY OLDER" });
    const newer = metarEntry("YSSY", { obsTime: 2_000, rawOb: "METAR YSSY NEWER" });
    const { gate } = setup(json([older, newer, metarEntry("YBBN")]));
    const outcome = await gate.metar(["YSSY"]);
    expect(outcome.ok && outcome.stations).toEqual([
      expect.objectContaining({ icao: "YSSY", report: expect.objectContaining({ rawText: "METAR YSSY NEWER" }) as unknown }),
    ]);
  });

  it("returns a null report for a station the provider has nothing for, and caches that answer", async () => {
    const { gate, upstream } = setup(new Response(null, { status: 204 }));
    const first = await gate.metar(["YZZZ"]);
    const second = await gate.metar(["YZZZ"]);
    expect(first.ok && first.stations).toEqual([{ icao: "YZZZ", fetchedAt: T0, report: null }]);
    expect(second).toEqual(first);
    expect(upstream.calls).toHaveLength(1);
  });

  it("refuses input that is not a validated station list, without calling the provider", async () => {
    const { gate, upstream } = setup(metars("YSSY"));
    for (const ids of [[], ["yssy"], ["YSS"], ["YSSY", "YSSY"], Array.from({ length: 21 }, (_, i) => `Y${String(i).padStart(3, "0")}`)]) {
      expect(await gate.metar(ids)).toEqual({ ok: false, reason: "internal", retryAfterSeconds: null });
    }
    expect(await gate.network("nope" as "vatsim")).toEqual({ ok: false, reason: "internal", retryAfterSeconds: null });
    expect(upstream.calls).toEqual([]);
  });
});

describe("weather gate: cache", () => {
  it("serves a station from cache for the minimum refresh interval, then asks again", async () => {
    const { gate, clock, upstream } = setup(metars("YSSY"));
    await gate.metar(["YSSY"]);
    clock.now += 59 * SECOND;
    const cached = await gate.metar(["YSSY"]);
    expect(upstream.calls).toHaveLength(1);
    expect(cached.ok && cached.maxAgeSeconds).toBe(1);
    clock.now += 1 * SECOND;
    await gate.metar(["YSSY"]);
    expect(upstream.calls).toHaveLength(2);
    expect(POLICIES.weather.ttlMs).toBe(60_000);
  });

  it("asks only for stations that are not cached, and shares the cache between requests", async () => {
    const { gate, upstream } = setup(metars("YSSY"), metars("YMML"));
    await gate.metar(["YSSY"]);
    const both = await gate.metar(["YMML", "YSSY"]);
    expect(upstream.calls.map((c) => c.url)).toEqual([
      "https://aviationweather.gov/api/data/metar?ids=YSSY&format=json",
      "https://aviationweather.gov/api/data/metar?ids=YMML&format=json",
    ]);
    expect(both.ok && both.stations.map((s) => s.icao)).toEqual(["YMML", "YSSY"]);
  });

  it("makes one upstream request for concurrent callers of the same station", async () => {
    let release: (r: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => (release = resolve));
    const { gate, upstream } = setup(() => held);
    const all = Promise.all([gate.metar(["YSSY"]), gate.metar(["YSSY"]), gate.metar(["YSSY"])]);
    await Promise.resolve();
    release(metars("YSSY"));
    const results = await all;
    expect(upstream.calls).toHaveLength(1);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it("keeps cache and budget when the object restarts on the same storage", async () => {
    const { gate, open, upstream, kv } = setup(metars("YSSY"));
    await gate.metar(["YSSY"]);
    const restarted = open();
    await restarted.metar(["YSSY"]);
    expect(upstream.calls).toHaveLength(1);
    expect(kv.data.has("gate")).toBe(true);
  });

  it("removes expired stations from storage", async () => {
    const { gate, clock, kv } = setup(metars("YSSY"), metars("YMML"));
    await gate.metar(["YSSY"]);
    clock.now += 61 * SECOND;
    await gate.metar(["YMML"]);
    expect([...kv.data.keys()].filter((k) => k.startsWith("w:"))).toEqual(["w:YMML"]);
  });

  it("treats a stored time ahead of the clock as expired", async () => {
    const { gate, clock, upstream } = setup(metars("YSSY"));
    await gate.metar(["YSSY"]);
    clock.now -= 10 * SECOND;
    await gate.metar(["YSSY"]);
    expect(upstream.calls).toHaveLength(2);
  });
});

describe("weather gate: shared upstream budget", () => {
  const station = (n: number) => `Y${String(n).padStart(3, "0")}`;

  it("allows a burst of 5 provider requests, then 30 a minute, and says when to come back", async () => {
    const { gate, clock, upstream } = setup(json([]));
    for (let i = 0; i < 5; i += 1) expect((await gate.metar([station(i)])).ok).toBe(true);
    const denied = await gate.metar([station(5)]);
    expect(denied).toEqual({ ok: false, reason: "budget", retryAfterSeconds: 2 });
    expect(upstream.calls).toHaveLength(5);
    clock.now += 2 * SECOND;
    expect((await gate.metar([station(5)])).ok).toBe(true);
    expect(upstream.calls).toHaveLength(6);
    // 30 a minute sustained stays under the provider's published 100 a minute.
    expect(POLICIES.weather.budget.refillPerSecond * 60).toBeLessThan(100);
  });

  it("does not charge the budget for a request answered from cache", async () => {
    const { gate, upstream } = setup(json([]));
    await gate.metar(["YSSY"]);
    for (let i = 0; i < 50; i += 1) await gate.metar(["YSSY"]);
    expect(upstream.calls).toHaveLength(1);
  });
});

describe("weather gate: provider failures", () => {
  const fail = (...answers: Answer[]) => setup(...answers);

  it.each([
    ["an unreachable provider", new Error("socket closed"), 60],
    ["a 500", new Response("INTERNAL DETAIL", { status: 500 }), 60],
    ["a 429 without Retry-After", new Response(null, { status: 429 }), 60],
    ["a 429 with Retry-After", new Response(null, { status: 429, headers: { "retry-after": "120" } }), 120],
  ])("pauses every request to the provider after %s", async (_name, answer, pause) => {
    const { gate, clock, upstream } = fail(answer, metars("YSSY"));
    expect(await gate.metar(["YSSY"])).toEqual({ ok: false, reason: "upstream", retryAfterSeconds: pause });
    clock.now += (pause - 1) * SECOND;
    expect(await gate.metar(["YMML"])).toEqual({ ok: false, reason: "blocked", retryAfterSeconds: 1 });
    expect(upstream.calls).toHaveLength(1);
    clock.now += 1 * SECOND;
    expect((await gate.metar(["YMML"])).ok).toBe(true);
    expect(upstream.calls).toHaveLength(2);
  });

  it("does not pause other requests for an answer about one request (4xx, unreadable body)", async () => {
    const { gate, upstream } = fail(new Response("no", { status: 400 }), new Response("<html>", { status: 200 }), metars("YMML"));
    expect(await gate.metar(["YAAA"])).toEqual({ ok: false, reason: "upstream", retryAfterSeconds: null });
    expect(await gate.metar(["YBBB"])).toEqual({ ok: false, reason: "upstream", retryAfterSeconds: null });
    expect((await gate.metar(["YMML"])).ok).toBe(true);
    expect(upstream.calls).toHaveLength(3);
  });

  it("keeps the pause across a restart and never caches a failure", async () => {
    const { gate, open, upstream } = fail(new Error("down"), metars("YSSY"));
    await gate.metar(["YSSY"]);
    expect(await open().metar(["YSSY"])).toEqual({ ok: false, reason: "blocked", retryAfterSeconds: 60 });
    expect(upstream.calls).toHaveLength(1);
  });

  it("does not let a stored pause far in the future outlast one hour", async () => {
    const { gate, kv, clock } = fail(metars("YSSY"));
    kv.data.set("gate", { tokens: 5, at: T0, blockedUntil: T0 + 10 * 24 * 3600 * SECOND });
    expect(await gate.metar(["YSSY"])).toEqual({ ok: false, reason: "blocked", retryAfterSeconds: 3600 });
    clock.now += 3600 * SECOND;
    expect((await gate.metar(["YSSY"])).ok).toBe(true);
  });

  it("fails as internal, without detail, when storage fails", async () => {
    const kv = new MemoryKv();
    kv.getMany = () => Promise.reject(new Error("SENTINEL storage detail"));
    const gate = createGate({ storage: kv, now: () => T0, fetcher: scriptedFetcher(metars("YSSY")).fetcher });
    expect(await gate.metar(["YSSY"])).toEqual({ ok: false, reason: "internal", retryAfterSeconds: null });
  });
});

describe("network gate", () => {
  it.each([
    ["vatsim", "https://data.vatsim.net/v3/vatsim-data.json", () => json(vatsimFeed(T0 - 5_000))],
    ["ivao", "https://api.ivao.aero/v2/tracker/whazzup", () => json(ivaoFeed(T0 - 5_000))],
  ] as const)("%s: one request per 15 seconds for every caller, to its own fixed URL", async (id, url, feed) => {
    const { gate, clock, upstream } = setup(feed());
    const first = await gate.network(id);
    expect(upstream.calls.map((c) => c.url)).toEqual([url]);
    clock.now += 14 * SECOND;
    const second = await gate.network(id);
    expect(upstream.calls).toHaveLength(1);
    expect(second).toEqual({ ...first, maxAgeSeconds: 1 });
    clock.now += 1 * SECOND;
    await gate.network(id);
    expect(upstream.calls).toHaveLength(2);
    expect(POLICIES[id].ttlMs).toBe(15_000);
  });

  it("returns the adapter's snapshot, without member ids, names or flight plans", async () => {
    const { gate } = setup(json(vatsimFeed(T0 - 5_000)));
    const outcome = await gate.network("vatsim");
    expect(outcome.ok).toBe(true);
    const text = JSON.stringify(outcome);
    expect(text).toContain("TST101");
    for (const secret of ["Invented Pilot One", "Invented Controller", "1000001", "1000003", "INVENTED REMARKS", "flight_plan"]) {
      expect(text).not.toContain(secret);
    }
    const ivao = await setup(json(ivaoFeed(T0 - 5_000))).gate.network("ivao");
    for (const secret of ["2000001", "2000003", "INVENTED IVAO REMARKS", "flightPlan"]) expect(JSON.stringify(ivao)).not.toContain(secret);
  });

  it("does not ask again inside the minimum interval after a failure, and pauses after an outage", async () => {
    const { gate, clock, upstream } = setup(new Error("down"), json(vatsimFeed(T0)));
    expect(await gate.network("vatsim")).toEqual({ ok: false, reason: "upstream", retryAfterSeconds: 15 });
    clock.now += 14 * SECOND;
    expect(await gate.network("vatsim")).toEqual({ ok: false, reason: "blocked", retryAfterSeconds: 1 });
    clock.now += 1 * SECOND;
    expect((await gate.network("vatsim")).ok).toBe(true);
    expect(upstream.calls).toHaveLength(2);
  });

  it("enforces the minimum interval even when the provider answers 4xx", async () => {
    const { gate, clock, upstream } = setup(new Response("no", { status: 403 }), json(vatsimFeed(T0)));
    expect(await gate.network("vatsim")).toEqual({ ok: false, reason: "upstream", retryAfterSeconds: null });
    expect(await gate.network("vatsim")).toEqual({ ok: false, reason: "budget", retryAfterSeconds: 15 });
    clock.now += 15 * SECOND;
    expect((await gate.network("vatsim")).ok).toBe(true);
    expect(upstream.calls).toHaveLength(2);
  });

  it("keeps the two networks' caches and budgets apart", async () => {
    const { gate, upstream } = setup(json(vatsimFeed(T0)));
    await gate.network("vatsim");
    await setup(json(ivaoFeed(T0))).gate.network("ivao");
    expect(upstream.calls).toHaveLength(1);
  });
});

describe("guardedFetch", () => {
  const ok = () => scriptedFetcher(json([]));

  it("reaches only the provider's own https host on the default port", async () => {
    const { fetcher, calls } = ok();
    const fetch = guardedFetch("weather", fetcher);
    await fetch("https://aviationweather.gov/api/data/metar?ids=YSSY&format=json");
    expect(calls).toHaveLength(1);
    for (const url of [
      "http://aviationweather.gov/api/data/metar",
      "https://aviationweather.gov:8443/api/data/metar",
      "https://aviationweather.gov.evil.test/api/data/metar",
      "https://evil.test/api/data/metar",
      "https://user:pass@aviationweather.gov/api/data/metar",
      "https://data.vatsim.net/v3/vatsim-data.json",
      "//aviationweather.gov/api",
      "not a url",
    ]) {
      await expect(fetch(url), url).rejects.toThrow("upstream_refused");
    }
    expect(calls).toHaveLength(1);
  });

  it("does not follow redirects and ignores headers an adapter passes in", async () => {
    const { fetcher, calls } = ok();
    await guardedFetch("vatsim", fetcher)("https://data.vatsim.net/v3/vatsim-data.json", { headers: { cookie: "x=1", "x-forwarded-for": "203.0.113.5" } });
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(calls[0]?.init.headers).toEqual({ accept: "application/json", "user-agent": "SimPlate" });
  });

  it("reports a redirect to another host as a provider failure without following it", async () => {
    const redirect = new Response(null, { status: 302, headers: { location: "https://evil.test/steal" } });
    const { gate, upstream } = setup(redirect);
    expect(await gate.network("vatsim")).toEqual({ ok: false, reason: "upstream", retryAfterSeconds: null });
    expect(upstream.calls).toHaveLength(1);
  });

  it("refuses a response declared larger than 32 MiB", async () => {
    const big = new Response("{}", { headers: { "content-length": String(33 * 1024 * 1024) } });
    const { gate } = setup(big);
    expect(await gate.network("ivao")).toEqual({ ok: false, reason: "upstream", retryAfterSeconds: 15 });
  });
});
