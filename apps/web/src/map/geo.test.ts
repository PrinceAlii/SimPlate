import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { flightEngine } from "../flight/engine";
import type { FlightDoc } from "../flight/types";
import { plotKey, plotRoute } from "./geo";

const fixture = (name: string) => readFileSync(new URL(`../../../../packages/importers/fixtures/${name}`, import.meta.url), "utf8");
const ctx = { id: "flt_testplot0000000001", now: "2027-01-01T00:00:00.000Z" };

function imported(kind: "simbrief" | "pln", name: string): FlightDoc {
  const result = flightEngine.importFlightText(kind, fixture(name), ctx);
  if (!result.ok) throw new Error("fixture did not import");
  return result.flight;
}

describe("plotRoute", () => {
  it("plots the airports that the SimBrief route lists and leaves the others unplotted", () => {
    const plot = plotRoute(imported("simbrief", "simbrief-ofp.synthetic.json"));
    const byIcao = Object.fromEntries(plot.airports.map((a) => [a.icao, a]));
    expect(byIcao["YSSY"]?.position).not.toBeNull();
    expect(byIcao["YMML"]?.position).not.toBeNull();
    // The alternate is not a route waypoint, so the flight holds no position for it.
    expect(byIcao["YMAV"]?.position).toBeNull();
    expect(plot.airports.map((a) => a.role)).toEqual(["departure", "destination", "alternate"]);
    expect(plot.line.length).toBeGreaterThan(2);
    expect(plot.fixes.map((f) => f.ident)).not.toContain("YSSY");
    expect(plot.bounds).not.toBeNull();
  });

  it("plots an MSFS plan", () => {
    const plot = plotRoute(imported("pln", "route-ymml-yscb.synthetic.pln"));
    expect(plot.airports[0]?.position).not.toBeNull();
    expect(plot.airports[1]?.position).not.toBeNull();
  });

  it("plots nothing for a flight with airports only", () => {
    const result = flightEngine.createManual({ departure: "YPAD", destination: "YPPH", alternates: ["YPKG"] }, ctx);
    if (!result.ok) throw new Error("manual flight failed");
    const plot = plotRoute(result.flight);
    expect(plot.line).toEqual([]);
    expect(plot.bounds).toBeNull();
    expect(plot.airports.every((a) => a.position === null)).toBe(true);
    expect(plot.airports.map((a) => a.icao)).toEqual(["YPAD", "YPPH", "YPKG"]);
  });

  it("keeps longitudes continuous across the antimeridian", () => {
    const base = imported("simbrief", "simbrief-ofp.synthetic.json");
    const flight: FlightDoc = {
      ...base,
      route: {
        ...base.route,
        departure: "NFFN",
        destination: "PHNL",
        waypoints: [
          { ident: "NFFN", lat: -17.75, lon: 177.44 },
          { ident: "MID", lat: 0, lon: -179 },
          { ident: "PHNL", lat: 21.32, lon: -157.92 },
        ],
      },
    };
    const plot = plotRoute(flight);
    expect(plot.line.map((p) => Math.round(p.lon))).toEqual([177, 181, 202]);
    expect(plot.bounds?.[0]).toBeCloseTo(177.44);
    expect(plot.bounds?.[2]).toBeCloseTo(202.08);
  });

  it("ignores waypoints with a position outside the globe", () => {
    const base = imported("simbrief", "simbrief-ofp.synthetic.json");
    const flight: FlightDoc = { ...base, route: { ...base.route, waypoints: [{ ident: "YSSY", lat: 95, lon: 10 }, { ident: "YMML", lat: -37.6, lon: 144.8 }] } };
    const plot = plotRoute(flight);
    expect(plot.line).toHaveLength(1);
    expect(plot.airports[0]?.position).toBeNull();
  });

  it("gives the same key for the same geometry", () => {
    const flight = imported("simbrief", "simbrief-ofp.synthetic.json");
    expect(plotKey(plotRoute(flight))).toBe(plotKey(plotRoute({ ...flight, phase: "approach" })));
  });
});
