import {
  createIvaoProvider,
  createVatsimProvider,
  createWeatherProvider,
  type MetarReport,
  type NetworkId,
  type NetworkSnapshot,
  type ProviderError,
} from "@simplate/providers";
import { MAX_BLOCK_MS, MAX_STATIONS, NETWORK_IDS, POLICIES, UPSTREAM_TIMEOUT_MS, type ProviderPolicy } from "./config";
import type { GateFailure, MetarOutcome, NetworkOutcome, ProviderGatePort, StationResult } from "./types";
import { guardedFetch, platformFetch, type Fetcher } from "./upstream";
import { ICAO_PATTERN } from "./validate";

/** The storage calls the gate needs. Durable Object storage satisfies it through `kvStore`. */
export interface KvStore {
  getMany<T>(keys: readonly string[]): Promise<Map<string, T>>;
  putMany(entries: Record<string, unknown>): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<void>;
  listPrefix<T>(prefix: string): Promise<Map<string, T>>;
}

export interface GateOptions {
  readonly storage: KvStore;
  readonly now?: () => number;
  readonly fetcher?: Fetcher;
}

interface GateState {
  /** Upstream requests still available, as of `at`. */
  tokens: number;
  at: number;
  /** No upstream request before this time. */
  blockedUntil: number;
}

interface StationEntry {
  at: number;
  report: MetarReport | null;
}

interface NetworkEntry {
  at: number;
  snapshot: NetworkSnapshot;
}

const STATE_KEY = "gate";
const STATION_PREFIX = "w:";
const EPSILON = 1e-9;
const INTERNAL: GateFailure = { ok: false, reason: "internal", retryAfterSeconds: null };

const seconds = (ms: number): number => Math.max(1, Math.ceil(ms / 1000));

/**
 * Owns the cache and the upstream budget for one provider. Requests run one at a time, so
 * concurrent callers for the same data cause one upstream request and the rest read its result.
 *
 * A request reaches the provider only when the needed data is not cached, the provider is not
 * paused, and the shared budget has a request left. Cached data is served for the provider's
 * minimum refresh interval and never after it. The gate keeps no client identity: its input is a
 * validated station list or a network id.
 */
export function createGate(options: GateOptions): ProviderGatePort {
  const { storage } = options;
  const clock = options.now ?? Date.now;
  const fetcher = options.fetcher ?? platformFetch;
  let state: GateState | undefined;
  let tail: Promise<unknown> = Promise.resolve();

  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task);
    tail = run.catch(() => undefined);
    return run;
  }

  const fresh = (at: number, now: number, policy: ProviderPolicy): boolean => at <= now && now - at < policy.ttlMs;

  async function loadState(policy: ProviderPolicy, now: number): Promise<GateState> {
    if (state === undefined) {
      const stored = (await storage.getMany<GateState>([STATE_KEY])).get(STATE_KEY);
      state = stored ?? { tokens: policy.budget.capacity, at: now, blockedUntil: 0 };
    }
    // A stored time far ahead of the clock cannot be honored for more than the longest block.
    state.blockedUntil = Math.min(state.blockedUntil, now + MAX_BLOCK_MS);
    return state;
  }

  /** Takes one upstream request from the shared budget, or says why not. */
  async function admit(policy: ProviderPolicy, now: number): Promise<GateFailure | null> {
    const current = await loadState(policy, now);
    if (current.blockedUntil > now) {
      return { ok: false, reason: "blocked", retryAfterSeconds: seconds(current.blockedUntil - now) };
    }
    const { capacity, refillPerSecond } = policy.budget;
    const tokens = Math.min(capacity, current.tokens + (Math.max(0, now - current.at) / 1000) * refillPerSecond);
    if (tokens < 1 - EPSILON) {
      return { ok: false, reason: "budget", retryAfterSeconds: seconds(((1 - tokens) / refillPerSecond) * 1000) };
    }
    state = { tokens: Math.max(0, tokens - 1), at: now, blockedUntil: current.blockedUntil };
    await storage.putMany({ [STATE_KEY]: state });
    return null;
  }

  /** Pause length after a failure. An answer about one request (a 4xx) does not pause anyone else. */
  function pauseAfter(error: ProviderError, policy: ProviderPolicy): number {
    switch (error.code) {
      case "rate_limited":
        return Math.min(MAX_BLOCK_MS, Math.max(policy.failureBackoffMs, (error.retryAfterSeconds ?? 0) * 1000));
      case "offline":
      case "timeout":
      case "aborted":
        return policy.failureBackoffMs;
      case "http_error":
        return (error.status ?? 0) >= 500 ? policy.failureBackoffMs : 0;
      case "invalid_response":
        return 0;
    }
  }

  async function failed(error: ProviderError, policy: ProviderPolicy): Promise<GateFailure> {
    const pause = pauseAfter(error, policy);
    if (pause > 0 && state !== undefined) {
      state = { ...state, blockedUntil: clock() + pause };
      await storage.putMany({ [STATE_KEY]: state });
    }
    return { ok: false, reason: "upstream", retryAfterSeconds: pause > 0 ? seconds(pause) : null };
  }

  const maxAgeSeconds = (oldestAt: number, policy: ProviderPolicy): number =>
    Math.max(0, Math.floor((oldestAt + policy.ttlMs - clock()) / 1000));

  async function metarLocked(ids: readonly string[]): Promise<MetarOutcome> {
    if (ids.length === 0 || ids.length > MAX_STATIONS || new Set(ids).size !== ids.length || !ids.every((id) => ICAO_PATTERN.test(id))) {
      return INTERNAL;
    }
    const policy = POLICIES.weather;
    const now = clock();
    const cached = await storage.getMany<StationEntry>(ids.map((id) => STATION_PREFIX + id));
    const entries = new Map<string, StationEntry>();
    for (const id of ids) {
      const entry = cached.get(STATION_PREFIX + id);
      if (entry !== undefined && fresh(entry.at, now, policy)) entries.set(id, entry);
    }

    const missing = ids.filter((id) => !entries.has(id));
    if (missing.length > 0) {
      const denied = await admit(policy, now);
      if (denied !== null) return denied;
      const provider = createWeatherProvider({
        fetch: guardedFetch("weather", fetcher),
        now: clock,
        timeoutMs: UPSTREAM_TIMEOUT_MS,
      });
      const result = await provider.fetch({ icaoIds: missing });
      if (!result.ok) return failed(result.error, policy);

      const newest = new Map<string, MetarReport>();
      for (const report of result.data.reports) {
        const known = newest.get(report.icao);
        if (missing.includes(report.icao) && (known === undefined || report.observedAt > known.observedAt)) {
          newest.set(report.icao, report);
        }
      }
      const stored: Record<string, StationEntry> = {};
      for (const id of missing) {
        const entry = { at: result.receivedAt, report: newest.get(id) ?? null };
        entries.set(id, entry);
        stored[STATION_PREFIX + id] = entry;
      }
      await remember(stored, policy);
    }

    const stations: StationResult[] = ids.map((icao) => {
      const entry = entries.get(icao) as StationEntry;
      return { icao, fetchedAt: entry.at, report: entry.report };
    });
    const oldest = Math.min(...stations.map((s) => s.fetchedAt));
    return { ok: true, stations, maxAgeSeconds: maxAgeSeconds(oldest, policy) };
  }

  /** Stores new entries and drops expired ones, so storage holds only what can still be served. */
  async function remember(stored: Record<string, StationEntry>, policy: ProviderPolicy): Promise<void> {
    try {
      await storage.putMany(stored);
      const now = clock();
      const all = await storage.listPrefix<StationEntry>(STATION_PREFIX);
      const expired = [...all].filter(([, entry]) => !fresh(entry.at, now, policy)).map(([key]) => key);
      if (expired.length > 0) await storage.deleteMany(expired);
    } catch {
      // The cache is an optimization. The shared budget still bounds upstream requests without it.
    }
  }

  async function networkLocked(id: NetworkId): Promise<NetworkOutcome> {
    if (!NETWORK_IDS.includes(id)) return INTERNAL;
    const policy = POLICIES[id];
    const key = `n:${id}`;
    const now = clock();
    const cached = (await storage.getMany<NetworkEntry>([key])).get(key);
    if (cached !== undefined && fresh(cached.at, now, policy)) {
      return { ok: true, snapshot: cached.snapshot, maxAgeSeconds: maxAgeSeconds(cached.at, policy) };
    }
    const denied = await admit(policy, now);
    if (denied !== null) return denied;
    const adapterOptions = { fetch: guardedFetch(id, fetcher), now: clock, timeoutMs: UPSTREAM_TIMEOUT_MS };
    const provider = id === "vatsim" ? createVatsimProvider(adapterOptions) : createIvaoProvider(adapterOptions);
    const result = await provider.fetch();
    if (!result.ok) return failed(result.error, policy);
    try {
      await storage.putMany({ [key]: { at: result.receivedAt, snapshot: result.data } satisfies NetworkEntry });
    } catch {
      // Not cached. The next request waits for the shared budget instead.
    }
    return { ok: true, snapshot: result.data, maxAgeSeconds: maxAgeSeconds(result.receivedAt, policy) };
  }

  return {
    metar: (ids) => serial(() => metarLocked(ids)).catch(() => INTERNAL),
    network: (id) => serial(() => networkLocked(id)).catch(() => INTERNAL),
  };
}
