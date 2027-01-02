/** Manual airport entry: departure, destination and optional alternates, waypoints and title. */
import { buildFlight, failure, success } from "./flight";
import { checkContext, cleanLabel, excerpt, latLon, normaliseIcao, normaliseRunway } from "./fields";
import { IMPORT_LIMITS } from "./limits";
import { list, prop } from "./tree";
import type { FlightWaypoint, ImportContext, ImportIssue, ImportResult } from "./types";

export interface ManualRouteInput {
  departure: string;
  destination: string;
  alternates?: readonly string[];
  waypoints?: readonly { ident: string; lat: number; lon: number }[];
  title?: string;
  departureRunway?: string;
  arrivalRunway?: string;
}

/** Builds a flight from typed entries. Values are checked as if they came from a file, because UI state can hold anything. */
export function importManual(input: ManualRouteInput, ctx: ImportContext): ImportResult {
  const bad = checkContext(ctx);
  if (bad.length > 0) return failure(bad);

  const errors: ImportIssue[] = [];
  const warnings: ImportIssue[] = [];
  const icaoField = (key: "departure" | "destination"): string | undefined => {
    const raw = prop(input, key);
    if (raw === undefined || raw === "") {
      errors.push({ code: `${key}_missing`, path: key });
      return undefined;
    }
    const icao = normaliseIcao(raw);
    if (icao === undefined) {
      const detail = excerpt(raw);
      errors.push({ code: `${key}_invalid`, path: key, ...(detail ? { detail } : {}) });
    }
    return icao;
  };
  const departure = icaoField("departure");
  const destination = icaoField("destination");

  const alternateInput = list(prop(input, "alternates"));
  const waypointInput = list(prop(input, "waypoints"));
  if (alternateInput.length > IMPORT_LIMITS.maxAlternates) errors.push({ code: "too_many_alternates", path: "alternates" });
  if (waypointInput.length > IMPORT_LIMITS.maxWaypoints) errors.push({ code: "too_many_waypoints", path: "waypoints" });
  if (errors.length > 0 || departure === undefined || destination === undefined) return failure(errors, warnings);

  const alternates: string[] = [];
  alternateInput.forEach((raw, i) => {
    const icao = normaliseIcao(raw);
    if (icao === undefined) {
      const detail = excerpt(raw);
      warnings.push({ code: "alternate_skipped", path: `alternates[${i}]`, ...(detail ? { detail } : {}) });
    } else if (!alternates.includes(icao)) alternates.push(icao);
  });

  const waypoints: FlightWaypoint[] = [];
  waypointInput.forEach((w, i) => {
    const ident = cleanLabel(prop(w, "ident"));
    const pos = latLon(prop(w, "lat"), prop(w, "lon"));
    if (ident === undefined || pos === undefined) warnings.push({ code: "waypoint_skipped", path: `waypoints[${i}]` });
    else waypoints.push({ ident, lat: pos.lat, lon: pos.lon });
  });

  const runway = (key: "departureRunway" | "arrivalRunway"): string | undefined => {
    const raw = prop(input, key);
    if (raw === undefined || raw === "") return undefined;
    const rwy = normaliseRunway(raw);
    if (rwy === undefined) {
      const detail = excerpt(raw);
      warnings.push({ code: "runway_skipped", path: key, ...(detail ? { detail } : {}) });
    }
    return rwy;
  };

  return success(
    buildFlight({
      source: "manual",
      departure,
      destination,
      alternates,
      waypoints,
      airacCycle: ctx.airacCycle === undefined ? undefined : ctx.airacCycle.trim(),
      title: cleanLabel(prop(input, "title")),
      departureRunway: runway("departureRunway"),
      arrivalRunway: runway("arrivalRunway"),
    }, ctx),
    warnings,
  );
}
