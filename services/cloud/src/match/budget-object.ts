import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { createBudget, type BudgetState } from "./budget";
import type { BudgetDecision, MatchBudgetPort } from "./ports";

const STATE_KEY = "budget";

/**
 * The shared counter for model calls (`idFromName("daily")`). Storage holds the UTC day, a total and a count
 * per hashed caller, so it survives eviction. It receives no address, header or request body.
 */
export class MatchBudget extends DurableObject<Env> implements MatchBudgetPort {
  readonly #budget: MatchBudgetPort;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#budget = createBudget({
      store: {
        load: () => ctx.storage.get<BudgetState>(STATE_KEY),
        save: (state) => ctx.storage.put(STATE_KEY, state),
      },
    });
  }

  reserve(caller: string): Promise<BudgetDecision> {
    if (typeof caller !== "string" || caller.length === 0 || caller.length > 64) {
      return Promise.resolve({ allowed: false, retryAfterSeconds: 60 });
    }
    return this.#budget.reserve(caller);
  }
}
