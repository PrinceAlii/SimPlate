/**
 * SimBrief OFP import, from JSON or XML text that a caller already holds.
 * Fetching the OFP is a separate concern behind `SimbriefAdapter` (simbriefAdapter.ts).
 *
 * Fields read (same names in JSON and XML): origin.icao_code, origin.plan_rwy, destination.icao_code,
 * destination.plan_rwy, alternate.icao_code, navlog.fix[].ident/pos_lat/pos_long and params.airac.
 * Everything else in the OFP is ignored.
 */
import { buildFlight, failure, success } from "./flight";
import {
  checkContext, checkText, cleanLabel, excerpt, latLon, normaliseCycle, normaliseIcao, normaliseRunway,
} from "./fields";
import { IMPORT_LIMITS } from "./limits";
import { list, prop, rec, xmlToValue } from "./tree";
import type { FlightWaypoint, ImportContext, ImportIssue, ImportResult } from "./types";
import { parseXml } from "./xml";

/** Top-of-climb and top-of-descent markers are computed points, not route waypoints. */
const COMPUTED_POINTS = new Set(["TOC", "TOD"]);

export function importSimbriefJson(text: string, ctx: ImportContext): ImportResult {
  const bad = checkContext(ctx);
  if (bad.length > 0) return failure(bad);
  const tooBig = checkText(text);
  if (tooBig) return failure([tooBig]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return failure([{ code: "json_invalid" }]);
  }
  return mapOfp(parsed, ctx);
}

export function importSimbriefXml(text: string, ctx: ImportContext): ImportResult {
  const bad = checkContext(ctx);
  if (bad.length > 0) return failure(bad);
  const tooBig = checkText(text);
  if (tooBig) return failure([tooBig]);
  const xml = parseXml(text);
  if (!xml.ok) return failure([{ code: xml.code }]);
  if (xml.root.name !== "OFP") return failure([{ code: "not_simbrief_ofp" }]);
  return mapOfp(xmlToValue(xml.root), ctx);
}

/** Picks the parser from the first character: `{` is JSON and `<` is XML. */
export function importSimbriefOfp(text: string, ctx: ImportContext): ImportResult {
  const tooBig = checkText(text);
  if (tooBig) return failure([tooBig]);
  const first = text.replace(/^\uFEFF/, "").trimStart().charAt(0);
  if (first === "{") return importSimbriefJson(text, ctx);
  if (first === "<") return importSimbriefXml(text, ctx);
  return failure([{ code: "format_unrecognised" }]);
}

function airport(root: Record<string, unknown>, key: "origin" | "destination") {
  const a = rec(prop(root, key));
  const raw = prop(a, "icao_code");
  return { node: a, raw, icao: normaliseIcao(raw) };
}

function mapOfp(parsed: unknown, ctx: ImportContext): ImportResult {
  const root = rec(parsed);
  if (!root || (!rec(prop(root, "origin")) && !rec(prop(root, "destination")))) {
    return failure([{ code: "not_simbrief_ofp" }]);
  }
  const errors: ImportIssue[] = [];
  const warnings: ImportIssue[] = [];

  const dep = airport(root, "origin");
  const dst = airport(root, "destination");
  if (dep.icao === undefined) {
    const detail = excerpt(dep.raw);
    errors.push(dep.raw === undefined || dep.raw === ""
      ? { code: "departure_missing", path: "origin.icao_code" }
      : { code: "departure_invalid", path: "origin.icao_code", ...(detail ? { detail } : {}) });
  }
  if (dst.icao === undefined) {
    const detail = excerpt(dst.raw);
    errors.push(dst.raw === undefined || dst.raw === ""
      ? { code: "destination_missing", path: "destination.icao_code" }
      : { code: "destination_invalid", path: "destination.icao_code", ...(detail ? { detail } : {}) });
  }

  const fixes = list(prop(rec(prop(root, "navlog")), "fix"));
  if (fixes.length > IMPORT_LIMITS.maxWaypoints) errors.push({ code: "too_many_waypoints", path: "navlog.fix" });
  const alternateNodes = list(prop(root, "alternate"));
  if (alternateNodes.length > IMPORT_LIMITS.maxAlternates) errors.push({ code: "too_many_alternates", path: "alternate" });
  if (errors.length > 0 || dep.icao === undefined || dst.icao === undefined) return failure(errors, warnings);

  const waypoints: FlightWaypoint[] = [];
  fixes.forEach((fix, i) => {
    const ident = cleanLabel(prop(fix, "ident"));
    if (ident !== undefined && COMPUTED_POINTS.has(ident.toUpperCase())) return;
    const pos = latLon(prop(fix, "pos_lat"), prop(fix, "pos_long"));
    if (ident === undefined || pos === undefined) {
      warnings.push({ code: "waypoint_skipped", path: `navlog.fix[${i}]` });
      return;
    }
    waypoints.push({ ident, lat: pos.lat, lon: pos.lon });
  });

  const alternates: string[] = [];
  alternateNodes.forEach((node, i) => {
    const raw = prop(node, "icao_code");
    if (raw === undefined || raw === "") return;
    const icao = normaliseIcao(raw);
    if (icao === undefined) {
      const detail = excerpt(raw);
      warnings.push({ code: "alternate_skipped", path: `alternate[${i}]`, ...(detail ? { detail } : {}) });
    } else if (!alternates.includes(icao)) alternates.push(icao);
  });

  const rawCycle = prop(rec(prop(root, "params")), "airac");
  const airacCycle = normaliseCycle(rawCycle);
  if (airacCycle === undefined) {
    const detail = excerpt(rawCycle);
    warnings.push(rawCycle === undefined || rawCycle === ""
      ? { code: "cycle_missing", path: "params.airac" }
      : { code: "cycle_invalid", path: "params.airac", ...(detail ? { detail } : {}) });
  }

  const runway = (a: ReturnType<typeof airport>, path: string): string | undefined => {
    const raw = prop(a.node, "plan_rwy");
    if (raw === undefined || raw === "") return undefined;
    const rwy = normaliseRunway(raw);
    if (rwy === undefined) {
      const detail = excerpt(raw);
      warnings.push({ code: "runway_skipped", path, ...(detail ? { detail } : {}) });
    }
    return rwy;
  };

  return success(
    buildFlight({
      source: "simbrief",
      departure: dep.icao,
      destination: dst.icao,
      alternates,
      waypoints,
      airacCycle,
      departureRunway: runway(dep, "origin.plan_rwy"),
      arrivalRunway: runway(dst, "destination.plan_rwy"),
    }, ctx),
    warnings,
  );
}
