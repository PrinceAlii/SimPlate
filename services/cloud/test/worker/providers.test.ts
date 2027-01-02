import { exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryRateLimiter } from "../../src/adapters/memory-rate-limiter";
import { clientKey } from "../../src/client";
import { errorBody, type ErrorCode } from "../../src/errors";
import type { RateLimiter } from "../../src/match/ports";
import { handleProviders, type ProviderDeps } from "../../src/providers/handler";
import type { GateFailure, MetarOutcome, NetworkOutcome, ProviderGatePort } from "../../src/providers/types";
import { errorContractViolations } from "../support/contract";
import { ivaoFeed, json, metarEntry, T0, vatsimFeed } from "../support/providers";

const BASE = "https://cloud.test/v1/providers";
const allow: RateLimiter = { check: () => Promise.resolve({ allowed: true }) };

class FakeGate implements ProviderGatePort {
  readonly metarCalls: (readonly string[])[] = [];
  readonly networkCalls: string[] = [];
  metarOutcome: MetarOutcome | Error = { ok: true, maxAgeSeconds: 42, stations: [] };
  networkOutcome: NetworkOutcome | Error = { ok: false, reason: "internal", retryAfterSeconds: null };
  metar(ids: readonly string[]) {
    this.metarCalls.push(ids);
    return this.metarOutcome instanceof Error ? Promise.reject(this.metarOutcome) : Promise.resolve(this.metarOutcome);
  }
  network(id: "vatsim" | "ivao") {
    this.networkCalls.push(id);
    return this.networkOutcome instanceof Error ? Promise.reject(this.networkOutcome) : Promise.resolve(this.networkOutcome);
  }
}

function call(path: string, gate: ProviderGatePort, init: RequestInit = {}, limiter: RateLimiter = allow): Promise<Response> {
  const deps: ProviderDeps = { limiter, gate: () => gate };
  return handleProviders(new Request(`${BASE}${path}`, init), deps);
}

async function expectError(res: Response, status: number, code: ErrorCode, remedy?: Parameters<typeof errorBody>[1]) {
  expect(res.status).toBe(status);
  const body = await res.json();
  expect(body).toEqual(errorBody(code, remedy));
  expect(errorContractViolations(body)).toEqual([]);
  expect(res.headers.get("cache-control")).toBe("no-store");
  // A browser must be able to read the code.
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
}

describe("metar input validation", () => {
  const ok: [string, string[]][] = [
    ["YSSY", ["YSSY"]],
    ["yssy", ["YSSY"]],
    ["YSSY,YMML", ["YMML", "YSSY"]],
    ["ymml,YSSY,yssy", ["YMML", "YSSY"]],
    ["K1A2", ["K1A2"]],
    ["YSSY%2CYMML", ["YMML", "YSSY"]],
  ];
  it.each(ok)("accepts ids=%s", async (ids, expected) => {
    const gate = new FakeGate();
    const res = await call(`/weather/metar?ids=${ids}`, gate);
    expect(res.status).toBe(200);
    expect(gate.metarCalls).toEqual([expected]);
  });

  const bad: [string, string][] = [
    ["no query", ""],
    ["empty ids", "?ids="],
    ["lone comma", "?ids=,"],
    ["trailing comma", "?ids=YSSY,"],
    ["leading comma", "?ids=,YSSY"],
    ["double comma", "?ids=YSSY,,YMML"],
    ["too short", "?ids=YSS"],
    ["too long", "?ids=YSSYX"],
    ["space", "?ids=YSSY%20YMML"],
    ["leading space", "?ids=%20YSSY"],
    ["plus for space", "?ids=YSSY+YMML"],
    ["hyphen", "?ids=YS-Y"],
    ["semicolon", "?ids=YSSY;YMML"],
    ["newline", "?ids=YSSY%0AYMML"],
    ["null byte", "?ids=YSS%00"],
    ["non-ASCII letters", "?ids=YSSÜ"],
    ["dotless i folds to I", "?ids=YSSı"],
    ["a URL", "?ids=https://evil.test/x"],
    ["a path", "?ids=../..&"],
    ["a second ids", "?ids=YSSY&ids=YMML"],
    ["an extra parameter", "?ids=YSSY&hours=6"],
    ["a format parameter", "?ids=YSSY&format=raw"],
    ["a url parameter", "?ids=YSSY&url=https://evil.test"],
    ["a host parameter", "?ids=YSSY&host=evil.test"],
    ["a different parameter", "?id=YSSY"],
    ["upper-case parameter", "?IDS=YSSY"],
    ["21 stations", `?ids=${Array.from({ length: 21 }, (_, i) => `Y${String(i).padStart(3, "0")}`).join(",")}`],
    ["21 entries that repeat", `?ids=${Array.from({ length: 21 }, () => "YSSY").join(",")}`],
    ["a very long value", `?ids=${"Y".repeat(5000)}`],
  ];
  it.each(bad)("rejects %s without calling the provider", async (_name, query) => {
    const gate = new FakeGate();
    await expectError(await call(`/weather/metar${query}`, gate), 400, "internal", "none");
    expect(gate.metarCalls).toEqual([]);
  });

  it("accepts exactly 20 stations", async () => {
    const gate = new FakeGate();
    const ids = Array.from({ length: 20 }, (_, i) => `Y${String(i).padStart(3, "0")}`);
    expect((await call(`/weather/metar?ids=${ids.join(",")}`, gate)).status).toBe(200);
    expect(gate.metarCalls[0]).toHaveLength(20);
  });
});

describe("routes and methods", () => {
  it.each([
    "/weather/metar/",
    "/weather",
    "/weather/taf",
    "/weather/metar/YSSY",
    "/network",
    "/network/",
    "/network/vatsim/",
    "/network/other",
    "/network/VATSIM",
    "/",
    "/https://evil.test/",
    "/../match/rank",
  ])("answers 404 with no body for %s", async (path) => {
    const gate = new FakeGate();
    const res = await call(path, gate);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
    expect(gate.metarCalls).toEqual([]);
    expect(gate.networkCalls).toEqual([]);
  });

  it("answers only GET and OPTIONS", async () => {
    const gate = new FakeGate();
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "HEAD"]) {
      const res = await call("/weather/metar?ids=YSSY", gate, { method });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, OPTIONS");
    }
    const preflight = await call("/weather/metar?ids=YSSY", gate, { method: "OPTIONS", headers: { origin: "https://app.test", "access-control-request-method": "GET" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(gate.metarCalls).toEqual([]);
  });

  it("takes no query on a network route", async () => {
    const gate = new FakeGate();
    for (const query of ["?x=1", "?url=https://evil.test/feed.json", "?host=evil.test"]) {
      const res = await call(`/network/vatsim${query}`, gate);
      await expectError(res, 400, "internal", "none");
    }
    expect(gate.networkCalls).toEqual([]);
  });

  it("does not read the request headers, origin or body to pick an upstream", async () => {
    const gate = new FakeGate();
    await call("/network/ivao", gate, { headers: { host: "evil.test", "x-forwarded-host": "evil.test", "x-upstream": "https://evil.test" } });
    expect(gate.networkCalls).toEqual(["ivao"]);
  });
});

describe("responses", () => {
  it("returns stations with attribution, browser caching for the remaining cache time and open CORS", async () => {
    const gate = new FakeGate();
    gate.metarOutcome = { ok: true, maxAgeSeconds: 42, stations: [{ icao: "YSSY", fetchedAt: T0, report: null }] };
    const res = await call("/weather/metar?ids=YSSY", gate);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=42");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-expose-headers")).toBe("retry-after");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.json()).toEqual({
      schemaVersion: "1.0",
      provider: { id: "weather", name: "Aviation Weather Center", attribution: { text: "Aviation Weather Center", url: "https://aviationweather.gov/" } },
      stations: [{ icao: "YSSY", fetchedAt: T0, report: null }],
    });
  });

  it.each([
    ["vatsim", "VATSIM"],
    ["ivao", "IVAO"],
  ] as const)("returns the %s snapshot with the network name", async (id, name) => {
    const gate = new FakeGate();
    const snapshot = { network: id, feedUpdatedAt: T0, fetchedAt: T0, pilots: [], controllers: [], rejectedCount: 0 };
    gate.networkOutcome = { ok: true, maxAgeSeconds: 7, snapshot };
    const res = await call(`/network/${id}`, gate);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=7");
    expect(await res.json()).toEqual({ schemaVersion: "1.0", provider: { id, name, attribution: { text: name, url: null } }, snapshot });
    expect(gate.networkCalls).toEqual([id]);
  });

  const failures: [GateFailure, number, ErrorCode, string | null][] = [
    [{ ok: false, reason: "budget", retryAfterSeconds: 2 }, 429, "rate_limited", "2"],
    [{ ok: false, reason: "blocked", retryAfterSeconds: 30 }, 503, "provider_unavailable", "30"],
    [{ ok: false, reason: "upstream", retryAfterSeconds: 60 }, 502, "provider_unavailable", "60"],
    [{ ok: false, reason: "upstream", retryAfterSeconds: null }, 502, "provider_unavailable", null],
    [{ ok: false, reason: "internal", retryAfterSeconds: null }, 500, "internal", null],
  ];
  it.each(failures)("maps %j to %i %s with only code and remedy in the body", async (outcome, status, code, retryAfter) => {
    const gate = new FakeGate();
    gate.metarOutcome = outcome;
    gate.networkOutcome = outcome;
    for (const path of ["/weather/metar?ids=YSSY", "/network/vatsim"]) {
      const res = await call(path, gate);
      await expectError(res, status, code, "retry");
      expect(res.headers.get("retry-after")).toBe(retryAfter);
    }
  });

  it("answers internal, with no detail, when the gate throws", async () => {
    const gate = new FakeGate();
    gate.metarOutcome = new Error("SENTINEL object detail");
    const res = await call("/weather/metar?ids=YSSY", gate);
    expect(await res.clone().text()).not.toContain("SENTINEL");
    await expectError(res, 500, "internal", "retry");
  });
});

describe("per-client limit", () => {
  it("answers rate_limited with Retry-After and does not touch the gate", async () => {
    const gate = new FakeGate();
    const limiter: RateLimiter = { check: () => Promise.resolve({ allowed: false, retryAfterSeconds: 9 }) };
    const res = await call("/weather/metar?ids=YSSY", gate, {}, limiter);
    await expectError(res, 429, "rate_limited");
    expect(res.headers.get("retry-after")).toBe("9");
    expect(gate.metarCalls).toEqual([]);
  });

  it("counts each client on its own key, taken from the address Cloudflare sets", async () => {
    const seen: (readonly string[])[] = [];
    const limiter: RateLimiter = { check: (keys) => (seen.push(keys), Promise.resolve({ allowed: true })) };
    await call("/network/ivao", new FakeGate(), { headers: { "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1" } }, limiter);
    await call("/network/ivao", new FakeGate(), {}, limiter);
    expect(seen).toEqual([["providers:client:203.0.113.9"], ["providers:client:unknown"]]);
  });

  it("blocks a client after its burst and lets it back in as tokens refill", async () => {
    let now = 0;
    const limiter = memoryRateLimiter([{ keyPrefix: "providers:client:", bucket: { capacity: 2, refillPerSecond: 0.5 } }], () => now);
    const gate = new FakeGate();
    const get = (ip: string) => call("/weather/metar?ids=YSSY", gate, { headers: { "cf-connecting-ip": ip } }, limiter);
    expect((await get("a")).status).toBe(200);
    expect((await get("a")).status).toBe(200);
    expect((await get("a")).status).toBe(429);
    expect((await get("b")).status).toBe(200);
    now += 2000;
    expect((await get("a")).status).toBe(200);
  });
});

describe("clientKey", () => {
  const key = (ip: string | null) => clientKey(new Request("https://cloud.test/", ip === null ? {} : { headers: { "cf-connecting-ip": ip } }));

  it("uses IPv4 as is and groups IPv6 by /64", () => {
    expect(key("203.0.113.9")).toBe("203.0.113.9");
    expect(key("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2");
    expect(key("2001:DB8:1:2::1")).toBe("2001:db8:1:2");
    expect(key("2001:db8:1:2::")).toBe("2001:db8:1:2");
    expect(key("2001:db8::1")).toBe("2001:db8:0:0");
    expect(key("::1")).toBe("0:0:0:0");
    expect(key("2001:0db8:0001:0002:0000:0000:0000:0001")).toBe("2001:db8:1:2");
  });

  it("falls back to one shared key for a missing or odd value", () => {
    expect(key(null)).toBe("unknown");
    expect(key("")).toBe("unknown");
    expect(key("x".repeat(100))).toBe("unknown");
    expect(key("::ffff:203.0.113.9")).toBe("::ffff:203.0.113.9");
    expect(key("1:2:3:4:5:6:7:8:9")).toBe("1:2:3:4:5:6:7:8:9");
    expect(key("2001:db8::1::2")).toBe("2001:db8::1::2");
  });
});

// Through the Worker, the Durable Object and the adapters, with the platform fetch replaced. Any call that is not
// scripted fails the test, so nothing here can reach a live provider.
describe("through the Worker and the provider gate", () => {
  const worker = exports.default;
  const calls: { url: string; init: RequestInit }[] = [];
  let script: (url: string) => Response | Promise<Response>;
  const CLIENT_IP = "198.51.100.234";

  const get = (path: string, ip = CLIENT_IP) => worker.fetch(`${BASE}${path}`, { headers: { "cf-connecting-ip": ip, origin: "https://app.test", cookie: "session=SENTINELCOOKIE" } });

  beforeEach(() => {
    calls.length = 0;
    script = () => {
      throw new Error("Live network call attempted in a test");
    };
    vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) => {
      calls.push({ url: String(input), init });
      return Promise.resolve(script(String(input)));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("serves METAR through the adapter, caches it, and sends nothing about the caller upstream", async () => {
    script = () => json([metarEntry("YAAA"), metarEntry("YAAB", { icaoId: "YAAB" })]);
    const first = await get("/weather/metar?ids=yaab,YAAA");
    expect(first.status).toBe(200);
    const body = await first.json<{ stations: { icao: string; report: { rawText: string } | null }[] }>();
    expect(body.stations.map((s) => [s.icao, s.report?.rawText])).toEqual([
      ["YAAA", "METAR YAAA 050130Z AUTO 16012KT 9999 SCT035 21/14 Q1019"],
      ["YAAB", "METAR YAAB 050130Z AUTO 16012KT 9999 SCT035 21/14 Q1019"],
    ]);
    expect((await get("/weather/metar?ids=YAAA", "203.0.113.1")).status).toBe(200);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://aviationweather.gov/api/data/metar?ids=YAAA,YAAB&format=json");
    expect(calls[0]?.init.headers).toEqual({ accept: "application/json", "user-agent": "SimPlate" });
    const sent = JSON.stringify(calls);
    for (const leak of [CLIENT_IP, "SENTINELCOOKIE", "app.test", "cloud.test"]) expect(sent).not.toContain(leak);
  });

  it("serves both networks from one upstream request each within the interval", async () => {
    script = (url) => json(url.includes("vatsim") ? vatsimFeed(Date.now() - 2_000) : ivaoFeed(Date.now() - 2_000));
    for (const id of ["vatsim", "ivao"] as const) {
      const a = await get(`/network/${id}`);
      const b = await get(`/network/${id}`, "203.0.113.2");
      expect([a.status, b.status]).toEqual([200, 200]);
      const text = await a.text();
      expect(text).not.toContain("Invented");
      expect((JSON.parse(text) as { snapshot: { network: string } }).snapshot.network).toBe(id);
    }
    expect(calls.map((c) => c.url)).toEqual(["https://data.vatsim.net/v3/vatsim-data.json", "https://api.ivao.aero/v2/tracker/whazzup"]);
  });

  it("answers an authored code when the provider fails, and never passes its payload on", async () => {
    script = () => new Response("SENTINELUPSTREAM internal stack trace", { status: 500, headers: { "x-upstream": "SENTINELHEADER" } });
    const res = await get("/weather/metar?ids=YERR");
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(errorBody("provider_unavailable", "retry"));
    expect(text).not.toContain("SENTINEL");
    expect(res.headers.get("retry-after")).toBe("60");
    // The provider is paused for everyone, so the next request makes no upstream call.
    const again = await get("/weather/metar?ids=YERS", "203.0.113.3");
    expect(again.status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it("writes nothing to the console, whatever the outcome", async () => {
    const spies = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) => vi.spyOn(console, m));
    script = () => json([metarEntry("YLOG")]);
    await get("/weather/metar?ids=YLOG");
    script = () => new Response("x", { status: 500 });
    await get("/network/vatsim");
    await get("/weather/metar?ids=bad");
    await worker.fetch(`${BASE}/weather/metar?ids=YLOG`, { method: "POST" });
    expect(spies.flatMap((s) => s.mock.calls)).toEqual([]);
  });

  it("rejects a client-chosen host or URL before any upstream request", async () => {
    await get("/weather/metar?ids=YSSY&url=https://evil.test/");
    await get("/network/vatsim?url=https://evil.test/feed.json");
    await get("/weather/metar?ids=https://evil.test/");
    expect(calls).toEqual([]);
  });
});
