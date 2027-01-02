import type { Clock, RandomSource } from "../runtime";
import { hmacSha256Hex, isoTime, newId } from "../runtime";
import { constantTimeEqual } from "../relay/protocol";
import { first, type SqlDatabase } from "../sql";
import { IdentityUnavailableError, type EmailProof, type IdentityVerifier, type Purpose } from "./identity";
import { OTP } from "./otp-limits";
import { otpMessage, type OtpMessage } from "./otp-message";

/** Delivers a message. The production adapter needs a mail provider and credentials, which do not exist yet. */
export interface OtpMailer {
  send(message: OtpMessage): Promise<void>;
}

/** Sends nothing. The deployed Worker binds this until a mail provider is set up, so no code can be issued. */
export const unconfiguredMailer: OtpMailer = {
  send: () => Promise.reject(new IdentityUnavailableError("no mail provider")),
};

export type StartResult =
  | { ok: true; challengeId: string; expiresAt: string }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "unavailable" };

export interface EmailOtp {
  /**
   * Issues a code for one purpose. `client` is the requester's rate limit key. It is stored only as a keyed hash
   * and leaves with the challenge, so a request counts against the requester as well as against the address.
   */
  start(email: string, purpose: Purpose, client: string): Promise<StartResult>;
  verifier: IdentityVerifier<EmailProof>;
}

export interface EmailOtpDeps {
  sql: SqlDatabase;
  mailer: OtpMailer;
  clock: Clock;
  random: RandomSource;
  /** Key for the code hash. Fewer than 32 characters or absent means the service cannot issue or check codes. */
  secret: string | undefined;
}

/** Addresses compare in lower case. Nothing else is normalized, so a plus address is a different address. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** A uniform code of `OTP.digits` digits, drawn without modulo bias. */
function newCode(random: RandomSource): string {
  const limit = 4_200_000_000; // the largest multiple of 10^8 below 2^32
  for (;;) {
    const b = random.bytes(4);
    const n = ((b[0] ?? 0) * 2 ** 24 + (b[1] ?? 0) * 2 ** 16 + (b[2] ?? 0) * 2 ** 8 + (b[3] ?? 0));
    if (n < limit) return String(n % 10 ** OTP.digits).padStart(OTP.digits, "0");
  }
}

/**
 * Emailed one-time codes. A code belongs to one challenge and one purpose, and is stored only as a keyed hash
 * of the challenge, the address, the purpose and the code. It works once, for 10 minutes, and for 5 tries. A try
 * is counted before the code is compared, so parallel guesses cannot exceed the limit.
 *
 * Starting a code is limited four ways, all in one statement that also inserts the challenge, so requests that
 * overlap cannot pass a limit together: per address and client, per address from all clients, per client per
 * day, and all together per day. Several codes for one address can be valid together, so a stranger who asks
 * for codes cannot cancel the pilot's code. A stranger's requests count against the stranger's own allowance
 * for that address, and the pilot's requests come from another client.
 */
export function createEmailOtp(deps: EmailOtpDeps): EmailOtp {
  const { sql, mailer, clock, random } = deps;
  const usable = deps.secret !== undefined && deps.secret.length >= 32;
  const key = deps.secret ?? "";

  const hash = (challengeId: string, email: string, purpose: Purpose, code: string): Promise<string> =>
    hmacSha256Hex(key, `${challengeId}\n${email}\n${purpose}\n${code}`);
  const clientHash = async (client: string): Promise<string> => (await hmacSha256Hex(key, `client\n${client}`)).slice(0, 32);

  /** Seconds until one of the limits that refused a start opens again. */
  async function retryAfter(email: string, client: string, now: number): Promise<number> {
    const window = isoTime(now - OTP.startWindowMs);
    const day = isoTime(now - 24 * 60 * 60_000);
    const reopens = (rows: { created_at: string }[], limit: number, span: number): number => {
      if (rows.length < limit) return 0;
      const blocking = Date.parse(rows[rows.length - limit]?.created_at ?? isoTime(now));
      return Math.ceil((blocking + span - now) / 1000);
    };
    const mine = await sql.all<{ created_at: string }>("SELECT created_at FROM otp_challenges WHERE email = ? AND client = ? AND created_at > ? ORDER BY created_at", [email, client, window]);
    const address = await sql.all<{ created_at: string }>("SELECT created_at FROM otp_challenges WHERE email = ? AND created_at > ? ORDER BY created_at", [email, window]);
    const today = await sql.all<{ created_at: string }>("SELECT created_at FROM otp_challenges WHERE client = ? AND created_at > ? ORDER BY created_at", [client, day]);
    const wait = Math.max(
      reopens(mine, OTP.startsPerEmail, OTP.startWindowMs),
      reopens(address, OTP.startsPerEmailAllClients, OTP.startWindowMs),
      reopens(today, OTP.startsPerClientPerDay, 24 * 60 * 60_000),
    );
    // When none of the three is full, the total for all clients refused it. Ask again in an hour.
    return Math.max(1, wait > 0 ? wait : 3600);
  }

  return {
    async start(rawEmail, purpose, rawClient) {
      if (!usable) return { ok: false, reason: "unavailable" };
      const email = normalizeEmail(rawEmail);
      const client = await clientHash(rawClient);
      const now = clock.now();
      await sql.run("DELETE FROM otp_challenges WHERE created_at < ?", [isoTime(now - OTP.retentionMs)]);

      const challengeId = newId(random);
      const code = newCode(random);
      const expiresAt = isoTime(now + OTP.ttlMs);
      const window = isoTime(now - OTP.startWindowMs);
      const day = isoTime(now - 24 * 60 * 60_000);
      // The counts and the insert are one statement. Two requests cannot both see room for the last slot.
      const inserted = await sql.run(
        `INSERT INTO otp_challenges (id, email, purpose, client, code_hash, created_at, expires_at, failed_attempts)
         SELECT ?, ?, ?, ?, ?, ?, ?, 0
         WHERE (SELECT COUNT(*) FROM otp_challenges WHERE email = ? AND client = ? AND created_at > ?) < ?
           AND (SELECT COUNT(*) FROM otp_challenges WHERE email = ? AND created_at > ?) < ?
           AND (SELECT COUNT(*) FROM otp_challenges WHERE client = ? AND created_at > ?) < ?
           AND (SELECT COUNT(*) FROM otp_challenges WHERE created_at > ?) < ?`,
        [
          challengeId, email, purpose, client, await hash(challengeId, email, purpose, code), isoTime(now), expiresAt,
          email, client, window, OTP.startsPerEmail,
          email, window, OTP.startsPerEmailAllClients,
          client, day, OTP.startsPerClientPerDay,
          day, OTP.startsPerDay,
        ],
      );
      if (inserted !== 1) return { ok: false, reason: "rate_limited", retryAfterSeconds: await retryAfter(email, client, now) };

      try {
        await mailer.send(otpMessage(email, code, purpose));
      } catch {
        await sql.run("DELETE FROM otp_challenges WHERE id = ?", [challengeId]);
        return { ok: false, reason: "unavailable" };
      }
      return { ok: true, challengeId, expiresAt };
    },

    verifier: {
      async verify(proof, purpose) {
        if (!usable) throw new IdentityUnavailableError("no secret");
        const now = clock.now();
        // Take the try first. Zero rows means unknown, expired or used up.
        const taken = await sql.run(
          "UPDATE otp_challenges SET failed_attempts = failed_attempts + 1 WHERE id = ? AND failed_attempts < ? AND expires_at > ?",
          [proof.challengeId, OTP.maxAttempts, isoTime(now)],
        );
        if (taken !== 1) return null;
        const row = await first<{ email: string; purpose: string; code_hash: string }>(sql, "SELECT email, purpose, code_hash FROM otp_challenges WHERE id = ?", [proof.challengeId]);
        if (row === null) return null;
        // A code for another purpose fails like a wrong code and has used one try. The purpose is in the hash too.
        if (row.purpose !== purpose) return null;
        if (!constantTimeEqual(row.code_hash, await hash(proof.challengeId, row.email, purpose, proof.code))) return null;
        // Single use: only the request that deletes the row signs in.
        if ((await sql.run("DELETE FROM otp_challenges WHERE id = ?", [proof.challengeId])) !== 1) return null;
        return { method: "email_otp" as const, subject: row.email };
      },
    },
  };
}
