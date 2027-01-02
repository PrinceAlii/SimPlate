import type { MetarReport, NetworkId, NetworkSnapshot } from "@simplate/providers";

export interface StationResult {
  readonly icao: string;
  /** When SimPlate received this station's result from the provider, milliseconds since the epoch. */
  readonly fetchedAt: number;
  /** `null` when the provider had no report for the station. */
  readonly report: MetarReport | null;
}

/**
 * Why a request got no data.
 * - `budget`: the shared upstream budget is spent.
 * - `blocked`: the provider failed recently or asked for a pause.
 * - `upstream`: the provider failed on this request.
 * - `internal`: a fault in this service.
 */
export interface GateFailure {
  readonly ok: false;
  readonly reason: "budget" | "blocked" | "upstream" | "internal";
  readonly retryAfterSeconds: number | null;
}

export type MetarOutcome =
  | { readonly ok: true; readonly stations: readonly StationResult[]; readonly maxAgeSeconds: number }
  | GateFailure;

export type NetworkOutcome =
  | { readonly ok: true; readonly snapshot: NetworkSnapshot; readonly maxAgeSeconds: number }
  | GateFailure;

/** What the route needs from the object that owns the cache and the upstream budget. */
export interface ProviderGatePort {
  metar(icaoIds: readonly string[]): Promise<MetarOutcome>;
  network(id: NetworkId): Promise<NetworkOutcome>;
}
