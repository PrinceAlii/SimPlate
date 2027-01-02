/**
 * Error responses for every Worker route. The body follows
 * contracts/schemas/errors.schema.json: a code and a remedy key, never text.
 * Clients map both to authored strings (R20.3). No provider payload, model
 * output, stack trace or internal detail crosses this boundary.
 *
 * Only the codes this service emits are listed. A test checks that each one
 * and each remedy exists in the contract enums.
 */
export const ERROR_SCHEMA_VERSION = "1.0";

export const ERROR_CODES = [
  "unsupported_schema_version",
  "device_not_approved",
  "device_revoked",
  "permission_denied",
  "match_service_unavailable",
  "match_result_invalid",
  "provider_unavailable",
  "sync_account_mismatch",
  "rate_limited",
  "internal",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const REMEDIES = ["retry", "repair_pairing", "pair_again", "link_manually", "sign_in", "contact_support", "none"] as const;
export type Remedy = (typeof REMEDIES)[number];

export interface ErrorBody {
  schemaVersion: typeof ERROR_SCHEMA_VERSION;
  code: ErrorCode;
  remedy: Remedy;
}

/** Remedy used when a route does not pick a more specific one. */
export const DEFAULT_REMEDY: Readonly<Record<ErrorCode, Remedy>> = {
  unsupported_schema_version: "contact_support",
  device_not_approved: "pair_again",
  device_revoked: "pair_again",
  permission_denied: "repair_pairing",
  match_service_unavailable: "link_manually",
  match_result_invalid: "link_manually",
  provider_unavailable: "retry",
  sync_account_mismatch: "sign_in",
  rate_limited: "retry",
  internal: "contact_support",
};

export function errorBody(code: ErrorCode, remedy: Remedy = DEFAULT_REMEDY[code]): ErrorBody {
  return { schemaVersion: ERROR_SCHEMA_VERSION, code, remedy };
}

export interface ErrorOptions {
  remedy?: Remedy;
  headers?: Record<string, string>;
}

export function errorResponse(status: number, code: ErrorCode, options: ErrorOptions = {}): Response {
  return Response.json(errorBody(code, options.remedy), {
    status,
    headers: { "cache-control": "no-store", ...options.headers },
  });
}
