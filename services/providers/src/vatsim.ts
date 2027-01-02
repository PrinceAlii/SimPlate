import { finiteNumber, getJson, isRecord, parseInstant } from "./http";
import type {
  NetworkController,
  NetworkPilot,
  NetworkProvider,
  NetworkSnapshot,
} from "./network";
import type { AdapterOptions, ProviderDescriptor, ProviderResult } from "./provider";
import { parseAirbandMhz, parseCallsign, parseHeading, parseLatLon } from "./networkFields";

const DEFAULT_BASE_URL = "https://data.vatsim.net";

export const VATSIM_DESCRIPTOR: ProviderDescriptor = {
  id: "vatsim",
  kind: "network",
  name: "VATSIM",
  attribution: { text: "VATSIM", url: null },
  termsRecord: "docs/providers/vatsim.md",
  // The feed regenerates every 15 seconds.
  minRefreshIntervalMs: 15_000,
};

function facilityShortNames(feed: Record<string, unknown>): Map<number, string> {
  const names = new Map<number, string>();
  if (!Array.isArray(feed["facilities"])) return names;
  for (const f of feed["facilities"] as unknown[]) {
    if (!isRecord(f)) continue;
    const id = finiteNumber(f["id"]);
    const short = f["short"];
    if (id !== null && typeof short === "string" && /^[A-Z]{1,5}$/.test(short)) names.set(id, short);
  }
  return names;
}

/** Parses the v3 data feed. Returns null when the document is not a feed. */
export function parseVatsimFeed(json: unknown, fetchedAt: number): NetworkSnapshot | null {
  if (!isRecord(json) || !isRecord(json["general"])) return null;
  const feedUpdatedAt = parseInstant(json["general"]["update_timestamp"]);
  if (feedUpdatedAt === null || !Array.isArray(json["pilots"]) || !Array.isArray(json["controllers"])) {
    return null;
  }
  let rejectedCount = 0;

  const pilots: NetworkPilot[] = [];
  for (const entry of json["pilots"] as unknown[]) {
    if (!isRecord(entry)) {
      rejectedCount += 1;
      continue;
    }
    const callsign = parseCallsign(entry["callsign"]);
    const position = parseLatLon(entry["latitude"], entry["longitude"]);
    const lastUpdatedAt = parseInstant(entry["last_updated"]);
    if (callsign === null || position === null || lastUpdatedAt === null) {
      rejectedCount += 1;
      continue;
    }
    pilots.push({
      callsign,
      latitude: position.latitude,
      longitude: position.longitude,
      altitudeFt: finiteNumber(entry["altitude"]),
      groundspeedKt: nonNegative(finiteNumber(entry["groundspeed"])),
      headingDeg: parseHeading(entry["heading"]),
      lastUpdatedAt,
    });
  }

  const facilities = facilityShortNames(json);
  const controllers: NetworkController[] = [];
  for (const entry of json["controllers"] as unknown[]) {
    if (!isRecord(entry)) {
      rejectedCount += 1;
      continue;
    }
    const callsign = parseCallsign(entry["callsign"]);
    const lastUpdatedAt = parseInstant(entry["last_updated"]);
    if (callsign === null || lastUpdatedAt === null) {
      rejectedCount += 1;
      continue;
    }
    const facilityId = finiteNumber(entry["facility"]);
    const position = facilityId === null ? null : (facilities.get(facilityId) ?? null);
    // An observer is connected but is not a staffed position.
    if (position === "OBS") continue;
    controllers.push({ callsign, frequencyMhz: parseAirbandMhz(entry["frequency"]), position, lastUpdatedAt });
  }

  return { network: "vatsim", feedUpdatedAt, fetchedAt, pilots, controllers, rejectedCount };
}

function nonNegative(value: number | null): number | null {
  return value !== null && value >= 0 ? value : null;
}

export function createVatsimProvider(options: AdapterOptions): NetworkProvider {
  const now = options.now ?? Date.now;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  return {
    descriptor: VATSIM_DESCRIPTOR,
    async fetch(_query, requestOptions): Promise<ProviderResult<NetworkSnapshot>> {
      const result = await getJson(`${baseUrl}/v3/vatsim-data.json`, {
        fetch: options.fetch,
        now,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.headers === undefined ? {} : { headers: options.headers }),
        ...(requestOptions?.signal === undefined ? {} : { signal: requestOptions.signal }),
      });
      if (!result.ok) return result;
      const snapshot = parseVatsimFeed(result.data.json, result.receivedAt);
      if (snapshot === null) {
        return { ok: false, error: { code: "invalid_response", status: result.data.status }, receivedAt: result.receivedAt };
      }
      return { ok: true, data: snapshot, receivedAt: result.receivedAt };
    },
  };
}
