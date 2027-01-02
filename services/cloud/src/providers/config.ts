import {
  IVAO_DESCRIPTOR,
  VATSIM_DESCRIPTOR,
  WEATHER_DESCRIPTOR,
  type NetworkId,
  type ProviderDescriptor,
  type ProviderId,
} from "@simplate/providers";

/** The only client identification sent upstream. No version, contact, URL, user or project value. */
export const CLIENT_NAME = "SimPlate";

/** Fixed upstream hosts. A request URL comes from an adapter, never from a client, and must match. */
export const UPSTREAM_HOST: Readonly<Record<ProviderId, string>> = {
  weather: "aviationweather.gov",
  vatsim: "data.vatsim.net",
  ivao: "api.ivao.aero",
};

/** Stations per weather request. The adapter allows 50. A lower cap keeps one request from dominating the shared budget. */
export const MAX_STATIONS = 20;

export const UPSTREAM_TIMEOUT_MS = 8_000;

/** Responses above this size are refused before the body is read. */
export const MAX_UPSTREAM_BYTES = 32 * 1024 * 1024;

/** Longest block after an upstream failure or Retry-After. The adapter already caps Retry-After at one hour. */
export const MAX_BLOCK_MS = 3_600_000;

export interface Budget {
  /** Upstream requests allowed in a burst. */
  readonly capacity: number;
  readonly refillPerSecond: number;
}

export interface ProviderPolicy {
  readonly descriptor: ProviderDescriptor;
  /** A cached result is served for this long without another upstream request. */
  readonly ttlMs: number;
  /** Upstream requests for the whole provider, shared by every client. */
  readonly budget: Budget;
  /** Pause after an upstream outage, so failing requests do not pile onto the provider. */
  readonly failureBackoffMs: number;
}

/** A feed with one URL: one upstream request per minimum interval, whatever the number of clients. */
const oneEveryInterval = (descriptor: ProviderDescriptor): Budget => ({
  capacity: 1,
  refillPerSecond: 1000 / descriptor.minRefreshIntervalMs,
});

const policy = (descriptor: ProviderDescriptor, budget: Budget): ProviderPolicy => ({
  descriptor,
  ttlMs: descriptor.minRefreshIntervalMs,
  budget,
  failureBackoffMs: descriptor.minRefreshIntervalMs,
});

export const POLICIES: Readonly<Record<ProviderId, ProviderPolicy>> = {
  // The provider allows 100 requests a minute and asks callers to wait between requests. A sustained 30 a minute
  // (burst 5) leaves room for other callers on the same outbound addresses. Each station is cached for the
  // descriptor's minimum interval, so repeat requests for one station never reach the provider inside it.
  weather: policy(WEATHER_DESCRIPTOR, { capacity: 5, refillPerSecond: 0.5 }),
  vatsim: policy(VATSIM_DESCRIPTOR, oneEveryInterval(VATSIM_DESCRIPTOR)),
  ivao: policy(IVAO_DESCRIPTOR, oneEveryInterval(IVAO_DESCRIPTOR)),
};

export const NETWORK_IDS: readonly NetworkId[] = ["vatsim", "ivao"];
