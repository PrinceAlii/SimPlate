import { describe, expect, it } from "vitest";
import {
  exportPln, formatWorldPosition, importManual, importPln, parseWorldPosition, type Flight,
} from "../src/index";
import { ctx, errorCodes, expectValidFlight, fixture } from "./helpers";

const pln = fixture("route-ymml-yscb.synthetic.pln");

describe("PLN import (VC-FLIGHT-2, synthetic)", () => {
  it("imports the fixture with provenance and the file's own route", () => {
    const r = importPln(pln, ctx);
    const f = expectValidFlight(r);
    expect(f.route.source).toBe("pln");
    expect(f.route.importedAt).toBe(ctx.importedAt);
    expect(f.route.departure).toBe("YMML");
    expect(f.route.destination).toBe("YSCB");
    expect(f.title).toBe("YMML to YSCB");
    expect(f.route.waypoints?.map((w) => w.ident)).toEqual(["YMML", "SYNFF", "SYNGG", "YSCB"]);
    expect(f.route.waypoints?.[0]?.lat).toBeCloseTo(-(37 + 40 / 60 + 12 / 3600), 9);
    expect(f.route.waypoints?.[2]?.lon).toBeCloseTo(147 + 45 / 60 + 15.25 / 3600, 9);
    expect(f.choices?.departureRunway?.value).toBe("27");
    expect(f.choices?.arrivalRunway?.value).toBe("35");
    expect(r.ok && r.warnings).toEqual([]);
  });

  it("has no route cycle unless the caller supplies one", () => {
    const none = expectValidFlight(importPln(pln, ctx));
    expect(none.route.airacCycle).toBeUndefined();
    expect(none.cycles).toBeUndefined();
    const given = expectValidFlight(importPln(pln, { ...ctx, airacCycle: "2613" }));
    expect(given.route.airacCycle).toBe("2613");
    expect(given.cycles).toEqual({ route: "2613" });
  });

  it("maps runway designators and ignores water runways", () => {
    const wp = (id: string, num: string, des: string) => `<ATCWaypoint id="${id}"><WorldPosition>S33° 0' 0.00",E151° 0' 0.00",+0.00</WorldPosition>
      <RunwayNumberFP>${num}</RunwayNumberFP><RunwayDesignatorFP>${des}</RunwayDesignatorFP></ATCWaypoint>`;
    const doc = `<SimBase.Document><FlightPlan.FlightPlan><DepartureID>YSSY</DepartureID><DestinationID>YMML</DestinationID>
      ${wp("YSSY", "34", "LEFT")}${wp("YMML", "16", "WATER")}</FlightPlan.FlightPlan></SimBase.Document>`;
    const r = importPln(doc, ctx);
    const f = expectValidFlight(r);
    expect(f.choices?.departureRunway?.value).toBe("34L");
    expect(f.choices?.arrivalRunway).toBeUndefined();
    expect(r.warnings).toEqual([{ code: "runway_skipped", path: "ATCWaypoint[1]", detail: "WATER" }]);
  });

  it("falls back to the end waypoints when DepartureID and DestinationID are absent", () => {
    const wp = (id: string) => `<ATCWaypoint id="${id}"><WorldPosition>S33° 0' 0.00",E151° 0' 0.00",+0.00</WorldPosition></ATCWaypoint>`;
    const f = expectValidFlight(importPln(
      `<SimBase.Document><FlightPlan.FlightPlan>${wp("YSSY")}${wp("YMML")}</FlightPlan.FlightPlan></SimBase.Document>`, ctx));
    expect([f.route.departure, f.route.destination]).toEqual(["YSSY", "YMML"]);
    expect(f.title).toBe("YSSY to YMML");
  });

  it("skips a waypoint with a bad position", () => {
    const doc = pln.replace(`S37° 10' 00.00"`, `S97° 10' 00.00"`);
    const r = importPln(doc, ctx);
    const f = expectValidFlight(r);
    expect(f.route.waypoints?.map((w) => w.ident)).toEqual(["YMML", "SYNGG", "YSCB"]);
    expect(r.warnings).toEqual([{ code: "waypoint_skipped", path: "ATCWaypoint[1]" }]);
  });

  it("rejects files that are not a PLN or lack airports", () => {
    expect(errorCodes(importPln("<OFP/>", ctx))).toEqual(["not_pln"]);
    expect(errorCodes(importPln("<SimBase.Document/>", ctx))).toEqual(["not_pln"]);
    expect(errorCodes(importPln("<SimBase.Document><FlightPlan.FlightPlan/></SimBase.Document>", ctx)))
      .toEqual(["departure_missing", "destination_missing"]);
    expect(errorCodes(importPln(pln.replace("<DepartureID>YMML", "<DepartureID>MEL"), ctx))).toEqual(["departure_invalid"]);
    expect(errorCodes(importPln("not xml", ctx))).toEqual(["xml_invalid"]);
  });

  it("keeps imported labels as data", () => {
    const doc = pln.replace("<Title>YMML to YSCB</Title>", "<Title>&lt;b&gt;Fly &amp; go&lt;/b&gt;</Title>");
    expect(expectValidFlight(importPln(doc, ctx)).title).toBe("<b>Fly & go</b>");
  });
});

describe("world position", () => {
  it("parses and formats degrees, minutes and seconds", () => {
    expect(parseWorldPosition(`N51° 28' 11.00",W0° 27' 40.00",+000083.00`)).toEqual({
      lat: 51 + 28 / 60 + 11 / 3600, lon: -(27 / 60 + 40 / 3600),
    });
    expect(formatWorldPosition(-33.95, 151.18, 21)).toBe(`S33° 57' 0.00",E151° 10' 48.00",+000021.00`);
    expect(formatWorldPosition(0, 0)).toBe(`N0° 0' 0.00",E0° 0' 0.00",+000000.00`);
  });

  it("carries rounding into the next unit and keeps the sign of tiny negatives", () => {
    expect(formatWorldPosition(10.99999999, -0.0000001)).toBe(`N11° 0' 0.00",W0° 0' 0.00",+000000.00`);
  });

  it("rejects malformed or out-of-range positions", () => {
    for (const bad of [
      undefined, "", "junk", `N91° 0' 0.00",E0° 0' 0.00"`, `N0° 60' 0.00",E0° 0' 0.00"`,
      `N0° 0' 60.00",E0° 0' 0.00"`, `N0° 0' 0.00",E181° 0' 0.00"`, "N".repeat(500),
      `N0° 0' 0.00",E0° 0' 0.00",` + "9".repeat(50),
    ]) expect(parseWorldPosition(bad), String(bad)).toBeUndefined();
  });

  it("finishes quickly on adversarial whitespace", () => {
    const t = Date.now();
    parseWorldPosition(`N0°${" ".repeat(100)}0'`);
    expect(Date.now() - t).toBeLessThan(200);
  });
});

describe("PLN export", () => {
  const imported = (): Flight => expectValidFlight(importPln(pln, ctx));

  it("round-trips the fixture route", () => {
    const f = imported();
    const out = exportPln(f);
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    const back = expectValidFlight(importPln(out.pln, ctx));
    expect(back.route.departure).toBe("YMML");
    expect(back.route.destination).toBe("YSCB");
    expect(back.title).toBe(f.title);
    expect(back.choices).toEqual(f.choices);
    expect(back.route.waypoints).toHaveLength(f.route.waypoints?.length ?? -1);
    back.route.waypoints?.forEach((w, i) => {
      expect(w.ident).toBe(f.route.waypoints?.[i]?.ident);
      expect(w.lat).toBeCloseTo(f.route.waypoints?.[i]?.lat ?? NaN, 5);
      expect(w.lon).toBeCloseTo(f.route.waypoints?.[i]?.lon ?? NaN, 5);
    });
  });

  it("writes airports as Airport waypoints and route points as User waypoints", () => {
    const out = exportPln(imported(), { cruisingAltitudeFt: 24000 });
    if (!out.ok) throw new Error("export failed");
    expect(out.pln).toContain('<SimBase.Document Type="AceXML" version="1,0">');
    expect(out.pln).toContain("<CruisingAlt>24000</CruisingAlt>");
    expect(out.pln).toMatch(/<ATCWaypoint id="YMML">\s*<ATCWaypointType>Airport<\/ATCWaypointType>/);
    expect(out.pln).toMatch(/<ATCWaypoint id="SYNFF">\s*<ATCWaypointType>User<\/ATCWaypointType>/);
    expect(out.pln).toContain("<RunwayNumberFP>27</RunwayNumberFP>");
    expect((out.pln.match(/<ATCWaypoint /g) ?? []).length).toBe(4);
  });

  it("exports a manual flight using airport positions the caller supplies", () => {
    const m = expectValidFlight(importManual({ departure: "YPAD", destination: "YPPH", departureRunway: "23", arrivalRunway: "03" }, ctx));
    const airports = {
      YPAD: { lat: -34.95, lon: 138.53, elevationFt: 20, name: "Synthetic one" },
      YPPH: { lat: -31.94, lon: 115.97, name: "Synthetic two" },
    };
    const out = exportPln(m, { airports });
    if (!out.ok) throw new Error("export failed");
    expect(out.pln).toContain("<DepartureName>Synthetic one</DepartureName>");
    expect(out.pln).toContain(`<DepartureLLA>S34° 57' 0.00",E138° 31' 48.00",+000020.00</DepartureLLA>`);
    const back = expectValidFlight(importPln(out.pln, ctx));
    expect([back.route.departure, back.route.destination]).toEqual(["YPAD", "YPPH"]);
    expect(back.choices?.arrivalRunway?.value).toBe("03");
  });

  it("fails instead of guessing an airport position", () => {
    const m = expectValidFlight(importManual({ departure: "YPAD", destination: "YPPH" }, ctx));
    const out = exportPln(m);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.errors).toEqual([
      { code: "export_position_missing", path: "departure", detail: "YPAD" },
      { code: "export_position_missing", path: "destination", detail: "YPPH" },
    ]);
  });

  it("escapes markup in imported labels", () => {
    const f = imported();
    f.title = `A"<&>'B`;
    f.route.waypoints = [...(f.route.waypoints ?? []).slice(0, 2), { ident: `X"><injected/>`, lat: 1, lon: 2 }, ...(f.route.waypoints ?? []).slice(-1)];
    const out = exportPln(f);
    if (!out.ok) throw new Error("export failed");
    expect(out.pln).not.toContain("<injected/>");
    expect(out.pln).toContain("<Title>A&quot;&lt;&amp;&gt;&apos;B</Title>");
    const back = importPln(out.pln, ctx);
    expect(back.ok && back.flight.route.waypoints?.[2]?.ident).toBe(`X"><injected/>`);
  });

  it("rejects a malformed flight", () => {
    const bad = { route: { departure: "YMML", destination: "YSCB", waypoints: [{ ident: "A", lat: 200, lon: 0 }] } } as unknown as Flight;
    expect(exportPln(bad)).toEqual({ ok: false, errors: [{ code: "flight_invalid", path: "route.waypoints[0]" }], warnings: [] });
    expect(exportPln({} as Flight).ok).toBe(false);
    expect(exportPln(undefined as unknown as Flight).ok).toBe(false);
  });
});
