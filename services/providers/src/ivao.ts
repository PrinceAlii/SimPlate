import { finiteNumber, getJson, isRecord, parseInstant } from "./http";
import type {
  NetworkController,
  NetworkPilot,
  NetworkProvider,
  NetworkSnapshot,
} from "./network";
import type { AdapterOptions, ProviderDescriptor, ProviderResult } from "./provider";
import { parseAirbandMhz, parseCallsign, parseHeading, parseLatLon } from "./networkFields";

const DEFAULT_BASE_URL = "https://api.ivao.aero";

export const IVAO_DESCRIPTOR: ProviderDescriptor = {
  id: "ivao",
  kind: "network",
  name: "IVAO",
  attribution: { text: "IVAO", url: null },
  termsRecord: "docs/providers/ivao.md",
  // IVAO announced a 15 second refresh for the v2 feed.
  minRefreshIntervalMs: 15_000,
};

/** Parses the v2 tracker document. Returns null when the document is not a feed. */
export function parseIvaoFeed(json: unknown, fetchedAt: number): NetworkSnapshot | null {
  if (!isRecord(json) || !isRecord(json["clients"])) return null;
  const feedUpdatedAt = parseInstant(json["updatedAt"]);
  const clients = json["clients"];
  if (feedUpdatedAt === null || !Array.isArray(clients["pilots"]) || !Array.isArray(clients["atcs"])) {
    return null;
  }
  let rejectedCount = 0;

  const pilots: NetworkPilot[] = [];
  for (const entry of clients["pilots"] as unknown[]) {
    const track = isRecord(entry) && isRecord(entry["lastTrack"]) ? entry["lastTrack"] : null;
    const callsign = isRecord(entry) ? parseCallsign(entry["callsign"]) : null;
    const position = track ? parseLatLon(track["latitude"], track["longitude"]) : null;
    const lastUpdatedAt = track ? parseInstant(track["timestamp"]) : null;
    if (track === null || callsign === null || position === null || lastUpdatedAt === null) {
      rejectedCount += 1;
      continue;
    }
    const speed = finiteNumber(track["groundSpeed"]);
    pilots.push({
      callsign,
      latitude: position.latitude,
      longitude: position.longitude,
      altitudeFt: finiteNumber(track["altitude"]),
      groundspeedKt: speed !== null && speed >= 0 ? speed : null,
      headingDeg: parseHeading(track["heading"]),
      lastUpdatedAt,
    });
  }

  // `observers` is a separate list in the feed and is not read.
  const controllers: NetworkController[] = [];
  for (const entry of clients["atcs"] as unknown[]) {
    const session = isRecord(entry) && isRecord(entry["atcSession"]) ? entry["atcSession"] : null;
    const track = isRecord(entry) && isRecord(entry["lastTrack"]) ? entry["lastTrack"] : null;
    const callsign = isRecord(entry) ? parseCallsign(entry["callsign"]) : null;
    const lastUpdatedAt = track ? parseInstant(track["timestamp"]) : null;
    if (session === null || callsign === null || lastUpdatedAt === null) {
      rejectedCount += 1;
      continue;
    }
    const position = session["position"];
    controllers.push({
      callsign,
      frequencyMhz: parseAirbandMhz(session["frequency"]),
      position: typeof position === "string" && /^[A-Z]{1,5}$/.test(position) ? position : null,
      lastUpdatedAt,
    });
  }

  return { network: "ivao", feedUpdatedAt, fetchedAt, pilots, controllers, rejectedCount };
}

export function createIvaoProvider(options: AdapterOptions): NetworkProvider {
  const now = options.now ?? Date.now;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  return {
    descriptor: IVAO_DESCRIPTOR,
    async fetch(_query, requestOptions): Promise<ProviderResult<NetworkSnapshot>> {
      const result = await getJson(`${baseUrl}/v2/tracker/whazzup`, {
        fetch: options.fetch,
        now,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.headers === undefined ? {} : { headers: options.headers }),
        ...(requestOptions?.signal === undefined ? {} : { signal: requestOptions.signal }),
      });
      if (!result.ok) return result;
      const snapshot = parseIvaoFeed(result.data.json, result.receivedAt);
      if (snapshot === null) {
        return { ok: false, error: { code: "invalid_response", status: result.data.status }, receivedAt: result.receivedAt };
      }
      return { ok: true, data: snapshot, receivedAt: result.receivedAt };
    },
  };
}
