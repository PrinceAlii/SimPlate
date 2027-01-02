import { WEATHER_DESCRIPTOR, type NetworkId, type ProviderDescriptor, type ProviderId } from "@simplate/providers";
import { clientKey } from "../client";
import { errorResponse, type ErrorCode, type Remedy } from "../errors";
import type { RateLimiter } from "../match/ports";
import { POLICIES } from "./config";
import type { GateFailure, ProviderGatePort } from "./types";
import { hasNoQuery, matchTarget, parseMetarIds } from "./validate";

export const PROVIDER_SCHEMA_VERSION = "1.0";

export interface ProviderDeps {
  limiter: RateLimiter;
  gate(provider: ProviderId): ProviderGatePort;
}

/** Public data, no credentials and no cookies, so any origin may read it (the web client is cross-origin). */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "retry-after",
} as const;

const ALLOW = "GET, OPTIONS";

function fail(status: number, code: ErrorCode, options: { remedy?: Remedy; retryAfterSeconds?: number | null } = {}): Response {
  const retry = options.retryAfterSeconds;
  return errorResponse(status, code, {
    ...(options.remedy === undefined ? {} : { remedy: options.remedy }),
    headers: { ...CORS, ...(retry == null ? {} : { "retry-after": String(Math.max(1, retry)) }) },
  });
}

function failure(outcome: GateFailure): Response {
  switch (outcome.reason) {
    case "budget":
      return fail(429, "rate_limited", { retryAfterSeconds: outcome.retryAfterSeconds });
    case "blocked":
      return fail(503, "provider_unavailable", { retryAfterSeconds: outcome.retryAfterSeconds });
    case "upstream":
      return fail(502, "provider_unavailable", { retryAfterSeconds: outcome.retryAfterSeconds });
    case "internal":
      return fail(500, "internal", { remedy: "retry" });
  }
}

function provider(descriptor: ProviderDescriptor) {
  return { id: descriptor.id, name: descriptor.name, attribution: descriptor.attribution };
}

function success(body: unknown, maxAgeSeconds: number): Response {
  return Response.json(body, {
    headers: { ...CORS, "cache-control": `private, max-age=${maxAgeSeconds}`, "x-content-type-options": "nosniff" },
  });
}

/**
 * GET /v1/providers/weather/metar?ids=YSSY,YMML
 * GET /v1/providers/network/vatsim and /v1/providers/network/ivao
 *
 * A client never supplies a URL or a host. Each route maps to one adapter in `services/providers`, which
 * calls a fixed upstream. The response holds the adapter's parsed data and the provider's attribution.
 * Every failure is a contract error body (code and remedy). Provider error text never crosses this
 * boundary, and the handler never logs, stores or forwards anything about the caller.
 */
export async function handleProviders(request: Request, deps: ProviderDeps): Promise<Response> {
  const url = new URL(request.url);
  const target = matchTarget(url.pathname);
  if (target === null) return new Response(null, { status: 404 });

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...CORS, "access-control-allow-methods": ALLOW, "access-control-max-age": "86400" },
    });
  }
  if (request.method !== "GET") {
    return new Response(null, { status: 405, headers: { ...CORS, allow: ALLOW } });
  }

  const decision = await deps.limiter.check([`providers:client:${clientKey(request)}`]);
  if (!decision.allowed) return fail(429, "rate_limited", { retryAfterSeconds: decision.retryAfterSeconds });

  if (target.kind === "metar") {
    const ids = parseMetarIds(url);
    if (ids === null) return fail(400, "internal", { remedy: "none" });
    let outcome;
    try {
      outcome = await deps.gate("weather").metar(ids);
    } catch {
      return failure({ ok: false, reason: "internal", retryAfterSeconds: null });
    }
    if (!outcome.ok) return failure(outcome);
    return success({ schemaVersion: PROVIDER_SCHEMA_VERSION, provider: provider(WEATHER_DESCRIPTOR), stations: outcome.stations }, outcome.maxAgeSeconds);
  }

  if (!hasNoQuery(url)) return fail(400, "internal", { remedy: "none" });
  const id: NetworkId = target.id;
  let outcome;
  try {
    outcome = await deps.gate(id).network(id);
  } catch {
    return failure({ ok: false, reason: "internal", retryAfterSeconds: null });
  }
  if (!outcome.ok) return failure(outcome);
  return success({ schemaVersion: PROVIDER_SCHEMA_VERSION, provider: provider(POLICIES[id].descriptor), snapshot: outcome.snapshot }, outcome.maxAgeSeconds);
}
