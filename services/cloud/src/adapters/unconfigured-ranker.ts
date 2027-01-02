import type { MatchRanker } from "../match/ports";

/**
 * Ranker bound in the Worker until a Bedrock adapter and AWS credentials
 * exist (VC-MATCH-2/3). It makes no network call. The route answers with
 * `match_service_unavailable`, and the client offers manual linking.
 */
export const unconfiguredRanker: MatchRanker = {
  rank() {
    return Promise.reject(new Error("no ranker configured"));
  },
};
