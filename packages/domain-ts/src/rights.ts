/**
 * Asset permissions (R1.3, R7.6). One function decides whether an action on an asset is allowed,
 * and every client and service calls it. The default is deny: a missing, malformed, unreviewed or
 * unknown-version rights record allows nothing, and only an explicit `"allow"` for the named
 * action does. The data is the contract in `contracts/schemas/rights.schema.json`.
 */

export const RIGHTS_ACTIONS = ["host", "offlineDownload", "transfer", "transform", "export"] as const;
export type RightsAction = (typeof RIGHTS_ACTIONS)[number];

/** The rights schema major version this code understands. Other majors are denied. */
export const SUPPORTED_RIGHTS_MAJOR_VERSION = 1;

/** Why an action is not allowed. Map these to the `asset_rights_denied` error code at the boundary. */
export type RightsDenyReason =
  | "no_rights"
  | "unsupported_schema_version"
  | "invalid_rights"
  | "unknown_action"
  | "denied";

export type RightsDecision = { allowed: true } | { allowed: false; reason: RightsDenyReason };

/** Anything that carries a `rights` record: a catalog chart edition, an asset or a provider. */
export interface RightsBearing {
  rights?: unknown;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^([0-9]+)\.[0-9]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isKnownAction(action: unknown): action is RightsAction {
  return typeof action === "string" && (RIGHTS_ACTIONS as readonly string[]).includes(action);
}

/** Explains the decision for `action` on `asset`. A record must be complete to be trusted. */
export function checkRights(asset: RightsBearing | null | undefined, action: unknown): RightsDecision {
  if (!isKnownAction(action)) return { allowed: false, reason: "unknown_action" };
  if (!isRecord(asset) || !Object.hasOwn(asset, "rights")) return { allowed: false, reason: "no_rights" };
  const rights = asset.rights;
  if (!isRecord(rights)) return { allowed: false, reason: "no_rights" };

  const version = typeof rights["schemaVersion"] === "string" ? VERSION.exec(rights["schemaVersion"]) : null;
  if (version === null) return { allowed: false, reason: "invalid_rights" };
  if (Number(version[1]) !== SUPPORTED_RIGHTS_MAJOR_VERSION) return { allowed: false, reason: "unsupported_schema_version" };

  const sourceRef = rights["sourceRef"];
  const reviewedOn = rights["reviewedOn"];
  const complete = typeof sourceRef === "string" && sourceRef.trim().length > 0 &&
    typeof reviewedOn === "string" && DATE_ONLY.test(reviewedOn) &&
    RIGHTS_ACTIONS.every((name) => {
      const value = Object.hasOwn(rights, name) ? rights[name] : undefined;
      return value === "allow" || value === "deny";
    });
  if (!complete) return { allowed: false, reason: "invalid_rights" };

  return rights[action] === "allow" ? { allowed: true } : { allowed: false, reason: "denied" };
}

/** True only when the asset has a complete, reviewed rights record that allows `action`. */
export function canDo(asset: RightsBearing | null | undefined, action: unknown): boolean {
  return checkRights(asset, action).allowed;
}
