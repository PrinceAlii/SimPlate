import { runwayChoice } from "./fields";
import type {
  Flight, FlightChoices, FlightWaypoint, ImportContext, ImportIssue, ImportResult, RouteSource,
} from "./types";

export const FLIGHT_SCHEMA_VERSION = "1.0";

export interface RouteParts {
  source: RouteSource;
  departure: string;
  destination: string;
  alternates: string[];
  waypoints: FlightWaypoint[];
  airacCycle?: string | undefined;
  title?: string | undefined;
  departureRunway?: string | undefined;
  arrivalRunway?: string | undefined;
}

/** Assembles a flight from values that are already checked. Route provenance and cycle are kept on the route. */
export function buildFlight(p: RouteParts, ctx: ImportContext): Flight {
  const flight: Flight = {
    schemaVersion: FLIGHT_SCHEMA_VERSION,
    flightId: ctx.flightId,
    title: p.title ?? `${p.departure} to ${p.destination}`,
    route: {
      source: p.source,
      importedAt: ctx.importedAt,
      departure: p.departure,
      destination: p.destination,
    },
    phase: "preflight",
  };
  if (p.airacCycle !== undefined) {
    flight.route.airacCycle = p.airacCycle;
    flight.cycles = { route: p.airacCycle };
  }
  if (p.alternates.length > 0) flight.route.alternates = p.alternates;
  if (p.waypoints.length > 0) flight.route.waypoints = p.waypoints;
  const choices: FlightChoices = {};
  if (p.departureRunway) choices.departureRunway = runwayChoice(p.departureRunway, ctx);
  if (p.arrivalRunway) choices.arrivalRunway = runwayChoice(p.arrivalRunway, ctx);
  if (Object.keys(choices).length > 0) flight.choices = choices;
  return flight;
}

export function failure(errors: ImportIssue[], warnings: ImportIssue[] = []): ImportResult {
  return { ok: false, errors, warnings };
}

export function success(flight: Flight, warnings: ImportIssue[]): ImportResult {
  return { ok: true, flight, warnings };
}
