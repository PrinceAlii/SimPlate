/** Token bucket. `take` returns false when the bucket cannot pay the cost. */
export class TokenBucket {
  #tokens: number;
  #at: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    now: number,
  ) {
    this.#tokens = capacity;
    this.#at = now;
  }

  take(cost: number, now: number): boolean {
    this.#tokens = Math.min(this.capacity, this.#tokens + ((now - this.#at) / 1000) * this.refillPerSecond);
    this.#at = now;
    if (this.#tokens < cost) return false;
    this.#tokens -= cost;
    return true;
  }

  /** Whole seconds until one token is available. */
  secondsUntilAvailable(): number {
    return Math.max(1, Math.ceil((1 - this.#tokens) / this.refillPerSecond));
  }
}

/**
 * Counts failed credential checks per subject in a sliding window. After
 * `max` failures the subject is blocked until the window has passed.
 *
 * It holds at most `maxSubjects` subjects. Past that, the subject that has been
 * tracked longest is dropped, so many sources cannot grow it without bound
 * and a new source is never refused only because the table is full.
 */
export class FailureTracker {
  readonly #failures = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxSubjects = 1024,
  ) {}

  /** Seconds to wait, or 0 when the subject may try. */
  retryAfterSeconds(subject: string, now: number): number {
    const recent = this.#recent(subject, now);
    if (recent.length < this.max) return 0;
    const oldest = recent[0] ?? now;
    return Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
  }

  record(subject: string, now: number): void {
    const recent = this.#recent(subject, now);
    recent.push(now);
    this.#failures.set(subject, recent);
    if (this.#failures.size > 256) {
      for (const key of [...this.#failures.keys()]) this.#recent(key, now);
    }
    for (const key of this.#failures.keys()) {
      if (this.#failures.size <= this.maxSubjects) break;
      if (key !== subject) this.#failures.delete(key);
    }
  }

  reset(subject: string): void {
    this.#failures.delete(subject);
  }

  #recent(subject: string, now: number): number[] {
    const recent = (this.#failures.get(subject) ?? []).filter((at) => at > now - this.windowMs);
    if (recent.length === 0) this.#failures.delete(subject);
    else this.#failures.set(subject, recent);
    return recent;
  }
}
