import { readdirSync, readFileSync } from "node:fs";
import { validate } from "@simplate/contracts";
import type { FetchLike, FetchResponseLike } from "@simplate/providers";
import { describe, expect, it } from "vitest";
import { createProxyNetworkProvider, createProxyWeatherProvider, parseNetworkBody, parseWeatherBody } from "./proxy";

const GOLDEN = new URL("../../../../contracts/golden/", import.meta.url);
const load = (dir: string, kind: "valid" | "invalid") =>
  readdirSync(new URL(`${dir}/${kind}/`, GOLDEN))
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ name, json: JSON.parse(readFileSync(new URL(`${dir}/${kind}/${name}`, GOLDEN), "utf8")) as unknown }));

describe("proxy bodies against the contract's golden documents", () => {
  it("accepts every valid weather document and refuses every invalid one, as the contract does", () => {
    const valid = load("provider-weather", "valid");
    const invalid = load("provider-weather", "invalid");
    expect(valid.length).toBeGreaterThan(0);
    expect(invalid.length).toBeGreaterThan(0);
    for (const { name, json } of valid) {
      expect({ name, contract: validate("provider-weather", json).ok, client: parseWeatherBody(json) !== null }).toEqual({ name, contract: true, client: true });
    }
    for (const { name, json } of invalid) {
      expect({ name, contract: validate("provider-weather", json).ok, client: parseWeatherBody(json) !== null }).toEqual({ name, contract: false, client: false });
    }
  });

  it("accepts every valid network document and refuses every invalid one, as the contract does", () => {
    const valid = load("provider-network", "valid");
    const invalid = load("provider-network", "invalid");
    expect(valid.length).toBeGreaterThan(0);
    for (const { name, json } of valid) {
      const network = (json as { provider: { id: "vatsim" | "ivao" } }).provider.id;
      expect({ name, contract: validate("provider-network", json).ok, client: parseNetworkBody(json, network) !== null }).toEqual({ name, contract: true, client: true });
      const other = network === "vatsim" ? "ivao" : "vatsim";
      expect(parseNetworkBody(json, other)).toBeNull();
    }
    for (const { name, json } of invalid) {
      for (const network of ["vatsim", "ivao"] as const) {
        expect({ name, network, client: parseNetworkBody(json, network) !== null }).toEqual({ name, network, client: false });
      }
    }
  });

  it("keeps the fields a client uses", () => {
    const one = load("provider-weather", "valid").find((d) => d.name === "one_station.json")?.json;
    const parsed = parseWeatherBody(one);
    expect(parsed?.stations[0]?.report?.wind).toEqual({ directionDeg: 160, speedKt: 12, gustKt: null, reference: "true" });
    expect(parsed?.stations[0]?.report?.observedAt).toBe(1898300000000);
  });
});

function response(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: () => (body === undefined ? Promise.reject(new SyntaxError("bad json")) : Promise.resolve(body)),
  };
}

const weatherBody = load("provider-weather", "valid").find((d) => d.name === "one_station.json")?.json;
const vatsimBody = load("provider-network", "valid").find((d) => d.name === "vatsim.json")?.json;
const BASE = "https://cloud.example.test";

describe("createProxyWeatherProvider", () => {
  it("asks the proxy for the stations, upper case and once each", async () => {
    const urls: string[] = [];
    const headers: (Record<string, string> | undefined)[] = [];
    const fetcher: FetchLike = (url, init) => {
      urls.push(url);
      headers.push(init?.headers);
      return Promise.resolve(response(200, weatherBody));
    };
    const provider = createProxyWeatherProvider({ baseUrl: BASE, fetch: fetcher, now: () => 5 });
    const result = await provider.fetch({ icaoIds: ["yssy", "YSSY"] });
    expect(urls).toEqual([`${BASE}/v1/providers/weather/metar?ids=YSSY`]);
    expect(headers[0]).toEqual({ accept: "application/json" });
    expect(result).toMatchObject({ ok: true, receivedAt: 5 });
    if (result.ok) expect(result.data.reports.map((r) => r.icao)).toEqual(["YSSY"]);
  });

  it("refuses a station that was not asked for", async () => {
    const provider = createProxyWeatherProvider({ baseUrl: BASE, fetch: () => Promise.resolve(response(200, weatherBody)) });
    const result = await provider.fetch({ icaoIds: ["YMML"] });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_response" } });
  });

  it("maps failures to codes and never reads a failure body", async () => {
    let read = false;
    const failing = (status: number, headers: Record<string, string> = {}): FetchLike => () => {
      const r = response(status, { message: "provider said: secret" }, headers);
      return Promise.resolve({ ...r, json: () => ((read = true), r.json()) });
    };
    const ask = (fetcher: FetchLike) => createProxyWeatherProvider({ baseUrl: BASE, fetch: fetcher }).fetch({ icaoIds: ["YSSY"] });
    expect(await ask(failing(429, { "retry-after": "30" }))).toMatchObject({ ok: false, error: { code: "rate_limited", retryAfterSeconds: 30 } });
    expect(await ask(failing(429, { "retry-after": "999999" }))).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(await ask(failing(503))).toMatchObject({ ok: false, error: { code: "http_error", status: 503 } });
    expect(await ask(() => Promise.reject(new TypeError("Failed to fetch")))).toMatchObject({ ok: false, error: { code: "offline" } });
    expect(await ask(() => Promise.resolve(response(200, undefined)))).toMatchObject({ ok: false, error: { code: "invalid_response" } });
    expect(await ask(() => Promise.resolve(response(200, { schemaVersion: "1.0" })))).toMatchObject({ ok: false, error: { code: "invalid_response" } });
    expect(read).toBe(false);
  });

  it("times out", async () => {
    const hang: FetchLike = (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const result = await createProxyWeatherProvider({ baseUrl: BASE, fetch: hang, timeoutMs: 5 }).fetch({ icaoIds: ["YSSY"] });
    expect(result).toMatchObject({ ok: false, error: { code: "timeout" } });
  });

  it("reports an abort that the caller asked for", async () => {
    const hang: FetchLike = (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const controller = new AbortController();
    const pending = createProxyWeatherProvider({ baseUrl: BASE, fetch: hang }).fetch({ icaoIds: ["YSSY"] }, { signal: controller.signal });
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, error: { code: "aborted" } });
  });

  it("rejects a bad station list before any request", async () => {
    let calls = 0;
    const provider = createProxyWeatherProvider({ baseUrl: BASE, fetch: () => ((calls += 1), Promise.resolve(response(200, weatherBody))) });
    await expect(provider.fetch({ icaoIds: [] })).rejects.toThrow(RangeError);
    await expect(provider.fetch({ icaoIds: ["YSS"] })).rejects.toThrow(RangeError);
    await expect(provider.fetch({ icaoIds: Array.from({ length: 21 }, (_, i) => `Y${String(i).padStart(3, "0")}`) })).rejects.toThrow(RangeError);
    expect(calls).toBe(0);
  });
});

describe("createProxyNetworkProvider", () => {
  it("reads one network from its own path", async () => {
    const urls: string[] = [];
    const provider = createProxyNetworkProvider("vatsim", { baseUrl: BASE, fetch: (url) => (urls.push(url), Promise.resolve(response(200, vatsimBody))) });
    const result = await provider.fetch();
    expect(urls).toEqual([`${BASE}/v1/providers/network/vatsim`]);
    expect(result.ok && result.data.network).toBe("vatsim");
    expect(provider.descriptor).toMatchObject({ id: "vatsim", name: "VATSIM", minRefreshIntervalMs: 15_000 });
  });

  it("refuses the other network's body", async () => {
    const provider = createProxyNetworkProvider("ivao", { baseUrl: BASE, fetch: () => Promise.resolve(response(200, vatsimBody)) });
    expect(await provider.fetch()).toMatchObject({ ok: false, error: { code: "invalid_response" } });
  });

  it("refuses an oversized list", () => {
    const big = JSON.parse(JSON.stringify(vatsimBody)) as { snapshot: { pilots: unknown[] } };
    const pilot = big.snapshot.pilots[0];
    big.snapshot.pilots = Array.from({ length: 20_001 }, () => pilot);
    expect(parseNetworkBody(big, "vatsim")).toBeNull();
  });
});
