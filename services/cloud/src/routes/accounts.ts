import { createEmailOtp, unconfiguredMailer } from "../accounts/email-otp";
import { handleAccounts } from "../accounts/handler";
import { unconfiguredVerifier } from "../accounts/identity";
import { d1Sql } from "../adapters/d1-sql";
import { memoryRateLimiter } from "../adapters/memory-rate-limiter";
import type { Env } from "../env";
import { cryptoRandom, systemClock } from "../runtime";

// One limiter per isolate, per client. Sign-in proofs are the guessable surface, so they get the tightest
// bucket. The shared per-address limits for codes are in the database (`accounts/email-otp.ts`).
const limiter = memoryRateLimiter([
  { keyPrefix: "auth:start:", bucket: { capacity: 5, refillPerSecond: 1 / 60 } },
  { keyPrefix: "auth:proof:", bucket: { capacity: 10, refillPerSecond: 1 / 6 } },
  { keyPrefix: "account:", bucket: { capacity: 30, refillPerSecond: 1 } },
]);

/**
 * The deployed composition. It has no test identity verifier to pick. VATSIM Connect and the mail provider are
 * unconfigured until their credentials exist (task 7.6), so a deployed Worker issues no code and accepts no
 * VATSIM proof. The email secret is a Wrangler secret (`AUTH_SECRET`). Without it no code can be issued or checked.
 */
export function accountsRoute(request: Request, env: Env): Promise<Response> {
  const sql = d1Sql(env.DB);
  const emailOtp = createEmailOtp({ sql, mailer: unconfiguredMailer, clock: systemClock, random: cryptoRandom, secret: env.AUTH_SECRET });
  return handleAccounts(request, {
    sql,
    clock: systemClock,
    random: cryptoRandom,
    verifiers: { email_otp: emailOtp.verifier, vatsim_connect: unconfiguredVerifier },
    emailOtp,
    limiter,
  });
}
