import type { Provider, ProviderErrorCode } from "./provider";
import {
  assessWeatherFreshness,
  DEFAULT_WEATHER_STALE_AFTER_SECONDS,
  normalizeIcao,
  type MetarFetchData,
  type MetarQuery,
  type MetarReport,
  type WeatherFreshness,
} from "./weather";

export interface WeatherFeedState {
  /** `never` until the first refresh for this station finishes. */
  readonly state: "never" | "ok" | "failed";
  readonly lastAttemptAt: number | null;
  readonly lastSuccessAt: number | null;
  readonly error: ProviderErrorCode | null;
}

export interface WeatherSnapshot {
  readonly icao: string;
  /** Last timestamped report kept for this station, or null when none has been received. */
  readonly report: MetarReport | null;
  readonly freshness: WeatherFreshness | null;
  readonly feed: WeatherFeedState;
}

export interface WeatherServiceOptions {
  readonly provider: Provider<MetarQuery, MetarFetchData>;
  readonly now?: () => number;
  readonly staleAfterSeconds?: number;
  /** Reports restored from the client's own storage. */
  readonly initial?: readonly MetarReport[];
}

export interface WeatherService {
  refresh(icaoIds: readonly string[]): Promise<readonly WeatherSnapshot[]>;
  get(icao: string): WeatherSnapshot;
  /** Retained reports, for the client to persist. */
  reports(): readonly MetarReport[];
}

const NEVER: WeatherFeedState = { state: "never", lastAttemptAt: null, lastSuccessAt: null, error: null };

/**
 * Keeps the newest timestamped report per station. A failed or empty refresh never removes a report,
 * and an older report never replaces a newer one. Staleness is computed from the observation time on
 * every read, so a kept report goes stale as time passes.
 */
export function createWeatherService(options: WeatherServiceOptions): WeatherService {
  const now = options.now ?? Date.now;
  const staleAfter = options.staleAfterSeconds ?? DEFAULT_WEATHER_STALE_AFTER_SECONDS;
  const retained = new Map<string, MetarReport>();
  const feeds = new Map<string, WeatherFeedState>();

  const keep = (report: MetarReport): void => {
    const current = retained.get(report.icao);
    if (current === undefined || report.observedAt >= current.observedAt) retained.set(report.icao, report);
  };
  for (const report of options.initial ?? []) keep(report);

  const snapshot = (icao: string): WeatherSnapshot => {
    const report = retained.get(icao) ?? null;
    return {
      icao,
      report,
      freshness: report === null ? null : assessWeatherFreshness(report.observedAt, now(), staleAfter),
      feed: feeds.get(icao) ?? NEVER,
    };
  };

  return {
    async refresh(icaoIds) {
      const ids = [...new Set(icaoIds.map((id) => normalizeIcao(id)).filter((id): id is string => id !== null))];
      if (ids.length === 0) return [];
      const attemptedAt = now();
      const result = await options.provider.fetch({ icaoIds: ids });
      const previous = (id: string): WeatherFeedState => feeds.get(id) ?? NEVER;
      if (!result.ok) {
        for (const id of ids) {
          feeds.set(id, {
            state: "failed",
            lastAttemptAt: attemptedAt,
            lastSuccessAt: previous(id).lastSuccessAt,
            error: result.error.code,
          });
        }
      } else {
        for (const report of result.data.reports) if (ids.includes(report.icao)) keep(report);
        for (const id of ids) {
          feeds.set(id, { state: "ok", lastAttemptAt: attemptedAt, lastSuccessAt: result.receivedAt, error: null });
        }
      }
      return ids.map(snapshot);
    },
    get(icao) {
      return snapshot(normalizeIcao(icao) ?? icao.toUpperCase());
    },
    reports() {
      return [...retained.values()];
    },
  };
}
