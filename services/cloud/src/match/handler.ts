import { clientKey } from "../client";
import { errorResponse, type Remedy } from "../errors";
import { parseJson, readBodyLimited } from "../http";
import type { CallerAuthorizer, MatchBudgetPort, MatchRanker, RateLimiter } from "./ports";
import { LIMITS, MATCH_SCHEMA_VERSION, parseRankRequest, validateRankOutput } from "./validate";

export interface MatchDeps {
  ranker: MatchRanker;
  /** Per-client limit, counted before the caller is known. */
  limiter: RateLimiter;
  /** Says who may spend model calls. */
  authorizer: CallerAuthorizer;
  /** The shared hard cap on model calls. */
  budget: MatchBudgetPort;
  /** Upper bound for one model call. */
  timeoutMs?: number;
}

export const DEFAULT_RANK_TIMEOUT_MS = 8_000;

class Timeout extends Error {}

function withTimeout<T>(start: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Timeout());
    }, ms);
  });
  return Promise.race([start(controller.signal), timeout]).finally(() => clearTimeout(timer));
}

function rateLimited(retryAfterSeconds: number, remedy?: Remedy): Response {
  return errorResponse(429, "rate_limited", { ...(remedy === undefined ? {} : { remedy }), headers: { "retry-after": String(Math.max(1, retryAfterSeconds)) } });
}

/**
 * POST /v1/match/rank. Returns `{schemaVersion, ranked: [{candidateId, rank}]}`
 * and nothing else. Every failure is a contract error body (code and remedy).
 * The handler never logs, stores or echoes the file name, the metadata or the
 * model output.
 *
 * Order matters. The per-client limit comes first and counts every request,
 * so guessing credentials is limited. The caller is authorized before the body
 * is read. A call is taken from the shared budget only after the request has
 * been validated, immediately before the model is called, so a rejected
 * request spends nothing.
 */
export async function handleMatchRank(request: Request, deps: MatchDeps): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }

  const client = await deps.limiter.check([`match:client:${clientKey(request)}`]);
  if (!client.allowed) return rateLimited(client.retryAfterSeconds);

  let caller: Awaited<ReturnType<CallerAuthorizer["authorize"]>>;
  try {
    caller = await deps.authorizer.authorize(request);
  } catch {
    return errorResponse(503, "match_service_unavailable");
  }
  if (!caller.ok) return errorResponse(401, "permission_denied", { remedy: "link_manually" });

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return errorResponse(415, "internal", { remedy: "link_manually" });

  const body = await readBodyLimited(request, LIMITS.maxBodyBytes);
  if (!body.ok) {
    return errorResponse(body.reason === "too_large" ? 413 : 400, "internal", { remedy: "link_manually" });
  }
  const parsed = parseRankRequest(parseJson(body.bytes));
  if (!parsed.ok) {
    return errorResponse(400, parsed.code, { remedy: "link_manually" });
  }

  let spend: Awaited<ReturnType<MatchBudgetPort["reserve"]>>;
  try {
    spend = await deps.budget.reserve(caller.caller);
  } catch {
    return errorResponse(503, "match_service_unavailable");
  }
  // The cap resets at midnight UTC, so the pilot links manually now instead of waiting.
  if (!spend.allowed) return rateLimited(spend.retryAfterSeconds, "link_manually");

  let raw: unknown;
  try {
    raw = await withTimeout((signal) => deps.ranker.rank(parsed.input, { signal }), deps.timeoutMs ?? DEFAULT_RANK_TIMEOUT_MS);
  } catch {
    return errorResponse(503, "match_service_unavailable");
  }

  const output = validateRankOutput(raw, parsed.input);
  if (!output.ok) return errorResponse(502, "match_result_invalid");

  return Response.json({ schemaVersion: MATCH_SCHEMA_VERSION, ranked: output.ranked }, { headers: { "cache-control": "no-store" } });
}
