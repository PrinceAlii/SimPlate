export type EnvironmentName = "dev" | "staging" | "production";

/** Bindings declared per environment in wrangler.jsonc. */
export interface Env {
  ENVIRONMENT: EnvironmentName;
  DB: D1Database;
  PACKS: R2Bucket;
  PAIR_RELAY: DurableObjectNamespace;
}
