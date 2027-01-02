/**
 * Boundary for getting an OFP from SimBrief. This package defines the interface and the import
 * flow only. It makes no network calls. A client or connector supplies the implementation, so
 * credentials, URL building, rate limits and CORS stay outside the pure package.
 */
import { failure } from "./flight";
import { checkContext, checkText } from "./fields";
import { IMPORT_LIMITS } from "./limits";
import { importSimbriefJson, importSimbriefXml } from "./simbrief";
import type { ImportContext, ImportIssue, ImportResult } from "./types";

/** Identifies a SimBrief account. The adapter URL-encodes the value when it builds a request. */
export type SimbriefQuery =
  | { kind: "username"; username: string }
  | { kind: "pilotId"; pilotId: string };

export type SimbriefFailureReason = "not_found" | "rate_limited" | "unavailable";

export type SimbriefFetchResult =
  | { ok: true; format: "json" | "xml"; body: string }
  | { ok: false; reason: SimbriefFailureReason };

export interface SimbriefAdapter {
  /** Returns the pilot's latest OFP as text. Implementations report expected failures in the result. */
  fetchLatestOfp(query: SimbriefQuery, signal?: AbortSignal): Promise<SimbriefFetchResult>;
}

const PILOT_ID = /^[0-9]{1,12}$/;

export function checkSimbriefQuery(query: SimbriefQuery): ImportIssue | undefined {
  const bad: ImportIssue = { code: "simbrief_query_invalid" };
  const q = query as { kind?: unknown; username?: unknown; pilotId?: unknown };
  if (q.kind === "pilotId") return typeof q.pilotId === "string" && PILOT_ID.test(q.pilotId) ? undefined : bad;
  if (q.kind === "username") {
    const u = q.username;
    if (typeof u !== "string") return bad;
    // eslint-disable-next-line no-control-regex
    if (u.trim() === "" || u.length > IMPORT_LIMITS.maxSimbriefQueryChars || /[\u0000-\u001F\u007F]/.test(u)) return bad;
    return undefined;
  }
  return bad;
}

const REASON_CODE = {
  not_found: "simbrief_not_found",
  rate_limited: "simbrief_rate_limited",
  unavailable: "simbrief_unavailable",
} as const;

/** Fetches through the adapter, then imports the body. An adapter that throws is reported as unavailable. */
export async function importSimbrief(
  adapter: SimbriefAdapter,
  query: SimbriefQuery,
  ctx: ImportContext,
  signal?: AbortSignal,
): Promise<ImportResult> {
  const bad = checkContext(ctx);
  if (bad.length > 0) return failure(bad);
  const badQuery = checkSimbriefQuery(query);
  if (badQuery) return failure([badQuery]);

  let fetched: SimbriefFetchResult;
  try {
    fetched = await adapter.fetchLatestOfp(query, signal);
  } catch {
    return failure([{ code: "simbrief_unavailable" }]);
  }
  if (!fetched.ok) {
    const code = Object.hasOwn(REASON_CODE, fetched.reason) ? REASON_CODE[fetched.reason] : "simbrief_unavailable";
    return failure([{ code }]);
  }
  const tooBig = checkText(fetched.body);
  if (tooBig) return failure([tooBig]);
  if (fetched.format === "json") return importSimbriefJson(fetched.body, ctx);
  if (fetched.format === "xml") return importSimbriefXml(fetched.body, ctx);
  return failure([{ code: "format_unrecognised" }]);
}
