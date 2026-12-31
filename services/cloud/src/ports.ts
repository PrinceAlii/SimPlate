/**
 * Provider-neutral ports. Route code depends on these, and adapters in
 * `adapters/` bind them to Cloudflare services.
 */
export interface DatabaseProbe {
  /** Resolves true when a trivial query succeeds. Never throws. */
  ping(): Promise<boolean>;
}
