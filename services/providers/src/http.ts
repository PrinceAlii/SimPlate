import {
  DEFAULT_TIMEOUT_MS,
  type FetchLike,
  type ProviderErrorCode,
  type ProviderResult,
} from "./provider";

export interface GetJsonOptions {
  readonly fetch: FetchLike;
  readonly now: () => number;
  readonly timeoutMs?: number;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
}

export type JsonBody = { readonly status: number; readonly json: unknown };

const MAX_RETRY_AFTER_SECONDS = 3600;

function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined || !/^\d{1,5}$/.test(value.trim())) return undefined;
  return Math.min(Number(value.trim()), MAX_RETRY_AFTER_SECONDS);
}

/**
 * GET a URL and parse JSON. Maps every failure to a code. The response body of a failed request is
 * never read or returned. HTTP 204 yields `json: null`.
 */
export async function getJson(url: string, options: GetJsonOptions): Promise<ProviderResult<JsonBody>> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const forwardAbort = (): void => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", forwardAbort, { once: true });

  const fail = (code: ProviderErrorCode, extra: { status?: number; retryAfterSeconds?: number } = {}) =>
    ({ ok: false, error: { code, ...extra }, receivedAt: options.now() }) as const;

  try {
    const init = options.headers
      ? { signal: controller.signal, headers: options.headers }
      : { signal: controller.signal };
    let response;
    try {
      response = await options.fetch(url, init);
    } catch {
      return fail(timedOut ? "timeout" : options.signal?.aborted ? "aborted" : "offline");
    }
    if (response.status === 204) {
      return { ok: true, data: { status: 204, json: null }, receivedAt: options.now() };
    }
    if (response.status === 429) {
      const retryAfterSeconds = parseRetryAfter(response.headers?.get("retry-after"));
      return fail("rate_limited", {
        status: 429,
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      });
    }
    if (!response.ok) return fail("http_error", { status: response.status });
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      return fail(timedOut ? "timeout" : options.signal?.aborted ? "aborted" : "invalid_response", {
        status: response.status,
      });
    }
    return { ok: true, data: { status: response.status, json }, receivedAt: options.now() };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", forwardAbort);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Parses an ISO 8601 instant with an explicit zone. Returns milliseconds or null. */
export function parseInstant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
