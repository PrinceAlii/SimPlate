import type { ErrorCode } from "../errors";

/**
 * Relay diagnostics (R13.3, design section 5). An event carries the hashed
 * pair reference, an event name, a role, an error code, byte counts, frame
 * counts and timings. It has no field that can hold a payload, a token, a
 * device id or free text, and the sink copies only those fields.
 */
export const RELAY_EVENTS = [
  "pair_created",
  "pair_expired",
  "pair_removed",
  "device_enrolled",
  "device_revoked",
  "device_expired",
  "connect_rejected",
  "session_opened",
  "session_closed",
  "rate_limited",
  "protocol_error",
  "internal_error",
] as const;
export type RelayEventName = (typeof RELAY_EVENTS)[number];

export type RelayRole = "bridge" | "device";

export interface RelayLogEvent {
  event: RelayEventName;
  /** First 16 hex characters of the SHA-256 of the pair id. */
  pair: string;
  role?: RelayRole;
  code?: ErrorCode;
  frames?: number;
  bytesIn?: number;
  bytesOut?: number;
  dropped?: number;
  ms?: number;
}

export interface RelayLog {
  emit(event: RelayLogEvent): void;
}

const NUMERIC_FIELDS = ["frames", "bytesIn", "bytesOut", "dropped", "ms"] as const;
const REF = /^[a-f0-9]{16}$|^unknown$/;

/** Builds the log line from an allow list, so a widened event cannot leak a field. */
export function sanitizeRelayEvent(event: RelayLogEvent): Record<string, string | number> | undefined {
  if (!(RELAY_EVENTS as readonly string[]).includes(event.event) || !REF.test(event.pair)) return undefined;
  const line: Record<string, string | number> = { service: "relay", event: event.event, pair: event.pair };
  if (event.role === "bridge" || event.role === "device") line.role = event.role;
  if (typeof event.code === "string" && /^[a-z_]{1,40}$/.test(event.code)) line.code = event.code;
  for (const field of NUMERIC_FIELDS) {
    const value = event[field];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) line[field] = Math.round(value);
  }
  return line;
}

export const consoleRelayLog: RelayLog = {
  emit(event) {
    const line = sanitizeRelayEvent(event);
    if (line !== undefined) console.log(JSON.stringify(line));
  },
};
