import { finiteNumber, getJson, isRecord } from "./http";
import type { AdapterOptions, Provider, ProviderDescriptor, ProviderResult } from "./provider";

const DEFAULT_BASE_URL = "https://aviationweather.gov";
const MAX_STATIONS_PER_REQUEST = 50;
const MAX_RAW_TEXT_LENGTH = 1000;

export const WEATHER_DESCRIPTOR: ProviderDescriptor = {
  id: "weather",
  kind: "weather",
  name: "Aviation Weather Center",
  attribution: { text: "Aviation Weather Center", url: "https://aviationweather.gov/" },
  termsRecord: "docs/providers/weather.md",
  // Published guidance: most METARs update once an hour. Stay well below the 100 requests per minute cap.
  minRefreshIntervalMs: 60_000,
};

/** A METAR is stale after 90 minutes by default: one missed hourly report plus a 30 minute grace. */
export const DEFAULT_WEATHER_STALE_AFTER_SECONDS = 90 * 60;

export interface MetarWind {
  /** Degrees the wind blows from. `null` for variable (VRB). */
  readonly directionDeg: number | null;
  readonly speedKt: number;
  readonly gustKt: number | null;
  /** METAR wind is referenced to true north. */
  readonly reference: "true" | "magnetic";
}

export interface MetarReport {
  readonly icao: string;
  /** Observation time, milliseconds since the epoch. Comes from the provider's observation field. */
  readonly observedAt: number;
  /** Untrusted text. Render as text only. */
  readonly rawText: string;
  readonly wind: MetarWind | null;
  readonly temperatureC: number | null;
  readonly dewpointC: number | null;
  readonly altimeterHpa: number | null;
  /** As reported, for example "6+" or "9999". */
  readonly visibility: string | null;
  readonly source: { readonly providerId: "weather"; readonly name: string };
}

export interface MetarFetchData {
  readonly reports: readonly MetarReport[];
  /** Entries dropped because they had no usable observation time, station or text. */
  readonly rejectedCount: number;
}

export interface MetarQuery {
  readonly icaoIds: readonly string[];
}

const ICAO = /^[A-Z0-9]{4}$/;

export function normalizeIcao(value: string): string | null {
  const id = value.trim().toUpperCase();
  return ICAO.test(id) ? id : null;
}

function parseWind(entry: Record<string, unknown>): MetarWind | null {
  const speed = finiteNumber(entry["wspd"]);
  if (speed === null || speed < 0) return null;
  const dir = entry["wdir"];
  let directionDeg: number | null;
  if (dir === "VRB") directionDeg = null;
  else {
    const n = finiteNumber(dir);
    if (n === null || n < 0 || n > 360) return null;
    directionDeg = n === 360 ? 0 : n;
  }
  const gust = finiteNumber(entry["wgst"]);
  return {
    directionDeg,
    speedKt: speed,
    gustKt: gust !== null && gust >= 0 ? gust : null,
    reference: "true",
  };
}

/** Returns a report, or null when the entry has no timestamped, identifiable report text. */
export function parseMetarEntry(entry: unknown): MetarReport | null {
  if (!isRecord(entry)) return null;
  const icaoRaw = entry["icaoId"];
  const icao = typeof icaoRaw === "string" ? normalizeIcao(icaoRaw) : null;
  const obsSeconds = finiteNumber(entry["obsTime"]);
  const raw = entry["rawOb"];
  if (icao === null || obsSeconds === null || obsSeconds <= 0 || typeof raw !== "string") return null;
  const rawText = raw.trim();
  if (rawText === "" || rawText.length > MAX_RAW_TEXT_LENGTH) return null;
  const visib = entry["visib"];
  const visibility =
    typeof visib === "string" && visib.length <= 16 ? visib : typeof visib === "number" ? String(visib) : null;
  return {
    icao,
    observedAt: obsSeconds * 1000,
    rawText,
    wind: parseWind(entry),
    temperatureC: finiteNumber(entry["temp"]),
    dewpointC: finiteNumber(entry["dewp"]),
    altimeterHpa: finiteNumber(entry["altim"]),
    visibility,
    source: { providerId: "weather", name: WEATHER_DESCRIPTOR.name },
  };
}

export function parseMetarResponse(json: unknown): MetarFetchData | null {
  if (json === null) return { reports: [], rejectedCount: 0 };
  if (!Array.isArray(json)) return null;
  const reports: MetarReport[] = [];
  let rejectedCount = 0;
  for (const entry of json as unknown[]) {
    const report = parseMetarEntry(entry);
    if (report) reports.push(report);
    else rejectedCount += 1;
  }
  return { reports, rejectedCount };
}

export function createWeatherProvider(options: AdapterOptions): Provider<MetarQuery, MetarFetchData> {
  const now = options.now ?? Date.now;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  return {
    descriptor: WEATHER_DESCRIPTOR,
    async fetch(query, requestOptions): Promise<ProviderResult<MetarFetchData>> {
      const normalized = query.icaoIds.map(normalizeIcao);
      const ids = [...new Set(normalized.filter((id): id is string => id !== null))];
      if (normalized.includes(null) || ids.length === 0 || ids.length > MAX_STATIONS_PER_REQUEST) {
        throw new RangeError("icaoIds must hold 1 to 50 four-character identifiers");
      }
      const url = `${baseUrl}/api/data/metar?ids=${ids.join(",")}&format=json`;
      const result = await getJson(url, {
        fetch: options.fetch,
        now,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.headers === undefined ? {} : { headers: options.headers }),
        ...(requestOptions?.signal === undefined ? {} : { signal: requestOptions.signal }),
      });
      if (!result.ok) return result;
      const data = parseMetarResponse(result.data.json);
      if (data === null) {
        return { ok: false, error: { code: "invalid_response", status: result.data.status }, receivedAt: result.receivedAt };
      }
      return { ok: true, data, receivedAt: result.receivedAt };
    },
  };
}

export interface WeatherFreshness {
  readonly ageSeconds: number;
  readonly state: "current" | "stale";
}

/**
 * Age is measured from the source observation time, not from when SimPlate fetched it.
 * An observation time ahead of the device clock counts as age 0.
 */
export function assessWeatherFreshness(
  observedAt: number,
  now: number,
  staleAfterSeconds: number = DEFAULT_WEATHER_STALE_AFTER_SECONDS,
): WeatherFreshness {
  const ageSeconds = Math.max(0, Math.floor((now - observedAt) / 1000));
  return { ageSeconds, state: ageSeconds > staleAfterSeconds ? "stale" : "current" };
}

export interface RunwayDirection {
  readonly headingDeg: number;
  readonly reference: "true" | "magnetic";
}

export interface WindComponents {
  /** Positive is headwind, negative is tailwind. Knots. */
  readonly headwindKt: number;
  /** Magnitude in knots. */
  readonly crosswindKt: number;
  /** Side the crosswind comes from, looking along the runway heading. `null` when there is none. */
  readonly crosswindFrom: "left" | "right" | null;
}

export interface RunwayWindComponents {
  readonly steady: WindComponents;
  readonly gust: WindComponents | null;
}

function normalize180(deg: number): number {
  const d = ((deg % 360) + 540) % 360 - 180;
  return d === -180 ? 180 : d;
}

function components(speedKt: number, relativeDeg: number): WindComponents {
  const rad = (relativeDeg * Math.PI) / 180;
  const head = speedKt * Math.cos(rad);
  const cross = speedKt * Math.sin(rad);
  const crossAbs = Math.abs(cross);
  // Snap floating-point residue (cos 90 degrees is 6e-17) so calm and pure crosswind read as zero.
  const snap = (v: number): number => (Math.abs(v) < 1e-9 ? 0 : v);
  return {
    headwindKt: snap(head),
    crosswindKt: snap(crossAbs),
    crosswindFrom: snap(crossAbs) === 0 ? null : cross > 0 ? "right" : "left",
  };
}

/**
 * Head and crosswind for a runway. Wind and runway must share a reference, so a magnetic runway
 * heading is converted with `magneticVariationDegEast` (east positive). Returns `null` when the wind
 * direction is variable, or when a conversion is needed and no variation was given.
 */
export function runwayWindComponents(
  wind: MetarWind,
  runway: RunwayDirection,
  magneticVariationDegEast?: number,
): RunwayWindComponents | null {
  if (!Number.isFinite(runway.headingDeg)) return null;
  if (wind.speedKt === 0) {
    const zero: WindComponents = { headwindKt: 0, crosswindKt: 0, crosswindFrom: null };
    return { steady: zero, gust: null };
  }
  if (wind.directionDeg === null) return null;
  let windFrom = wind.directionDeg;
  let heading = runway.headingDeg;
  if (wind.reference !== runway.reference) {
    if (magneticVariationDegEast === undefined || !Number.isFinite(magneticVariationDegEast)) return null;
    // true = magnetic + variation (east positive)
    if (runway.reference === "magnetic") heading += magneticVariationDegEast;
    else windFrom += magneticVariationDegEast;
  }
  const relative = normalize180(windFrom - heading);
  return {
    steady: components(wind.speedKt, relative),
    gust: wind.gustKt === null ? null : components(wind.gustKt, relative),
  };
}
