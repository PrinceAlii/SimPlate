import {
  IVAO_DESCRIPTOR,
  VATSIM_DESCRIPTOR,
  WEATHER_DESCRIPTOR,
  type FetchLike,
  type MetarFetchData,
  type MetarQuery,
  type MetarReport,
  type NetworkController,
  type NetworkId,
  type NetworkPilot,
  type NetworkProvider,
  type NetworkSnapshot,
  type Provider,
  type ProviderErrorCode,
  type ProviderResult,
} from "@simplate/providers";

/**
 * Client for the SimPlate provider proxy (`services/cloud/README.md`, "Provider proxy"). The proxy
 * returns each adapter's parsed result in the shape of `contracts/schemas/provider-weather.schema.json`
 * and `provider-network.schema.json`. This file checks a body against those schemas by hand, because
 * the contracts package reads schema files from disk and the browser cannot. `proxy.test.ts` runs
 * every golden document of both contracts through these checks.
 *
 * Everything in a body is untrusted. A body that differs from the contract in any way, including
 * an extra field, is refused whole.
 */

type Rec = Record<string, unknown>;

const isRec = (value: unknown): value is Rec => typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactly = (value: Rec, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => key in value);
};
const num = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const numOrNull = (value: unknown): value is number | null => value === null || num(value);

/** The contract's size limits, plus a ceiling on the network lists so a hostile body cannot fill memory. */
const MAX_NETWORK_ENTRIES = 20_000;

function validProvider(value: unknown, ids: readonly string[]): string | null {
  if (!isRec(value) || !hasExactly(value, ["id", "name", "attribution"])) return null;
  const { id, name, attribution } = value;
  if (typeof id !== "string" || !ids.includes(id) || typeof name !== "string" || name === "") return null;
  if (!isRec(attribution) || !hasExactly(attribution, ["text", "url"])) return null;
  if (typeof attribution["text"] !== "string" || attribution["text"] === "") return null;
  const url = attribution["url"];
  if (url !== null && !(typeof url === "string" && url.startsWith("https://"))) return null;
  return id;
}

function validVersion(value: unknown): boolean {
  return typeof value === "string" && /^1\.\d+$/.test(value);
}

// ---------------------------------------------------------------------------------------------
// Weather

export function parseReport(value: unknown): MetarReport | null {
  if (!isRec(value) || !hasExactly(value, ["icao", "observedAt", "rawText", "wind", "temperatureC", "dewpointC", "altimeterHpa", "visibility", "source"])) return null;
  const { icao, observedAt, rawText, wind, temperatureC, dewpointC, altimeterHpa, visibility, source } = value;
  if (typeof icao !== "string" || !/^[A-Z0-9]{4}$/.test(icao)) return null;
  if (!num(observedAt) || observedAt <= 0) return null;
  if (typeof rawText !== "string" || rawText.length < 1 || rawText.length > 1000) return null;
  if (!numOrNull(temperatureC) || !numOrNull(dewpointC) || !numOrNull(altimeterHpa)) return null;
  if (visibility !== null && !(typeof visibility === "string" && visibility.length <= 32)) return null;
  if (!isRec(source) || !hasExactly(source, ["providerId", "name"]) || source["providerId"] !== "weather" || typeof source["name"] !== "string" || source["name"] === "") return null;
  let parsedWind: MetarReport["wind"] = null;
  if (wind !== null) {
    if (!isRec(wind) || !hasExactly(wind, ["directionDeg", "speedKt", "gustKt", "reference"])) return null;
    const { directionDeg, speedKt, gustKt, reference } = wind;
    if (!(directionDeg === null || (num(directionDeg) && directionDeg >= 0 && directionDeg < 360))) return null;
    if (!num(speedKt) || speedKt < 0 || !(gustKt === null || (num(gustKt) && gustKt >= 0))) return null;
    if (reference !== "true" && reference !== "magnetic") return null;
    parsedWind = { directionDeg, speedKt, gustKt, reference };
  }
  return {
    icao,
    observedAt,
    rawText,
    wind: parsedWind,
    temperatureC,
    dewpointC,
    altimeterHpa,
    visibility,
    source: { providerId: "weather", name: source["name"] },
  };
}

export interface ParsedWeather {
  stations: { icao: string; report: MetarReport | null }[];
}

/** Checks a weather proxy body. Returns null for anything that is not the contract's success body. */
export function parseWeatherBody(json: unknown): ParsedWeather | null {
  if (!isRec(json) || !hasExactly(json, ["schemaVersion", "provider", "stations"]) || !validVersion(json["schemaVersion"])) return null;
  if (validProvider(json["provider"], ["weather"]) === null) return null;
  const stations = json["stations"];
  if (!Array.isArray(stations) || stations.length < 1 || stations.length > 20) return null;
  const parsed: ParsedWeather["stations"] = [];
  for (const entry of stations as unknown[]) {
    if (!isRec(entry) || !hasExactly(entry, ["icao", "fetchedAt", "report"])) return null;
    const { icao, fetchedAt, report } = entry;
    if (typeof icao !== "string" || !/^[A-Z0-9]{4}$/.test(icao) || !num(fetchedAt) || fetchedAt < 0) return null;
    const parsedReport = report === null ? null : parseReport(report);
    if (report !== null && parsedReport === null) return null;
    parsed.push({ icao, report: parsedReport });
  }
  return { stations: parsed };
}

// ---------------------------------------------------------------------------------------------
// Network

const CALLSIGN = /^[A-Za-z0-9_-]{1,16}$/;

function parsePilot(value: unknown): NetworkPilot | null {
  if (!isRec(value) || !hasExactly(value, ["callsign", "latitude", "longitude", "altitudeFt", "groundspeedKt", "headingDeg", "lastUpdatedAt"])) return null;
  const { callsign, latitude, longitude, altitudeFt, groundspeedKt, headingDeg, lastUpdatedAt } = value;
  if (typeof callsign !== "string" || !CALLSIGN.test(callsign)) return null;
  if (!num(latitude) || latitude < -90 || latitude > 90 || !num(longitude) || longitude < -180 || longitude > 180) return null;
  if (!numOrNull(altitudeFt) || !(groundspeedKt === null || (num(groundspeedKt) && groundspeedKt >= 0))) return null;
  if (!(headingDeg === null || (num(headingDeg) && headingDeg >= 0 && headingDeg < 360)) || !num(lastUpdatedAt)) return null;
  return { callsign, latitude, longitude, altitudeFt, groundspeedKt, headingDeg, lastUpdatedAt };
}

function parseController(value: unknown): NetworkController | null {
  if (!isRec(value) || !hasExactly(value, ["callsign", "frequencyMhz", "position", "lastUpdatedAt"])) return null;
  const { callsign, frequencyMhz, position, lastUpdatedAt } = value;
  if (typeof callsign !== "string" || !CALLSIGN.test(callsign) || !num(lastUpdatedAt)) return null;
  if (!(frequencyMhz === null || (num(frequencyMhz) && frequencyMhz >= 118 && frequencyMhz < 138))) return null;
  if (!(position === null || (typeof position === "string" && /^[A-Z]{1,5}$/.test(position)))) return null;
  return { callsign, frequencyMhz, position, lastUpdatedAt };
}

/** Checks a network proxy body for the network that was asked for. */
export function parseNetworkBody(json: unknown, expected: NetworkId): NetworkSnapshot | null {
  if (!isRec(json) || !hasExactly(json, ["schemaVersion", "provider", "snapshot"]) || !validVersion(json["schemaVersion"])) return null;
  if (validProvider(json["provider"], [expected]) !== expected) return null;
  const snapshot = json["snapshot"];
  if (!isRec(snapshot) || !hasExactly(snapshot, ["network", "feedUpdatedAt", "fetchedAt", "pilots", "controllers", "rejectedCount"])) return null;
  const { network, feedUpdatedAt, fetchedAt, pilots, controllers, rejectedCount } = snapshot;
  if (network !== expected || !num(feedUpdatedAt) || !num(fetchedAt)) return null;
  if (typeof rejectedCount !== "number" || !Number.isInteger(rejectedCount) || rejectedCount < 0) return null;
  if (!Array.isArray(pilots) || !Array.isArray(controllers) || pilots.length > MAX_NETWORK_ENTRIES || controllers.length > MAX_NETWORK_ENTRIES) return null;
  const parsedPilots: NetworkPilot[] = [];
  for (const entry of pilots as unknown[]) {
    const pilot = parsePilot(entry);
    if (!pilot) return null;
    parsedPilots.push(pilot);
  }
  const parsedControllers: NetworkController[] = [];
  for (const entry of controllers as unknown[]) {
    const controller = parseController(entry);
    if (!controller) return null;
    parsedControllers.push(controller);
  }
  return { network: expected, feedUpdatedAt, fetchedAt, pilots: parsedPilots, controllers: parsedControllers, rejectedCount };
}

// ---------------------------------------------------------------------------------------------
// Requests

export interface ProxyOptions {
  /** The service address from `normalizeServiceUrl`, with no trailing slash. */
  baseUrl: string;
  fetch: FetchLike;
  now?: () => number;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_SECONDS = 3600;

type Body = { ok: true; json: unknown; receivedAt: number } | { ok: false; error: { code: ProviderErrorCode; status?: number; retryAfterSeconds?: number }; receivedAt: number };

/**
 * One GET to the proxy. Any failure becomes one of the adapter error codes, and the body of a
 * failed request is never read, so no provider or server text can reach the screen.
 */
async function getProxyJson(url: string, options: ProxyOptions, signal?: AbortSignal): Promise<Body> {
  const now = options.now ?? Date.now;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const forward = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", forward, { once: true });
  const fail = (code: ProviderErrorCode, extra: { status?: number; retryAfterSeconds?: number } = {}): Body => ({ ok: false, error: { code, ...extra }, receivedAt: now() });
  try {
    let response;
    try {
      response = await options.fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
    } catch {
      return fail(timedOut ? "timeout" : signal?.aborted ? "aborted" : "offline");
    }
    if (response.status === 429) {
      const header = response.headers?.get("retry-after")?.trim();
      const seconds = header !== undefined && /^\d{1,5}$/.test(header) ? Math.min(Number(header), MAX_RETRY_AFTER_SECONDS) : undefined;
      return fail("rate_limited", { status: 429, ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }) });
    }
    if (!response.ok) return fail("http_error", { status: response.status });
    try {
      return { ok: true, json: await response.json(), receivedAt: now() };
    } catch {
      return fail(timedOut ? "timeout" : signal?.aborted ? "aborted" : "invalid_response", { status: response.status });
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
}

export function createProxyWeatherProvider(options: ProxyOptions): Provider<MetarQuery, MetarFetchData> {
  return {
    descriptor: WEATHER_DESCRIPTOR,
    async fetch(query, request): Promise<ProviderResult<MetarFetchData>> {
      const ids = [...new Set(query.icaoIds.map((id) => id.trim().toUpperCase()))];
      if (ids.length < 1 || ids.length > 20 || !ids.every((id) => /^[A-Z0-9]{4}$/.test(id))) {
        throw new RangeError("icaoIds must hold 1 to 20 four-character identifiers");
      }
      const result = await getProxyJson(`${options.baseUrl}/v1/providers/weather/metar?ids=${ids.join(",")}`, options, request?.signal);
      if (!result.ok) return result;
      const parsed = parseWeatherBody(result.json);
      if (parsed === null) return { ok: false, error: { code: "invalid_response" }, receivedAt: result.receivedAt };
      // A station that was not asked for, or a report for another station, is refused.
      const asked = new Set(ids);
      const reports: MetarReport[] = [];
      for (const station of parsed.stations) {
        if (!asked.has(station.icao) || (station.report !== null && station.report.icao !== station.icao)) {
          return { ok: false, error: { code: "invalid_response" }, receivedAt: result.receivedAt };
        }
        if (station.report) reports.push(station.report);
      }
      return { ok: true, data: { reports, rejectedCount: 0 }, receivedAt: result.receivedAt };
    },
  };
}

export function createProxyNetworkProvider(network: NetworkId, options: ProxyOptions): NetworkProvider {
  return {
    descriptor: network === "vatsim" ? VATSIM_DESCRIPTOR : IVAO_DESCRIPTOR,
    async fetch(_query, request): Promise<ProviderResult<NetworkSnapshot>> {
      const result = await getProxyJson(`${options.baseUrl}/v1/providers/network/${network}`, options, request?.signal);
      if (!result.ok) return result;
      const snapshot = parseNetworkBody(result.json, network);
      if (snapshot === null) return { ok: false, error: { code: "invalid_response" }, receivedAt: result.receivedAt };
      return { ok: true, data: snapshot, receivedAt: result.receivedAt };
    },
  };
}
