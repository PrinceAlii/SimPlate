import type { AccountService, SessionContext } from "../accounts/service";
import { badRequest, bearerToken, json, limited, methodNotAllowed, notFound, readContract, serverError, unauthenticated } from "../api";
import { clientKey } from "../client";
import { errorResponse } from "../errors";
import type { RateLimiter } from "../match/ports";
import type { Clock } from "../runtime";
import { isoTime } from "../runtime";
import type { SqlDatabase } from "../sql";
import { AccountGoneError, applyChange, SYNC_LIMITS, SyncBusyError } from "./apply";
import { exportAccount, getFlight, listFlights, listPlates, PULL_LIMIT, pullChanges, type PlateCursor } from "./read";
import { SYNC_SCHEMA_VERSION, type Change, type ChangeResult } from "./types";

export interface SyncDeps {
  sql: SqlDatabase;
  clock: Clock;
  accounts: AccountService;
  /** Counts by key prefix: `sync:client:` (before sign-in), `sync:account:`, `sync:push:` and `sync:export:`. */
  limiter: RateLimiter;
}

const ID = /^[A-Za-z0-9_-]{6,64}$/;

interface PushBody {
  replicaAccountId?: string;
  adoption?: "approved";
  changes: Change[];
}

/**
 * Sync routes. Every request names the account by its session and by nothing in the request, so one account
 * cannot read or change another's data by any id. A flight id that belongs to another account answers exactly
 * as an id that does not exist.
 *
 * No route takes a file. Chart PDFs stay on the device: bodies are JSON only, they are small, and no schema
 * has a member that carries bytes.
 */
export async function handleSync(request: Request, deps: SyncDeps): Promise<Response> {
  try {
    return await route(request, deps);
  } catch (error) {
    if (error instanceof SyncBusyError) return errorResponse(503, "internal", { remedy: "retry" });
    if (error instanceof AccountGoneError) return unauthenticated();
    return serverError();
  }
}

async function route(request: Request, deps: SyncDeps): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const flightMatch = /^\/v1\/sync\/flights\/([^/]+)$/.exec(pathname);
  const known = ["/v1/sync/push", "/v1/sync/changes", "/v1/sync/flights", "/v1/sync/plates", "/v1/sync/export"];
  if (!known.includes(pathname) && flightMatch === null) return new Response(null, { status: 404 });

  const wanted = pathname === "/v1/sync/push" ? "POST" : "GET";
  if (request.method !== wanted) return methodNotAllowed(wanted);

  const blocked = await limited(deps.limiter, [`sync:client:${clientKey(request)}`]);
  if (blocked !== null) return blocked;
  const token = bearerToken(request);
  if (token === null) return unauthenticated();
  const session = await deps.accounts.authenticate(token);
  if (session === null) return unauthenticated();
  const overAccount = await limited(deps.limiter, [`sync:account:${session.accountId}`]);
  if (overAccount !== null) return overAccount;

  const { sql } = deps;
  switch (pathname) {
    case "/v1/sync/push": return push(request, deps, session);
    case "/v1/sync/changes": return changes(url, deps, session);
    case "/v1/sync/flights": {
      const after = pageCursor(url, (text) => (/^[0-9]{1,15}$/.test(text) ? Number(text) : null));
      return after === undefined ? badRequest() : json(200, await listFlights(sql, session.accountId, after ?? 0));
    }
    case "/v1/sync/plates": {
      const after = pageCursor(url, parsePlateCursor);
      return after === undefined ? badRequest() : json(200, await listPlates(sql, session.accountId, after));
    }
    case "/v1/sync/export": {
      const tooOften = await limited(deps.limiter, [`sync:export:${session.accountId}`]);
      if (tooOften !== null) return tooOften;
      return json(200, await exportAccount(sql, session.accountId, isoTime(deps.clock.now())));
    }
  }
  const flightId = flightMatch?.[1];
  if (flightId === undefined || !ID.test(flightId)) return notFound();
  const flight = await getFlight(sql, session.accountId, flightId);
  return flight === null ? notFound() : json(200, flight);
}

/** The `after` parameter of a list. Null when absent, undefined when it is repeated, unknown or malformed. */
function pageCursor<T>(url: URL, parse: (text: string) => T | null): T | null | undefined {
  const params = url.searchParams;
  for (const key of params.keys()) if (key !== "after") return undefined;
  const values = params.getAll("after");
  if (values.length === 0) return null;
  const text = values[0];
  if (values.length > 1 || text === undefined) return undefined;
  return parse(text) ?? undefined;
}

/** `flightId|assetSha256|edition`, as `nextAfter` of the plate list gives it. */
function parsePlateCursor(text: string): PlateCursor | null {
  const parts = /^([A-Za-z0-9_-]{6,64})\|([a-f0-9]{64})\|(.{0,64})$/su.exec(text);
  return parts === null ? null : { flightId: parts[1] ?? "", assetSha256: parts[2] ?? "", edition: parts[3] ?? "" };
}

/**
 * A replica that belongs to another account, or to none, is uploaded only when the request carries the
 * explicit approval. Otherwise nothing is stored.
 */
function wrongAccount(body: PushBody, session: SessionContext): boolean {
  return body.replicaAccountId !== session.accountId && body.adoption !== "approved";
}

async function push(request: Request, deps: SyncDeps, session: SessionContext): Promise<Response> {
  const overPush = await limited(deps.limiter, [`sync:push:${session.accountId}`]);
  if (overPush !== null) return overPush;
  const body = await readContract<PushBody>(request, "sync-push", SYNC_LIMITS.bodyBytes);
  if (!body.ok) return body.response;
  if (wrongAccount(body.value, session)) return errorResponse(409, "sync_account_mismatch", { remedy: "sign_in" });

  await deps.accounts.touchDevice(session);
  const ctx = { sql: deps.sql, accountId: session.accountId, deviceId: session.deviceId };
  const results: ChangeResult[] = [];
  for (const change of body.value.changes) results.push(await applyChange(ctx, change));

  const head = await deps.sql.all<{ sync_rev: number }>("SELECT sync_rev FROM accounts WHERE id = ?", [session.accountId]);
  if (head[0] === undefined) return unauthenticated();
  return json(200, { schemaVersion: SYNC_SCHEMA_VERSION, accountId: session.accountId, serverRev: head[0].sync_rev, results });
}

async function changes(url: URL, deps: SyncDeps, session: SessionContext): Promise<Response> {
  const params = url.searchParams;
  for (const key of params.keys()) if (!["since", "limit", "replica"].includes(key)) return badRequest();
  if (params.getAll("since").length > 1 || params.getAll("limit").length > 1 || params.getAll("replica").length > 1) return badRequest();
  const since = params.get("since") ?? "0";
  const limit = params.get("limit") ?? String(PULL_LIMIT.default);
  if (!/^[0-9]{1,15}$/.test(since) || !/^[0-9]{1,4}$/.test(limit)) return badRequest();
  const count = Number(limit);
  if (count < 1 || count > PULL_LIMIT.max) return badRequest();
  const replica = params.get("replica");
  if (replica !== null && replica !== session.accountId) return errorResponse(409, "sync_account_mismatch", { remedy: "sign_in" });
  return json(200, await pullChanges(deps.sql, session.accountId, Number(since), count));
}
