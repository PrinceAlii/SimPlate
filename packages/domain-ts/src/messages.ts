/**
 * Authored English strings for every `errors` contract code and remedy, and for every telemetry
 * display state (R20.3, design section 8). The contract carries codes only. No server text is
 * ever shown, and an unknown code maps to the authored `internal` message.
 *
 * The iOS catalog (Localizable.xcstrings) and the Windows catalog (Messages.resx) carry the same
 * English text under the same keys. test/crossStack.test.ts enforces that.
 */

export const ERROR_CODES = [
  "unsupported_schema_version", "invite_expired", "invite_used", "device_not_approved",
  "device_revoked", "bridge_unreachable", "bridge_certificate_mismatch", "simulator_disconnected",
  "simulator_paused", "telemetry_stale", "permission_denied", "firewall_blocked",
  "asset_missing", "asset_hash_mismatch", "asset_rights_denied", "pack_update_failed",
  "storage_quota_exceeded", "storage_evicted", "calibration_invalid", "calibration_edition_mismatch",
  "match_service_unavailable", "match_result_invalid", "provider_unavailable", "provider_stale",
  "sync_account_mismatch", "sync_conflict", "sync_offline", "rate_limited", "internal",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const REMEDIES = [
  "retry", "open_settings", "repair_pairing", "pair_again", "locate_pdf", "import_pdf",
  "link_manually", "free_storage", "redownload", "sign_in", "contact_support", "none",
] as const;
export type Remedy = (typeof REMEDIES)[number];

/**
 * Telemetry states as displayed. `live`, `paused` and `disconnected` come from SimBridge on the wire,
 * and `disconnected` means the simulator is disconnected. `stale` and `bridge_unreachable` are derived
 * by clients (from receipt time and from the connection to SimBridge) and are never sent.
 */
export const TELEMETRY_DISPLAY_STATES = ["live", "paused", "stale", "disconnected", "bridge_unreachable"] as const;
export type TelemetryDisplayState = (typeof TELEMETRY_DISPLAY_STATES)[number];

export type TelemetryDisplay =
  | { state: "live" | "paused" | "disconnected" | "bridge_unreachable" }
  | { state: "stale"; ageSeconds: number };

export const errorMessages: Readonly<Record<ErrorCode, string>> = {
  unsupported_schema_version: "This data is from an incompatible version of SimPlate.",
  invite_expired: "This pairing invite has expired.",
  invite_used: "This pairing invite was already used.",
  device_not_approved: "SimBridge has not approved this device.",
  device_revoked: "SimBridge no longer allows this device.",
  bridge_unreachable: "SimPlate cannot reach SimBridge.",
  bridge_certificate_mismatch: "This SimBridge does not match the one paired with this device.",
  simulator_disconnected: "SimBridge is not connected to the simulator.",
  simulator_paused: "The simulator is paused.",
  telemetry_stale: "Aircraft position has stopped updating.",
  permission_denied: "SimPlate does not have permission to do this.",
  firewall_blocked: "A firewall is blocking the connection to SimBridge.",
  asset_missing: "A chart file is missing.",
  asset_hash_mismatch: "A chart file does not match what SimPlate expected.",
  asset_rights_denied: "The source of this chart does not permit SimPlate to provide it.",
  pack_update_failed: "The chart pack could not be updated.",
  storage_quota_exceeded: "There is not enough free storage.",
  storage_evicted: "Saved chart data was removed from this device.",
  calibration_invalid: "The calibration for this chart is not valid.",
  calibration_edition_mismatch: "This calibration was made for a different edition of the chart.",
  match_service_unavailable: "Chart matching is not available right now.",
  match_result_invalid: "Chart matching did not return a usable result.",
  provider_unavailable: "This data source is not available right now.",
  provider_stale: "Data from this source is out of date.",
  sync_account_mismatch: "The synced data belongs to a different account.",
  sync_conflict: "Another device changed the same item.",
  sync_offline: "Sync is unavailable while offline.",
  rate_limited: "Too many requests in a short time.",
  internal: "SimPlate ran into an unexpected problem.",
};

/** The remedy `none` has no label: it means there is no action to offer, so nothing is shown. */
export type LabelledRemedy = Exclude<Remedy, "none">;

export const remedyLabels: Readonly<Record<LabelledRemedy, string>> = {
  retry: "Try again",
  open_settings: "Open settings",
  repair_pairing: "Repair pairing",
  pair_again: "Pair again",
  locate_pdf: "Locate PDF",
  import_pdf: "Import PDF",
  link_manually: "Link manually",
  free_storage: "Free up storage",
  redownload: "Download again",
  sign_in: "Sign in",
  contact_support: "Contact support",
};

export const fixedTelemetryText: Readonly<Record<Exclude<TelemetryDisplayState, "stale">, string>> = {
  live: "Live",
  paused: "Simulator paused",
  disconnected: "Simulator disconnected",
  bridge_unreachable: "SimBridge is unreachable",
};

/** Stale copy is built from the measured age. `{0}` is the whole number of seconds. */
export const staleTelemetryText = {
  one: "Aircraft position is {0} second old",
  other: "Aircraft position is {0} seconds old",
} as const;

export const supportReferenceText = "Support reference {0}";

/** Flat key to text view, using the same keys as the iOS and Windows catalogs. */
export function catalogEntries(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const code of ERROR_CODES) out[`error.code.${code}`] = errorMessages[code];
  for (const remedy of REMEDIES) {
    if (remedy !== "none") out[`error.remedy.${remedy}`] = remedyLabels[remedy];
  }
  out["error.supportRef"] = supportReferenceText;
  out["telemetry.state.live"] = fixedTelemetryText.live;
  out["telemetry.state.paused"] = fixedTelemetryText.paused;
  out["telemetry.state.disconnected"] = fixedTelemetryText.disconnected;
  out["telemetry.state.bridge_unreachable"] = fixedTelemetryText.bridge_unreachable;
  out["telemetry.state.stale.one"] = staleTelemetryText.one;
  out["telemetry.state.stale.other"] = staleTelemetryText.other;
  return out;
}

function has<T extends string>(table: Readonly<Record<T, string>>, key: string): key is T {
  return Object.prototype.hasOwnProperty.call(table, key);
}

/** Text for a code from the wire. A code this client does not know gets the authored `internal` message. */
export function messageForCode(code: string): string {
  return has(errorMessages, code) ? errorMessages[code] : errorMessages.internal;
}

/** Label for a remedy from the wire. `none` and a remedy this client does not know have no label: null. */
export function labelForRemedy(remedy: string): string | null {
  return has(remedyLabels, remedy) ? remedyLabels[remedy] : null;
}

export function supportReferenceLabel(ref: string): string {
  return supportReferenceText.replace("{0}", ref);
}

/** Text for a telemetry display state. Stale text requires the measured age in whole seconds. */
export function telemetryText(display: TelemetryDisplay): string {
  if (display.state !== "stale") return fixedTelemetryText[display.state];
  const { ageSeconds } = display;
  if (!Number.isFinite(ageSeconds)) throw new RangeError("ageSeconds must be a finite number");
  const whole = Math.max(0, Math.floor(ageSeconds));
  const form = whole === 1 ? staleTelemetryText.one : staleTelemetryText.other;
  return form.replace("{0}", String(whole));
}
