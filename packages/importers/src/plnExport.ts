/**
 * MSFS .PLN export. Produces UTF-8 XML text.
 *
 * The flight schema keeps ident, lat and lon per waypoint. It has no waypoint type, region,
 * airway or altitude, so en-route points export as `User` waypoints at their coordinates. The
 * departure and destination export as `Airport` waypoints. Their positions come from the route's
 * waypoints (when the first or last one carries the airport ident) or from `options.airports`.
 * Export fails rather than guess a position.
 */
import { cleanLabel, latLon, normaliseIcao, normaliseRunway } from "./fields";
import { IMPORT_LIMITS } from "./limits";
import type { Flight, FlightWaypoint, ImportIssue } from "./types";

export interface PlnAirport {
  lat: number;
  lon: number;
  elevationFt?: number;
  name?: string;
}

export interface PlnExportOptions {
  /** Airport positions for idents the route does not carry. */
  airports?: Readonly<Record<string, PlnAirport>>;
  cruisingAltitudeFt?: number;
  flightRules?: "IFR" | "VFR";
}

export type PlnExportResult =
  | { ok: true; pln: string; warnings: ImportIssue[] }
  | { ok: false; errors: ImportIssue[]; warnings: ImportIssue[] };

// eslint-disable-next-line no-control-regex
const XML_UNSAFE_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function esc(s: string): string {
  return s.replace(XML_UNSAFE_CONTROL, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function dms(value: number, pos: string, neg: string): string {
  const hundredths = Math.round(Math.abs(value) * 3600 * 100);
  const deg = Math.floor(hundredths / 360000);
  const min = Math.floor((hundredths % 360000) / 6000);
  const sec = (hundredths % 6000) / 100;
  return `${value < 0 ? neg : pos}${deg}° ${min}' ${sec.toFixed(2)}"`;
}

/** MSFS world position: latitude, longitude and altitude in feet with a sign and nine digits. */
export function formatWorldPosition(lat: number, lon: number, altitudeFt = 0): string {
  const alt = Math.abs(altitudeFt).toFixed(2).padStart(9, "0");
  return `${dms(lat, "N", "S")},${dms(lon, "E", "W")},${altitudeFt < 0 ? "-" : "+"}${alt}`;
}

const DESIGNATOR: Readonly<Record<string, string>> = { L: "LEFT", R: "RIGHT", C: "CENTER" };

function runwayXml(value: string | undefined): string {
  const rwy = normaliseRunway(value);
  if (rwy === undefined) return "";
  const designator = DESIGNATOR[rwy.slice(2)];
  return `      <RunwayNumberFP>${rwy.slice(0, 2)}</RunwayNumberFP>\n` +
    (designator ? `      <RunwayDesignatorFP>${designator}</RunwayDesignatorFP>\n` : "");
}

interface Point { ident: string; lat: number; lon: number; elevationFt: number; airport: boolean; name?: string }

export function exportPln(flight: Flight, options: PlnExportOptions = {}): PlnExportResult {
  const warnings: ImportIssue[] = [];
  const route = (flight as { route?: Flight["route"] } | undefined)?.route;
  const dep = normaliseIcao(route?.departure);
  const dst = normaliseIcao(route?.destination);
  const rawWaypoints: unknown = route?.waypoints ?? [];
  if (dep === undefined || dst === undefined || !Array.isArray(rawWaypoints) || rawWaypoints.length > IMPORT_LIMITS.maxWaypoints) {
    return { ok: false, errors: [{ code: "flight_invalid", path: "route" }], warnings };
  }
  const waypoints: FlightWaypoint[] = [];
  for (const [i, w] of (rawWaypoints as unknown[]).entries()) {
    const wp = w as Partial<FlightWaypoint> | null;
    const ident = cleanLabel(wp?.ident);
    const pos = latLon(wp?.lat, wp?.lon);
    if (ident === undefined || pos === undefined) {
      return { ok: false, errors: [{ code: "flight_invalid", path: `route.waypoints[${i}]` }], warnings };
    }
    waypoints.push({ ident, ...pos });
  }

  const airport = (icao: string, carried: FlightWaypoint | undefined): Point | undefined => {
    const extra = options.airports && Object.hasOwn(options.airports, icao) ? options.airports[icao] : undefined;
    const pos = latLon(carried?.lat ?? extra?.lat, carried?.lon ?? extra?.lon);
    if (!pos) return undefined;
    return {
      ident: icao, ...pos, airport: true,
      elevationFt: extra?.elevationFt !== undefined && Number.isFinite(extra.elevationFt) ? extra.elevationFt : 0,
      ...(extra?.name !== undefined && cleanLabel(extra.name) !== undefined ? { name: cleanLabel(extra.name) as string } : {}),
    };
  };

  const firstIsDep = waypoints[0]?.ident.toUpperCase() === dep;
  const lastIsDst = waypoints.length > (firstIsDep ? 1 : 0) && waypoints[waypoints.length - 1]?.ident.toUpperCase() === dst;
  const depPoint = airport(dep, firstIsDep ? waypoints[0] : undefined);
  const dstPoint = airport(dst, lastIsDst ? waypoints[waypoints.length - 1] : undefined);
  const missing: ImportIssue[] = [];
  if (!depPoint) missing.push({ code: "export_position_missing", path: "departure", detail: dep });
  if (!dstPoint) missing.push({ code: "export_position_missing", path: "destination", detail: dst });
  if (!depPoint || !dstPoint) return { ok: false, errors: missing, warnings };

  const middle = waypoints.slice(firstIsDep ? 1 : 0, lastIsDst ? waypoints.length - 1 : waypoints.length);
  const points: Point[] = [
    depPoint,
    ...middle.map((w): Point => ({ ...w, elevationFt: 0, airport: false })),
    dstPoint,
  ];

  const title = cleanLabel(flight.title) ?? `${dep} to ${dst}`;
  const rules = options.flightRules ?? "IFR";
  const cruise = options.cruisingAltitudeFt !== undefined && Number.isFinite(options.cruisingAltitudeFt) && options.cruisingAltitudeFt >= 0
    ? Math.round(options.cruisingAltitudeFt) : 0;
  const depRunway = flight.choices?.departureRunway?.value;
  const arrRunway = flight.choices?.arrivalRunway?.value;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<SimBase.Document Type="AceXML" version="1,0">',
    "  <Descr>AceXML Document</Descr>",
    "  <FlightPlan.FlightPlan>",
    `    <Title>${esc(title)}</Title>`,
    `    <FPType>${rules}</FPType>`,
    "    <RouteType>Direct</RouteType>",
    `    <CruisingAlt>${cruise}</CruisingAlt>`,
    `    <DepartureID>${dep}</DepartureID>`,
    `    <DepartureLLA>${formatWorldPosition(depPoint.lat, depPoint.lon, depPoint.elevationFt)}</DepartureLLA>`,
    `    <DestinationID>${dst}</DestinationID>`,
    `    <DestinationLLA>${formatWorldPosition(dstPoint.lat, dstPoint.lon, dstPoint.elevationFt)}</DestinationLLA>`,
    `    <Descr>${dep}, ${dst}</Descr>`,
    ...(depPoint.name ? [`    <DepartureName>${esc(depPoint.name)}</DepartureName>`] : []),
    ...(dstPoint.name ? [`    <DestinationName>${esc(dstPoint.name)}</DestinationName>`] : []),
  ];
  points.forEach((p, i) => {
    lines.push(`    <ATCWaypoint id="${esc(p.ident)}">`);
    lines.push(`      <ATCWaypointType>${p.airport ? "Airport" : "User"}</ATCWaypointType>`);
    lines.push(`      <WorldPosition>${formatWorldPosition(p.lat, p.lon, p.elevationFt)}</WorldPosition>`);
    if (p.airport) {
      const rw = runwayXml(i === 0 ? depRunway : arrRunway).trimEnd();
      if (rw) lines.push(rw);
      lines.push(`      <ICAO>\n        <ICAOIdent>${esc(p.ident)}</ICAOIdent>\n      </ICAO>`);
    }
    lines.push("    </ATCWaypoint>");
  });
  lines.push("  </FlightPlan.FlightPlan>", "</SimBase.Document>", "");
  return { ok: true, pln: lines.join("\n"), warnings };
}
