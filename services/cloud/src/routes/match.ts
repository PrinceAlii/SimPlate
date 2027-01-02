import { matchBudget } from "../adapters/match-budget";
import { memoryRateLimiter } from "../adapters/memory-rate-limiter";
import { relayDeviceAuthorizer } from "../adapters/relay-device-authorizer";
import { unconfiguredRanker } from "../adapters/unconfigured-ranker";
import type { Env } from "../env";
import { handleMatchRank, type MatchDeps } from "../match/handler";

// One limiter per isolate, per client (an IPv6 address counts as its /64). Each call can cost a model
// invocation, so the burst is small: a few requests, then one every six seconds. It counts every request,
// including refused ones, so guessing credentials is limited. It is not the spending limit. The shared daily cap
// in the MatchBudget Durable Object is, and it holds across isolates.
const limiter = memoryRateLimiter([{ keyPrefix: "match:client:", bucket: { capacity: 5, refillPerSecond: 1 / 6 } }]);

export function matchRoute(request: Request, env: Env, deps?: MatchDeps): Promise<Response> {
  return handleMatchRank(
    request,
    deps ?? {
      ranker: unconfiguredRanker,
      limiter,
      authorizer: relayDeviceAuthorizer(env.PAIR_RELAY),
      budget: matchBudget(env.MATCH_BUDGET),
    },
  );
}
