import { errorResponse } from "./errors";
import { parseJson, readBodyLimited } from "./http";
import type { RateLimiter } from "./match/ports";
import { validateContract, type ContractName } from "./contracts/validate";

/** Helpers shared by the account and sync routes. */

export type JsonRequest<T> = { ok: true; value: T } | { ok: false; response: Response };

export function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

export function methodNotAllowed(allow: string): Response {
  return new Response(null, { status: 405, headers: { allow } });
}

export function tooManyRequests(retryAfterSeconds: number): Response {
  return errorResponse(429, "rate_limited", { headers: { "retry-after": String(Math.max(1, retryAfterSeconds)) } });
}

export async function limited(limiter: RateLimiter, keys: readonly string[]): Promise<Response | null> {
  const decision = await limiter.check(keys);
  return decision.allowed ? null : tooManyRequests(decision.retryAfterSeconds);
}

/** A rejected request. The body never says which field was wrong. */
export function badRequest(): Response {
  return errorResponse(400, "internal", { remedy: "none" });
}

export function notFound(): Response {
  return errorResponse(404, "internal", { remedy: "none" });
}

export function serverError(): Response {
  return errorResponse(500, "internal", { remedy: "retry" });
}

/**
 * Reads a JSON body under a byte limit and checks it against its contract. An unknown major version is answered
 * with `unsupported_schema_version`. Every other fault is a plain 400, 413 or 415 with no detail.
 */
export async function readContract<T>(request: Request, name: ContractName, maxBytes: number): Promise<JsonRequest<T>> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return { ok: false, response: errorResponse(415, "internal", { remedy: "none" }) };
  const body = await readBodyLimited(request, maxBytes);
  if (!body.ok) return { ok: false, response: errorResponse(body.reason === "too_large" ? 413 : 400, "internal", { remedy: "none" }) };
  const value = parseJson(body.bytes);
  if (value === undefined) return { ok: false, response: badRequest() };
  const verdict = validateContract(name, value);
  if (!verdict.ok) {
    return { ok: false, response: verdict.code === "unsupported_schema_version" ? errorResponse(400, "unsupported_schema_version") : badRequest() };
  }
  return { ok: true, value: value as T };
}

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/;

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  return header === null ? null : (BEARER.exec(header)?.[1] ?? null);
}

export function unauthenticated(): Response {
  return errorResponse(401, "permission_denied", { remedy: "sign_in" });
}
