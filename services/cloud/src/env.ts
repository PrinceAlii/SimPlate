export type EnvironmentName = "dev" | "staging" | "production";

/** Bindings declared per environment in wrangler.jsonc. */
export interface Env {
  ENVIRONMENT: EnvironmentName;
  DB: D1Database;
  PACKS: R2Bucket;
  PAIR_RELAY: DurableObjectNamespace;
  PROVIDER_GATE: DurableObjectNamespace;
  MATCH_BUDGET: DurableObjectNamespace;
  /** Key for emailed sign-in codes, at least 32 characters. Set with `wrangler secret put AUTH_SECRET --env <name>`. */
  AUTH_SECRET?: string;
}
