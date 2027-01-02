import { bearerToken, badRequest, json, limited, methodNotAllowed, noContent, notFound, readContract, serverError, tooManyRequests, unauthenticated } from "../api";
import { clientKey } from "../client";
import { errorResponse } from "../errors";
import type { RateLimiter } from "../match/ports";
import type { Clock, RandomSource } from "../runtime";
import type { SqlDatabase } from "../sql";
import { normalizeEmail, type EmailOtp } from "./email-otp";
import { IdentityUnavailableError, type IdentityMethod, type IdentityVerifier, type IdentityVerifiers, type Proof, type Purpose, type VerifiedIdentity } from "./identity";
import { createAccountService, type AccountService, type SessionContext } from "./service";

export const ACCOUNT_SCHEMA_VERSION = "1.0";
const MAX_BODY_BYTES = 16 * 1024;
const DEVICE_ID = /^[A-Za-z0-9_-]{6,64}$/;

export interface AccountsDeps {
  sql: SqlDatabase;
  clock: Clock;
  random: RandomSource;
  verifiers: IdentityVerifiers;
  emailOtp: Pick<EmailOtp, "start">;
  /** Counts by key prefix: `auth:start:`, `auth:proof:` and `account:`, each followed by the client key. */
  limiter: RateLimiter;
}

type Verified = { ok: true; identity: VerifiedIdentity } | { ok: false; response: Response };

/** The verifier for the proof's method. A proof only goes to the verifier of its own method. */
function verifierFor(verifiers: IdentityVerifiers, proof: Proof): IdentityVerifier {
  return verifiers[proof.method];
}

/** The route fixes the purpose. A proof that was issued for another purpose does not verify. */
async function verify(deps: AccountsDeps, proof: Proof, purpose: Purpose): Promise<Verified> {
  try {
    const identity = await verifierFor(deps.verifiers, proof).verify(proof, purpose);
    if (identity === null) return { ok: false, response: errorResponse(401, "permission_denied", { remedy: "sign_in" }) };
    return { ok: true, identity };
  } catch (error) {
    if (error instanceof IdentityUnavailableError) return { ok: false, response: errorResponse(503, "provider_unavailable") };
    throw error;
  }
}

/**
 * Accounts: sign-in with an identity proof, sessions, linking, unlinking, devices and deletion. There is no
 * password. Linking, unlinking and deletion each need a fresh proof of an identity the account already has, as
 * well as the session, so a stolen session token alone changes none of them.
 */
export async function handleAccounts(request: Request, deps: AccountsDeps): Promise<Response> {
  try {
    return await route(request, deps);
  } catch {
    // No detail leaves the service. Nothing here logs the request.
    return serverError();
  }
}

async function route(request: Request, deps: AccountsDeps): Promise<Response> {
  const { pathname } = new URL(request.url);
  const accounts = createAccountService(deps);
  const client = clientKey(request);

  const authenticated = async (): Promise<SessionContext | Response> => {
    const token = bearerToken(request);
    if (token === null) return unauthenticated();
    return (await accounts.authenticate(token)) ?? unauthenticated();
  };

  switch (pathname) {
    case "/v1/auth/email/start": {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const blocked = await limited(deps.limiter, [`auth:start:${client}`]);
      if (blocked !== null) return blocked;
      const body = await readContract<{ email: string; purpose: Purpose }>(request, "auth-email-start", MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      const { email, purpose } = body.value;
      if (purpose !== "sign_in") {
        // Only a signed-in person can ask for a code that changes the account, so a stranger cannot make the
        // service mail "delete your account" codes to an address. Unlinking and deleting need a code from an
        // address of the account. Linking also accepts a new address.
        const session = await authenticated();
        if (session instanceof Response) return session;
        if (purpose !== "link" && !(await accounts.owns(session, { method: "email_otp", subject: normalizeEmail(email) }))) {
          return errorResponse(403, "permission_denied", { remedy: "none" });
        }
      }
      const started = await deps.emailOtp.start(email, purpose, client);
      if (started.ok) {
        return json(200, { schemaVersion: ACCOUNT_SCHEMA_VERSION, challengeId: started.challengeId, expiresAt: started.expiresAt, codeLength: 8 });
      }
      return started.reason === "rate_limited" ? tooManyRequests(started.retryAfterSeconds) : errorResponse(503, "provider_unavailable");
    }

    case "/v1/auth/sign-in": {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const blocked = await limited(deps.limiter, [`auth:proof:${client}`]);
      if (blocked !== null) return blocked;
      const body = await readContract<{ proof: Proof; device: { deviceId: string; name?: string } }>(request, "auth-sign-in", MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      const verified = await verify(deps, body.value.proof, "sign_in");
      if (!verified.ok) return verified.response;
      const signedIn = await accounts.signIn(verified.identity, body.value.device);
      if (!signedIn.ok) return errorResponse(403, "permission_denied", { remedy: "contact_support" });
      return json(200, {
        schemaVersion: ACCOUNT_SCHEMA_VERSION,
        accountId: signedIn.accountId,
        sessionToken: signedIn.sessionToken,
        expiresAt: signedIn.expiresAt,
        newAccount: signedIn.newAccount,
      });
    }

    case "/v1/auth/sign-out": {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const blocked = await limited(deps.limiter, [`account:${client}`]);
      if (blocked !== null) return blocked;
      const session = await authenticated();
      if (session instanceof Response) return session;
      await accounts.signOut(session);
      return noContent();
    }

    case "/v1/account": {
      if (request.method !== "GET") return methodNotAllowed("GET");
      const blocked = await limited(deps.limiter, [`account:${client}`]);
      if (blocked !== null) return blocked;
      const session = await authenticated();
      if (session instanceof Response) return session;
      return accountResponse(accounts, session);
    }

    case "/v1/account/identities": {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const blocked = await limited(deps.limiter, [`auth:proof:${client}`]);
      if (blocked !== null) return blocked;
      const session = await authenticated();
      if (session instanceof Response) return session;
      const body = await readContract<{ proof: Proof; existingProof: Proof }>(request, "account-link", MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      // A stolen session token is not enough: a fresh proof of an identity the account already has comes first,
      // so a code that was not spent on a refused step-up stays valid.
      const stepUp = await verifyOwner(deps, accounts, session, body.value.existingProof, "link");
      if (stepUp !== null) return stepUp;
      const verified = await verify(deps, body.value.proof, "link");
      if (!verified.ok) return verified.response;
      const linked = await accounts.link(session, verified.identity);
      if (linked === "in_use") return errorResponse(409, "sync_account_mismatch", { remedy: "contact_support" });
      if (linked === "method_taken") return errorResponse(409, "sync_account_mismatch", { remedy: "none" });
      return accountResponse(accounts, session);
    }

    case "/v1/account/identities/unlink": {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const blocked = await limited(deps.limiter, [`auth:proof:${client}`]);
      if (blocked !== null) return blocked;
      const session = await authenticated();
      if (session instanceof Response) return session;
      const body = await readContract<{ method: IdentityMethod; proof: Proof }>(request, "account-unlink", MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      const refused = await verifyOwner(deps, accounts, session, body.value.proof, "unlink");
      if (refused !== null) return refused;
      const unlinked = await accounts.unlink(session, body.value.method);
      if (unlinked === "not_linked") return notFound();
      if (unlinked === "last_identity") return errorResponse(403, "permission_denied", { remedy: "none" });
      return accountResponse(accounts, session);
    }

    case "/v1/account/delete": {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const blocked = await limited(deps.limiter, [`auth:proof:${client}`]);
      if (blocked !== null) return blocked;
      const session = await authenticated();
      if (session instanceof Response) return session;
      const body = await readContract<{ proof: Proof }>(request, "account-delete", MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      // A stolen session token is not enough: the proof must be a fresh one for an identity of this account.
      const verified = await verify(deps, body.value.proof, "delete");
      if (!verified.ok) return verified.response;
      const deleted = await accounts.deleteAccount(session, verified.identity);
      return deleted === "deleted" ? noContent() : errorResponse(403, "permission_denied", { remedy: "none" });
    }
  }

  const device = /^\/v1\/account\/devices\/([^/]+)$/.exec(pathname)?.[1];
  if (device !== undefined) {
    if (request.method !== "DELETE") return methodNotAllowed("DELETE");
    const blocked = await limited(deps.limiter, [`account:${client}`]);
    if (blocked !== null) return blocked;
    const session = await authenticated();
    if (session instanceof Response) return session;
    if (!DEVICE_ID.test(device)) return badRequest();
    return (await accounts.revokeDevice(session, device)) ? noContent() : notFound();
  }
  return new Response(null, { status: 404 });
}

/** Verifies a proof for the purpose and checks that it is for an identity of the session's account. Null when it is. */
async function verifyOwner(deps: AccountsDeps, accounts: AccountService, session: SessionContext, proof: Proof, purpose: Purpose): Promise<Response | null> {
  const verified = await verify(deps, proof, purpose);
  if (!verified.ok) return verified.response;
  return (await accounts.owns(session, verified.identity)) ? null : errorResponse(403, "permission_denied", { remedy: "none" });
}

async function accountResponse(accounts: AccountService, session: SessionContext): Promise<Response> {
  const view = await accounts.describe(session);
  if (view === null) return unauthenticated();
  return json(200, { schemaVersion: ACCOUNT_SCHEMA_VERSION, ...view });
}

