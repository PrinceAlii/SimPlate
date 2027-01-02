import { memoryRateLimiter } from "../adapters/memory-rate-limiter";
import type { Env } from "../env";
import { handleProviders } from "../providers/handler";
import type { ProviderGatePort } from "../providers/types";
import type { RateLimiter } from "../match/ports";

// One limiter per isolate. It keeps a single client from draining the shared upstream budget with requests for
// many different stations: about 12 requests a minute per client after a burst of 20. Cache hits cost the same as
// misses, because the Worker cannot tell them apart.
const defaultLimiter = memoryRateLimiter([
  { keyPrefix: "providers:client:", bucket: { capacity: 20, refillPerSecond: 1 / 5 } },
]);

export function providersRoute(request: Request, env: Env, limiter: RateLimiter = defaultLimiter): Promise<Response> {
  return handleProviders(request, {
    limiter,
    gate: (provider) => env.PROVIDER_GATE.get(env.PROVIDER_GATE.idFromName(provider)) as unknown as ProviderGatePort,
  });
}
