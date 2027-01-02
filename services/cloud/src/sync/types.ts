/**
 * Shapes of the sync contracts (`contracts/schemas/sync-*.schema.json`). The schemas are the source of truth.
 * Requests are checked against them before these types are used.
 */
export const SYNC_SCHEMA_VERSION = "1.0";

export const CHOICE_FIELDS = ["departureRunway", "departureProcedure", "arrivalRunway", "arrivalProcedure", "approach"] as const;
export type ChoiceField = (typeof CHOICE_FIELDS)[number];

export const DOCUMENT_FIELDS = ["title", "route", "pins", "notes"] as const;
export type DocumentField = (typeof DOCUMENT_FIELDS)[number];

export interface AnnotationDocument {
  schemaVersion: string;
  opId: string;
  clientOpId: string;
  deviceId: string;
  flightId: string;
  setId: string;
  assetSha256: string;
  edition: string;
  page: number;
  frame?: string;
  crop?: number[];
  rotation: number;
  at: string;
  op: "add" | "remove" | "update";
  targetId?: string;
  element?: Record<string, unknown>;
}

export interface AnnotationChange {
  kind: "annotation";
  annotation: AnnotationDocument;
}

export interface FlightFieldChange {
  kind: "flight_field";
  clientOpId: string;
  flightId: string;
  at: string;
  field: DocumentField;
  baseRev: number;
  value: unknown;
  /** Server revisions of stored conflicts of this field that this write settles. Only an applied write does. */
  resolves?: number[];
}

export interface FlightChoiceChange {
  kind: "flight_choice";
  clientOpId: string;
  flightId: string;
  at: string;
  field: ChoiceField;
  value: string;
}

export interface FlightChoiceRestoreChange {
  kind: "flight_choice_restore";
  clientOpId: string;
  flightId: string;
  at: string;
  field: ChoiceField;
  restoreRev: number;
}

export interface FlightDeleteChange {
  kind: "flight_delete";
  clientOpId: string;
  flightId: string;
  at: string;
}

export type Change = AnnotationChange | FlightFieldChange | FlightChoiceChange | FlightChoiceRestoreChange | FlightDeleteChange;

export type StoredOutcome = "applied" | "ignored" | "conflict";

export type RejectReason =
  | "unknown_flight"
  | "unknown_element"
  | "element_exists"
  | "unknown_revision"
  | "limit_reached"
  | "device_mismatch";

export type StoredReason = "flight_deleted" | "flight_exists" | "element_deleted" | "base_rev_mismatch" | "no_change";

export type ChangeResult =
  | { clientOpId: string; outcome: StoredOutcome; serverRev: number; reason?: StoredReason }
  | { clientOpId: string; outcome: "duplicate"; serverRev: number; originalOutcome: StoredOutcome }
  | { clientOpId: string; outcome: "rejected"; reason: RejectReason };

export function clientOpIdOf(change: Change): string {
  return change.kind === "annotation" ? change.annotation.clientOpId : change.clientOpId;
}

export function flightIdOf(change: Change): string {
  return change.kind === "annotation" ? change.annotation.flightId : change.flightId;
}
