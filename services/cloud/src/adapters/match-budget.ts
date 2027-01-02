import type { BudgetDecision, MatchBudgetPort } from "../match/ports";

/** The one shared counter. Tests name their own objects so they do not spend each other's day. */
export const MATCH_BUDGET_OBJECT = "daily";

/**
 * Binds the budget port to the MatchBudget Durable Object. Every isolate and region reaches the same object,
 * so the cap holds for all of them. A failed call rejects, and the handler then makes no model call.
 */
export function matchBudget(namespace: DurableObjectNamespace, name: string = MATCH_BUDGET_OBJECT): MatchBudgetPort {
  return {
    reserve(caller: string): Promise<BudgetDecision> {
      const stub = namespace.get(namespace.idFromName(name)) as unknown as MatchBudgetPort;
      return stub.reserve(caller);
    },
  };
}
