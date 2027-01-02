/**
 * Types for flight documents and importer results.
 * `Flight` mirrors contracts/schemas/flight.schema.json. The importers cannot load the schema
 * (it lives on disk and the package must stay browser-safe), so tests validate every output
 * against the schema with @simplate/contracts.
 */

export type FlightPhase =
  | "preflight" | "taxi" | "departure" | "enroute" | "arrival" | "approach" | "landing" | "parking";

export type RouteSource = "simbrief" | "pln" | "manual" | "pack";

export interface FlightWaypoint {
  ident: string;
  lat: number;
  lon: number;
}

export interface FlightRoute {
  source: RouteSource;
  importedAt?: string;
  airacCycle?: string;
  departure: string;
  destination: string;
  alternates?: string[];
  waypoints?: FlightWaypoint[];
}

export interface FlightChoice {
  value: string;
  rev: number;
  at: string;
}

export interface FlightChoices {
  departureRunway?: FlightChoice;
  arrivalRunway?: FlightChoice;
}

export interface Flight {
  schemaVersion: string;
  flightId: string;
  title?: string;
  route: FlightRoute;
  cycles?: { route?: string };
  phase: FlightPhase;
  choices?: FlightChoices;
}

/** Caller-supplied values. The importers read no clock and generate no ids, so they stay pure. */
export interface ImportContext {
  /** Matches `^[A-Za-z0-9_-]{6,64}$`. */
  flightId: string;
  /** RFC 3339 date-time with an offset. Recorded as `route.importedAt`. */
  importedAt: string;
  /**
   * Four-digit AIRAC cycle of the route data. PLN files and manual entries carry no cycle,
   * so the caller supplies one when it knows it. SimBrief files carry their own and ignore this.
   */
  airacCycle?: string;
}

/**
 * Stable identifiers for the UI to map to authored copy. The importers never emit display text.
 * `path` locates the problem in the input and `detail` is a short, sanitised excerpt of an
 * untrusted value. Neither is meant to be shown as-is.
 */
export const ISSUE_CODES = [
  // Input shape and limits
  "input_too_large",
  "input_not_text",
  "input_empty",
  "json_invalid",
  "xml_invalid",
  "xml_doctype_not_allowed",
  "xml_entity_not_allowed",
  "xml_limit_exceeded",
  "xml_invalid_character",
  "format_unrecognised",
  // Missing or bad fields
  "not_simbrief_ofp",
  "not_pln",
  "departure_missing",
  "destination_missing",
  "departure_invalid",
  "destination_invalid",
  "flight_id_invalid",
  "imported_at_invalid",
  "cycle_invalid",
  "too_many_waypoints",
  "too_many_alternates",
  // Dropped or ignored parts (warnings)
  "cycle_missing",
  "waypoint_skipped",
  "alternate_skipped",
  "runway_skipped",
  // SimBrief access
  "simbrief_query_invalid",
  "simbrief_not_found",
  "simbrief_rate_limited",
  "simbrief_unavailable",
  // PLN export
  "flight_invalid",
  "export_position_missing",
] as const;
export type IssueCode = (typeof ISSUE_CODES)[number];

export interface ImportIssue {
  code: IssueCode;
  path?: string;
  detail?: string;
}

export type ImportResult =
  | { ok: true; flight: Flight; warnings: ImportIssue[] }
  | { ok: false; errors: ImportIssue[]; warnings: ImportIssue[] };
