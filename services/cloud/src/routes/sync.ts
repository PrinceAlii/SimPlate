import { createAccountService } from "../accounts/service";
import { d1Sql } from "../adapters/d1-sql";
import { memoryRateLimiter } from "../adapters/memory-rate-limiter";
import type { Env } from "../env";
import { cryptoRandom, systemClock } from "../runtime";
import { handleSync } from "../sync/handler";

// Per isolate. `sync:client:` counts every request, including ones with a bad session. `sync:push:` is sized for
// a device that sends batches of 50 changes while it catches up. `sync:export:` keeps the heavy read rare.
const limiter = memoryRateLimiter([
  { keyPrefix: "sync:client:", bucket: { capacity: 60, refillPerSecond: 1 } },
  { keyPrefix: "sync:account:", bucket: { capacity: 60, refillPerSecond: 2 } },
  { keyPrefix: "sync:push:", bucket: { capacity: 20, refillPerSecond: 1 } },
  { keyPrefix: "sync:export:", bucket: { capacity: 2, refillPerSecond: 1 / 60 } },
]);

export function syncRoute(request: Request, env: Env): Promise<Response> {
  const sql = d1Sql(env.DB);
  return handleSync(request, { sql, clock: systemClock, accounts: createAccountService({ sql, clock: systemClock, random: cryptoRandom }), limiter });
}
