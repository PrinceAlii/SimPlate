import type { RateDecision, RateLimiter } from "../match/ports";

export interface Bucket {
  capacity: number;
  /** Tokens added per second. */
  refillPerSecond: number;
}

interface State {
  tokens: number;
  at: number;
}

const MAX_KEYS = 5_000;
/** Pruning stops here, so the next prune is a thousand new keys away and no call past the limit walks them all. */
const LOW_WATER = 4_000;

/**
 * Token buckets held in this isolate's memory. Each Worker isolate counts on
 * its own, so this bounds a burst from one client and the spend of one isolate.
 * It is not a global quota. A global quota needs a shared counter (Durable
 * Object or Workers rate limiting binding), which needs a wrangler change.
 *
 * At most `MAX_KEYS` keys are kept. When there are more, keys that have refilled are dropped first, because
 * dropping them changes nothing. If that is not enough, the keys with the most tokens left go next, so a client
 * that used its allowance stays limited while other clients arrive. A flood of new keys cannot reset it.
 */
export function memoryRateLimiter(
  rules: { keyPrefix: string; bucket: Bucket }[],
  now: () => number = Date.now,
): RateLimiter {
  const states = new Map<string, State>();

  function ruleFor(key: string): Bucket | undefined {
    return rules.find((r) => key.startsWith(r.keyPrefix))?.bucket;
  }

  function refilled(state: State, bucket: Bucket, at: number): number {
    return Math.min(bucket.capacity, state.tokens + ((at - state.at) / 1000) * bucket.refillPerSecond);
  }

  function prune(at: number): void {
    if (states.size <= MAX_KEYS) return;
    const kept: { key: string; left: number }[] = [];
    for (const [key, state] of states) {
      const bucket = ruleFor(key);
      const tokens = bucket === undefined ? Infinity : refilled(state, bucket, at);
      if (bucket === undefined || tokens >= bucket.capacity) states.delete(key);
      else kept.push({ key, left: tokens / bucket.capacity });
    }
    if (states.size <= LOW_WATER) return;
    // Least limited first. Map order is insertion order, and the sort is stable, so ties drop the oldest key.
    kept.sort((x, y) => y.left - x.left);
    for (const { key } of kept.slice(0, states.size - LOW_WATER)) states.delete(key);
  }

  return {
    check(keys): Promise<RateDecision> {
      const at = now();
      prune(at);
      const next: [string, State][] = [];
      let wait = 0;
      for (const key of keys) {
        const bucket = ruleFor(key);
        if (bucket === undefined) continue;
        const state = states.get(key) ?? { tokens: bucket.capacity, at };
        const tokens = refilled(state, bucket, at);
        if (tokens < 1) {
          wait = Math.max(wait, Math.ceil((1 - tokens) / bucket.refillPerSecond));
        } else {
          next.push([key, { tokens: tokens - 1, at }]);
        }
      }
      if (wait > 0) return Promise.resolve({ allowed: false, retryAfterSeconds: wait });
      for (const [key, state] of next) states.set(key, state);
      return Promise.resolve({ allowed: true });
    },
  };
}
