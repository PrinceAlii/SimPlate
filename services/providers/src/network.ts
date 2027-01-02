import type { Attribution, Provider, ProviderErrorCode } from "./provider";

export type NetworkId = "vatsim" | "ivao";
export type NetworkSelection = NetworkId | "off";

export interface NetworkPilot {
  /** Network callsign. Untrusted text. */
  readonly callsign: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly altitudeFt: number | null;
  readonly groundspeedKt: number | null;
  readonly headingDeg: number | null;
  /** Time the network last received this client's position, milliseconds since the epoch. */
  readonly lastUpdatedAt: number;
}

export interface NetworkController {
  readonly callsign: string;
  /** Comm frequency in MHz, or null when the feed gives none in the airband. */
  readonly frequencyMhz: number | null;
  /** Facility short name from the feed (for example TWR), or null. */
  readonly position: string | null;
  readonly lastUpdatedAt: number;
}

export interface NetworkSnapshot {
  readonly network: NetworkId;
  /** Generation time stated by the feed, milliseconds since the epoch. */
  readonly feedUpdatedAt: number;
  /** Local time the response arrived. */
  readonly fetchedAt: number;
  readonly pilots: readonly NetworkPilot[];
  readonly controllers: readonly NetworkController[];
  /** Entries dropped for missing or invalid fields. */
  readonly rejectedCount: number;
}

export type NetworkProvider = Provider<void, NetworkSnapshot>;

export const DEFAULT_NETWORK_STALE_AFTER_SECONDS = 120;

export type NetworkLayerState = "off" | "loading" | "live" | "unavailable";

export interface NetworkLayerView {
  readonly selection: NetworkSelection;
  readonly state: NetworkLayerState;
  /** Shown on the map beside the traffic. Null only when the layer is off. */
  readonly networkName: string | null;
  readonly attribution: Attribution | null;
  readonly pilots: readonly NetworkPilot[];
  readonly controllers: readonly NetworkController[];
  /** Age of the feed's own timestamp, when a snapshot exists. */
  readonly feedAgeSeconds: number | null;
  /** Entries hidden because they, or the whole feed, are older than the limit. */
  readonly hiddenStaleCount: number;
  /** Set when the latest refresh failed. Data shown, if any, is from an earlier snapshot. */
  readonly refreshError: ProviderErrorCode | null;
}

export type RefreshOutcome = "updated" | "failed" | "skipped" | "discarded";

export interface NetworkLayerOptions {
  readonly providers: Readonly<Record<NetworkId, NetworkProvider>>;
  readonly now?: () => number;
  /** Feed and per-entry age limit. Older data is hidden. */
  readonly staleAfterSeconds?: number;
  readonly initialSelection?: NetworkSelection;
}

export interface NetworkLayer {
  select(selection: NetworkSelection): void;
  refresh(): Promise<RefreshOutcome>;
  view(): NetworkLayerView;
}

interface LayerData {
  snapshot: NetworkSnapshot | null;
  attempted: boolean;
  error: ProviderErrorCode | null;
  nextAllowedAt: number;
}

const emptyData = (): LayerData => ({ snapshot: null, attempted: false, error: null, nextAllowedAt: 0 });

/**
 * Shows at most one network. Selecting another network, or Off, drops the previous network's data and
 * discards any response still in flight for it. Nothing is requested while the layer is Off.
 */
export function createNetworkLayer(options: NetworkLayerOptions): NetworkLayer {
  const now = options.now ?? Date.now;
  const staleAfterMs = (options.staleAfterSeconds ?? DEFAULT_NETWORK_STALE_AFTER_SECONDS) * 1000;
  let selection: NetworkSelection = options.initialSelection ?? "off";
  let generation = 0;
  let data = emptyData();

  return {
    select(next) {
      if (next === selection) return;
      selection = next;
      generation += 1;
      data = emptyData();
    },

    async refresh() {
      if (selection === "off") return "skipped";
      const network = selection;
      const provider = options.providers[network];
      if (now() < data.nextAllowedAt) return "skipped";
      const started = generation;
      const interval = provider.descriptor.minRefreshIntervalMs;
      data.nextAllowedAt = now() + interval;
      const result = await provider.fetch();
      if (started !== generation) return "discarded";
      data.attempted = true;
      if (result.ok) {
        data.snapshot = result.data;
        data.error = null;
        return "updated";
      }
      data.error = result.error.code;
      const retryMs = (result.error.retryAfterSeconds ?? 0) * 1000;
      data.nextAllowedAt = Math.max(data.nextAllowedAt, now() + retryMs);
      return "failed";
    },

    view() {
      if (selection === "off") {
        return {
          selection,
          state: "off",
          networkName: null,
          attribution: null,
          pilots: [],
          controllers: [],
          feedAgeSeconds: null,
          hiddenStaleCount: 0,
          refreshError: null,
        };
      }
      const { descriptor } = options.providers[selection];
      const base = {
        selection,
        networkName: descriptor.name,
        attribution: descriptor.attribution,
        refreshError: data.error,
      } as const;
      const snapshot = data.snapshot;
      if (snapshot === null) {
        return {
          ...base,
          state: data.attempted ? "unavailable" : "loading",
          pilots: [],
          controllers: [],
          feedAgeSeconds: null,
          hiddenStaleCount: 0,
        };
      }
      // A timestamp ahead of the local receipt time cannot be newer than the receipt itself.
      const ageMs = (instant: number): number => Math.max(0, now() - Math.min(instant, snapshot.fetchedAt));
      const feedAgeMs = ageMs(snapshot.feedUpdatedAt);
      const total = snapshot.pilots.length + snapshot.controllers.length;
      if (feedAgeMs > staleAfterMs) {
        return {
          ...base,
          state: "unavailable",
          pilots: [],
          controllers: [],
          feedAgeSeconds: Math.floor(feedAgeMs / 1000),
          hiddenStaleCount: total,
        };
      }
      const pilots = snapshot.pilots.filter((p) => ageMs(p.lastUpdatedAt) <= staleAfterMs);
      const controllers = snapshot.controllers.filter((c) => ageMs(c.lastUpdatedAt) <= staleAfterMs);
      return {
        ...base,
        state: "live",
        pilots,
        controllers,
        feedAgeSeconds: Math.floor(feedAgeMs / 1000),
        hiddenStaleCount: total - pilots.length - controllers.length,
      };
    },
  };
}
