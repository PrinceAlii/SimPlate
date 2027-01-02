import type { MatchRanker } from "../../src/match/ports";
import type { RankInput } from "../../src/match/validate";

/**
 * Stand-in for the Bedrock adapter. It makes no network call. Tests give it
 * the raw output a model might produce, including malformed output.
 */
export class MockRanker implements MatchRanker {
  readonly calls: RankInput[] = [];
  signal: AbortSignal | undefined;

  constructor(private readonly behavior: (input: RankInput, signal: AbortSignal) => unknown) {}

  rank(input: RankInput, options: { signal: AbortSignal }): Promise<unknown> {
    this.calls.push(input);
    this.signal = options.signal;
    try {
      return Promise.resolve(this.behavior(input, options.signal));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error("mock failure"));
    }
  }
}
