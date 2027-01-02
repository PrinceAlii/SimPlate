import type { RankInput } from "./validate";

/**
 * Model port for PDF match ranking. An adapter (Amazon Bedrock in production)
 * returns whatever the model produced. The handler treats the result as
 * untrusted and validates it against the request's candidate ids, so an
 * adapter never needs to sanitize and must never add text of its own.
 */
export interface MatchRanker {
  /** Rejects when the provider fails or the signal aborts. Resolves with unvalidated output. */
  rank(input: RankInput, options: { signal: AbortSignal }): Promise<unknown>;
}

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/** One request costs one token for each key. Every key must allow the request. */
export interface RateLimiter {
  check(keys: readonly string[]): Promise<RateDecision>;
}

export type CallerDecision =
  | { ok: true; /** Stable name for the caller that carries no address or identifier, used to count its calls. */ caller: string }
  | { ok: false };

/** Decides whether a request comes from a caller allowed to spend model calls. Rejects when it cannot decide. */
export interface CallerAuthorizer {
  authorize(request: Request): Promise<CallerDecision>;
}

export type BudgetDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * The hard cap on model calls. One counter is shared by every isolate. `reserve` spends one call and is not
 * refunded, because a model call that fails or times out may still be billed. Rejects when the count cannot
 * be read, and the handler then makes no call.
 */
export interface MatchBudgetPort {
  reserve(caller: string): Promise<BudgetDecision>;
}
