import type { BudgetDecision, MatchBudgetPort } from "./ports";

/**
 * Hard limits on model calls, counted per UTC day and shared by every caller and every isolate (the Durable
 * Object in `adapters/match-budget.ts` owns the one counter).
 *
 * The daily cap is sized from docs/HOSTING_AND_OPERATIONS.md: about US$0.00225 a match at the placeholder
 * rates, so 100 a day is at most about US$7 in a 31-day month against the US$9.74 (A$15) launch target for
 * everything, and about six times the planning case of 500 matches a month. The per-caller cap keeps one pair
 * from spending the whole day. Both are constants on purpose: a client or a misconfiguration cannot raise them.
 */
export const MATCH_DAILY_CAP = 100;
export const MATCH_CALLER_CAP = 20;

export interface BudgetLimits {
  daily: number;
  perCaller: number;
}

/** What the counter stores: the day, the total, and a count per hashed caller. No address, no request. */
export interface BudgetState {
  /** UTC day as YYYY-MM-DD. */
  day: string;
  total: number;
  callers: Record<string, number>;
}

export interface BudgetStore {
  load(): Promise<BudgetState | undefined>;
  save(state: BudgetState): Promise<void>;
}

export interface BudgetOptions {
  store: BudgetStore;
  now?: () => number;
  limits?: BudgetLimits;
}

const DAY_SECONDS = 24 * 60 * 60;

const utcDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

function secondsToNextDay(at: number): number {
  const secondsIntoDay = Math.floor((at % (DAY_SECONDS * 1000)) / 1000);
  return Math.max(1, DAY_SECONDS - secondsIntoDay);
}

function isState(value: unknown): value is BudgetState {
  if (typeof value !== "object" || value === null) return false;
  const state = value as Partial<BudgetState>;
  return (
    typeof state.day === "string" &&
    typeof state.total === "number" &&
    Number.isFinite(state.total) &&
    typeof state.callers === "object" &&
    state.callers !== null &&
    Object.values(state.callers).every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

/**
 * Counts model calls against the daily cap and the per-caller cap. Calls run one at a time, so concurrent
 * requests cannot overshoot either cap. A refused call spends nothing. Stored state that cannot be read as a
 * count is treated as a spent day, never as a fresh one, so damaged storage cannot raise the cap.
 */
export function createBudget(options: BudgetOptions): MatchBudgetPort {
  const clock = options.now ?? Date.now;
  const limits = options.limits ?? { daily: MATCH_DAILY_CAP, perCaller: MATCH_CALLER_CAP };
  let tail: Promise<unknown> = Promise.resolve();

  async function reserveLocked(caller: string): Promise<BudgetDecision> {
    const at = clock();
    const today = utcDay(at);
    const stored = await options.store.load();
    if (stored !== undefined && !isState(stored)) return { allowed: false, retryAfterSeconds: secondsToNextDay(at) };

    // A stored day in the future (the clock moved back) keeps counting under that day instead of starting over.
    const state: BudgetState = stored === undefined || today > stored.day ? { day: today, total: 0, callers: {} } : stored;
    const used = Object.hasOwn(state.callers, caller) ? state.callers[caller] : 0;
    if (state.total >= limits.daily || used >= limits.perCaller) {
      return { allowed: false, retryAfterSeconds: secondsToNextDay(at) };
    }
    await options.store.save({ day: state.day, total: state.total + 1, callers: { ...state.callers, [caller]: used + 1 } });
    return { allowed: true };
  }

  return {
    reserve(caller) {
      const run = tail.then(() => reserveLocked(caller));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
