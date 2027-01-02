/**
 * Data freshness from age (R5.2, R6.3, PRODUCT_SPEC "Connect services"). One rule for every
 * timestamped feed: telemetry receipt, weather reports, network traffic. A reading is `fresh`
 * below the stale threshold, `stale` from that threshold, and `expired` from the expiry
 * threshold. The boundary belongs to the more degraded state. What each state means on screen
 * (keep and label, or hide) is the caller's decision. Thresholds come from a policy.
 *
 * Age is never guessed. An age that is not a finite number, or a timestamp that cannot be
 * parsed, reads as `expired` so an unknown age is never shown as current.
 *
 * Telemetry freshness must use monotonic receipt time, not wall-clock time. Callers pass the
 * age in milliseconds for that case.
 */

export const DATA_FRESHNESS_STATES = ["fresh", "stale", "expired"] as const;
export type DataFreshness = (typeof DATA_FRESHNESS_STATES)[number];

export interface DataFreshnessPolicy {
  /** Age at which a reading becomes stale. Greater than 0. */
  staleAfterMs: number;
  /** Age at which a reading expires. Not less than `staleAfterMs`. */
  expiredAfterMs: number;
}

/**
 * Indicative test defaults for own-aircraft telemetry: live under 2 s, stale from 2 s, hidden
 * from 10 s (R5.2). To be replaced by measured values.
 */
export const TELEMETRY_FRESHNESS_POLICY: Readonly<DataFreshnessPolicy> = { staleAfterMs: 2000, expiredAfterMs: 10000 };

export interface DataFreshnessReading {
  state: DataFreshness;
  /** Whole-millisecond age, clamped at 0. `null` when it cannot be known. */
  ageMs: number | null;
  /** Whole seconds, rounded down, for "8 seconds old" wording. `null` when the age is unknown. */
  ageSeconds: number | null;
  /** The observation time is later than now. The age reads as 0. */
  futureDated: boolean;
}

export function isValidFreshnessPolicy(policy: DataFreshnessPolicy): boolean {
  return Number.isFinite(policy.staleAfterMs) && policy.staleAfterMs > 0 &&
    Number.isFinite(policy.expiredAfterMs) && policy.expiredAfterMs >= policy.staleAfterMs;
}

/** Classifies an age in milliseconds. An invalid policy or age is `expired`. */
export function classifyDataFreshness(ageMs: number, policy: DataFreshnessPolicy): DataFreshness {
  if (!isValidFreshnessPolicy(policy) || Number.isNaN(ageMs) || ageMs === Number.NEGATIVE_INFINITY) return "expired";
  if (ageMs >= policy.expiredAfterMs) return "expired";
  if (ageMs >= policy.staleAfterMs) return "stale";
  return "fresh";
}

/** Freshness from an age in milliseconds. */
export function readDataFreshnessFromAge(ageMs: number, policy: DataFreshnessPolicy): DataFreshnessReading {
  if (!Number.isFinite(ageMs)) {
    return { state: "expired", ageMs: null, ageSeconds: null, futureDated: false };
  }
  const futureDated = ageMs < 0;
  const clamped = futureDated ? 0 : Math.floor(ageMs);
  return {
    state: classifyDataFreshness(clamped, policy),
    ageMs: clamped,
    ageSeconds: Math.floor(clamped / 1000),
    futureDated,
  };
}

const RFC3339_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Epoch milliseconds for an RFC 3339 date-time with an explicit offset, as the contracts use.
 * `null` for anything else, so a zone-less string is never read in the device's local zone.
 *
 * The date must exist (no 30 February), the hour is 00 to 23 (no 24:00), minutes and seconds are
 * 00 to 59 (no leap second) and the offset is at most 23:59. `Date.parse` is not used because it
 * accepts the first two. Fractional seconds count to the millisecond and extra digits are cut.
 * Year 0000 is read as a proleptic Gregorian year, not as 1900.
 */
export function parseInstantMs(text: string): number | null {
  const match = RFC3339_INSTANT.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  if (hour > 23 || minute > 59 || second > 59) return null;

  // `Date.UTC` reads years 0 to 99 as 1900 to 1999, so set the full year on a zero date instead.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;

  let offsetMs = 0;
  if (match[8] !== undefined) {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMs = (match[8] === "+" ? 1 : -1) * (offsetHour * 60 + offsetMinute) * 60_000;
  }
  const fractionMs = match[7] === undefined ? 0 : Number(match[7].slice(0, 3).padEnd(3, "0"));
  return date.getTime() + ((hour * 60 + minute) * 60 + second) * 1000 + fractionMs - offsetMs;
}

/** Freshness of a report observed at an RFC 3339 timestamp, judged at `nowMs` (epoch milliseconds). */
export function readDataFreshness(observedAt: string, nowMs: number, policy: DataFreshnessPolicy): DataFreshnessReading {
  const observedMs = parseInstantMs(observedAt);
  if (observedMs === null || !Number.isFinite(nowMs)) {
    return { state: "expired", ageMs: null, ageSeconds: null, futureDated: false };
  }
  return readDataFreshnessFromAge(nowMs - observedMs, policy);
}
