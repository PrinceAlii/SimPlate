/**
 * MSFS .PLN import. Reads SimBase.Document > FlightPlan.FlightPlan: Title, DepartureID, DestinationID and
 * the ATCWaypoint list (id, WorldPosition, RunwayNumberFP, RunwayDesignatorFP, ICAO.ICAOIdent).
 * The file carries no AIRAC cycle, so the route cycle comes from `ctx.airacCycle` when the caller has one.
 */
import { buildFlight, failure, success } from "./flight";
import {
  checkContext, checkText, cleanLabel, excerpt, normaliseCycle, normaliseIcao, normaliseRunway,
} from "./fields";
import { IMPORT_LIMITS } from "./limits";
import type { FlightWaypoint, ImportContext, ImportIssue, ImportResult } from "./types";
import { child, childText, childrenNamed, parseXml, type XmlElement } from "./xml";

const DMS =
  /^([NS])\s{0,3}(\d{1,2})\s{0,3}°\s{0,3}(\d{1,2})\s{0,3}'\s{0,3}(\d{1,2}(?:\.\d{1,12})?)\s{0,3}"?\s{0,3},\s{0,3}([EW])\s{0,3}(\d{1,3})\s{0,3}°\s{0,3}(\d{1,2})\s{0,3}'\s{0,3}(\d{1,2}(?:\.\d{1,12})?)\s{0,3}"?\s{0,3}(?:,\s{0,3}([+-]?\d{1,9}(?:\.\d{1,6})?))?$/;

/** Parses `N33° 56' 46.00",E151° 10' 38.00",+000021.00`. Altitude is checked but not returned. */
export function parseWorldPosition(text: string | undefined): { lat: number; lon: number } | undefined {
  if (text === undefined || text.length > 120) return undefined;
  const m = DMS.exec(text.trim().toUpperCase());
  if (!m) return undefined;
  const [, ns, latD, latM, latS, ew, lonD, lonM, lonS] = m;
  if (!ns || !latD || !latM || !latS || !ew || !lonD || !lonM || !lonS) return undefined;
  const dms = (d: string, mi: string, s: string): number | undefined => {
    const min = Number(mi);
    const sec = Number(s);
    if (min >= 60 || sec >= 60) return undefined;
    return Number(d) + min / 60 + sec / 3600;
  };
  const la = dms(latD, latM, latS);
  const lo = dms(lonD, lonM, lonS);
  if (la === undefined || lo === undefined || la > 90 || lo > 180) return undefined;
  return { lat: ns === "S" ? -la : la, lon: ew === "W" ? -lo : lo };
}

const DESIGNATOR: Readonly<Record<string, string>> = { LEFT: "L", RIGHT: "R", CENTER: "C" };

/** Combines RunwayNumberFP and RunwayDesignatorFP. Returns undefined for absent, water or unusable runways. */
function planRunway(wp: XmlElement): { ok: true; value: string | undefined } | { ok: false; detail: string | undefined } {
  const number = childText(wp, "RunwayNumberFP");
  if (number === undefined || number === "" || number === "0") return { ok: true, value: undefined };
  const designator = (childText(wp, "RunwayDesignatorFP") ?? "").toUpperCase();
  if (designator === "WATER") return { ok: false, detail: "WATER" };
  const suffix = designator === "" || designator === "NONE" ? "" : DESIGNATOR[designator];
  const value = suffix === undefined ? undefined : normaliseRunway(`${number}${suffix}`);
  return value === undefined ? { ok: false, detail: excerpt(`${number} ${designator}`) } : { ok: true, value };
}

export function importPln(text: string, ctx: ImportContext): ImportResult {
  const bad = checkContext(ctx);
  if (bad.length > 0) return failure(bad);
  const tooBig = checkText(text);
  if (tooBig) return failure([tooBig]);
  const xml = parseXml(text);
  if (!xml.ok) return failure([{ code: xml.code }]);
  const plan = xml.root.name === "SimBase.Document" ? child(xml.root, "FlightPlan.FlightPlan") : undefined;
  if (!plan) return failure([{ code: "not_pln" }]);

  const warnings: ImportIssue[] = [];
  const waypointNodes = childrenNamed(plan, "ATCWaypoint");
  if (waypointNodes.length > IMPORT_LIMITS.maxWaypoints) return failure([{ code: "too_many_waypoints", path: "ATCWaypoint" }]);

  const identOf = (wp: XmlElement): string | undefined =>
    cleanLabel(wp.attrs.get("id")) ?? cleanLabel(childText(child(wp, "ICAO") ?? wp, "ICAOIdent"));
  const first = waypointNodes[0];
  const last = waypointNodes[waypointNodes.length - 1];

  // DepartureID and DestinationID are authoritative. The end waypoints cover files that omit them.
  const endpoint = (
    declared: string | undefined,
    fallback: XmlElement | undefined,
    codes: { missing: "departure_missing" | "destination_missing"; invalid: "departure_invalid" | "destination_invalid" },
    path: string,
  ): { icao?: string; errors: ImportIssue[] } => {
    const raw = declared !== undefined && declared !== "" ? declared : fallback ? identOf(fallback) : undefined;
    if (raw === undefined || raw === "") return { errors: [{ code: codes.missing, path }] };
    const icao = normaliseIcao(raw);
    if (icao !== undefined) return { icao, errors: [] };
    const detail = excerpt(raw);
    return { errors: [{ code: codes.invalid, path, ...(detail ? { detail } : {}) }] };
  };
  const dep = endpoint(childText(plan, "DepartureID"), first, { missing: "departure_missing", invalid: "departure_invalid" }, "DepartureID");
  const dst = endpoint(childText(plan, "DestinationID"), last, { missing: "destination_missing", invalid: "destination_invalid" }, "DestinationID");
  if (dep.icao === undefined || dst.icao === undefined) return failure([...dep.errors, ...dst.errors]);

  const waypoints: FlightWaypoint[] = [];
  let departureRunway: string | undefined;
  let arrivalRunway: string | undefined;
  waypointNodes.forEach((wp, i) => {
    const path = `ATCWaypoint[${i}]`;
    const ident = identOf(wp);
    const pos = parseWorldPosition(childText(wp, "WorldPosition"));
    if (ident === undefined || pos === undefined) {
      warnings.push({ code: "waypoint_skipped", path });
      return;
    }
    waypoints.push({ ident, lat: pos.lat, lon: pos.lon });
    if (wp !== first && wp !== last) return;
    // Only the end waypoints carry a plan runway that applies to this route.
    const rw = planRunway(wp);
    if (!rw.ok) {
      warnings.push({ code: "runway_skipped", path, ...(rw.detail ? { detail: rw.detail } : {}) });
    } else if (rw.value !== undefined) {
      if (wp === first && identOf(wp)?.toUpperCase() === dep.icao) departureRunway = rw.value;
      if (wp === last && identOf(wp)?.toUpperCase() === dst.icao) arrivalRunway = rw.value;
    }
  });

  const title = cleanLabel(childText(plan, "Title"));

  let airacCycle: string | undefined;
  if (ctx.airacCycle !== undefined) airacCycle = normaliseCycle(ctx.airacCycle);

  return success(
    buildFlight({
      source: "pln",
      departure: dep.icao,
      destination: dst.icao,
      alternates: [],
      waypoints,
      airacCycle,
      title,
      departureRunway,
      arrivalRunway,
    }, ctx),
    warnings,
  );
}
