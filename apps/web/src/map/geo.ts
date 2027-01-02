import type { FlightDoc } from "../flight/types";

/**
 * What the map can draw for a flight. It holds only positions the flight carries: the route
 * waypoints of an imported SimBrief or MSFS plan. SimPlate bundles no airport database, so an
 * airport has a position only when the route lists a waypoint with the same ICAO identifier.
 */

export interface LonLat {
  lon: number;
  lat: number;
}

export type AirportRole = "departure" | "destination" | "alternate";

export interface PlotAirport {
  icao: string;
  role: AirportRole;
  /** Null when the flight has no waypoint for this airport. It is listed and not drawn. */
  position: LonLat | null;
}

export interface RoutePlot {
  airports: PlotAirport[];
  /** Every route waypoint in order. Longitudes are continuous, so a route over the antimeridian exceeds 180. */
  line: LonLat[];
  /** Waypoints that are not a listed airport. */
  fixes: (LonLat & { ident: string })[];
  /** West, south, east, north of the plotted points, or null when nothing is plotted. */
  bounds: [number, number, number, number] | null;
}

const validLon = (v: number) => Number.isFinite(v) && v >= -180 && v <= 180;
const validLat = (v: number) => Number.isFinite(v) && v >= -90 && v <= 90;

/** Shifts each longitude by whole turns so it is within 180 degrees of the one before. */
function unwrap(points: readonly LonLat[]): LonLat[] {
  const out: LonLat[] = [];
  let offset = 0;
  let previous: number | undefined;
  for (const point of points) {
    if (previous !== undefined) {
      const delta = point.lon + offset - previous;
      if (delta > 180) offset -= 360;
      else if (delta < -180) offset += 360;
    }
    const lon = point.lon + offset;
    out.push({ lon, lat: point.lat });
    previous = lon;
  }
  return out;
}

export function plotRoute(flight: FlightDoc): RoutePlot {
  const { route } = flight;
  const usable = (route.waypoints ?? []).filter((w) => validLon(w.lon) && validLat(w.lat));
  const line = unwrap(usable);

  const find = (icao: string, last: boolean): LonLat | null => {
    const indexes = usable.flatMap((w, i) => (w.ident.toUpperCase() === icao ? [i] : []));
    const index = last ? indexes[indexes.length - 1] : indexes[0];
    return index === undefined ? null : (line[index] ?? null);
  };

  const airports: PlotAirport[] = [
    { icao: route.departure, role: "departure", position: find(route.departure, false) },
    { icao: route.destination, role: "destination", position: find(route.destination, true) },
    ...(route.alternates ?? []).map((icao): PlotAirport => ({ icao, role: "alternate", position: find(icao, false) })),
  ];

  const airportIdents = new Set(airports.map((a) => a.icao));
  const fixes = usable.flatMap((w, i) => {
    const point = line[i];
    return airportIdents.has(w.ident.toUpperCase()) || point === undefined ? [] : [{ ident: w.ident, lon: point.lon, lat: point.lat }];
  });

  let bounds: RoutePlot["bounds"] = null;
  for (const p of line) {
    bounds = bounds === null ? [p.lon, p.lat, p.lon, p.lat] : [Math.min(bounds[0], p.lon), Math.min(bounds[1], p.lat), Math.max(bounds[2], p.lon), Math.max(bounds[3], p.lat)];
  }
  return { airports, line, fixes, bounds };
}

/** A stable key for the plotted geometry, so the map refits only when the route changes. */
export function plotKey(plot: RoutePlot): string {
  return plot.line.map((p) => `${p.lon.toFixed(4)},${p.lat.toFixed(4)}`).join(";");
}
