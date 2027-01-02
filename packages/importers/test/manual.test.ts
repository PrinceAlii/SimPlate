import { describe, expect, it } from "vitest";
import { importManual, type ManualRouteInput } from "../src/index";
import { ctx, errorCodes, expectValidFlight, fixture } from "./helpers";

describe("manual airports (synthetic)", () => {
  const input = JSON.parse(fixture("manual-ypad-ypph.synthetic.json")) as ManualRouteInput;

  it("builds a valid flight from the fixture", () => {
    const r = importManual(input, { ...ctx, airacCycle: "2613" });
    const f = expectValidFlight(r);
    expect(f.route).toEqual({
      source: "manual",
      importedAt: ctx.importedAt,
      airacCycle: "2613",
      departure: "YPAD",
      destination: "YPPH",
      alternates: ["YPKG", "YPJT"],
      waypoints: [{ ident: "SYNHH", lat: -33.5, lon: 130.2 }, { ident: "SYNII", lat: -31.8, lon: 122.6 }],
    });
    expect(f.cycles).toEqual({ route: "2613" });
    expect(f.title).toBe("YPAD to YPPH");
    expect(f.choices?.departureRunway?.value).toBe("23");
    expect(f.choices?.arrivalRunway?.value).toBe("03");
    expect(r.ok && r.warnings).toEqual([]);
  });

  it("builds the minimal flight with only two airports", () => {
    const f = expectValidFlight(importManual({ departure: "YSCB", destination: "YMML" }, ctx));
    expect(f.route).toEqual({ source: "manual", importedAt: ctx.importedAt, departure: "YSCB", destination: "YMML" });
    expect(f.cycles).toBeUndefined();
    expect(f.choices).toBeUndefined();
  });

  it("rejects missing and invalid airports", () => {
    expect(errorCodes(importManual({ departure: "", destination: "YMML" }, ctx))).toEqual(["departure_missing"]);
    expect(errorCodes(importManual({ departure: "YSSY", destination: "Y" }, ctx))).toEqual(["destination_invalid"]);
    expect(errorCodes(importManual({ departure: 1, destination: null } as unknown as ManualRouteInput, ctx)))
      .toEqual(["departure_invalid", "destination_invalid"]);
  });

  it("skips bad alternates, waypoints and runways with a warning", () => {
    const r = importManual({
      departure: "YSSY", destination: "YMML", alternates: ["YMAV", "bad", "YMAV"],
      waypoints: [{ ident: "A", lat: 91, lon: 0 }, { ident: "", lat: 0, lon: 0 }, { ident: "OK", lat: 0, lon: 0 }],
      departureRunway: "40",
    }, ctx);
    const f = expectValidFlight(r);
    expect(f.route.alternates).toEqual(["YMAV"]);
    expect(f.route.waypoints).toEqual([{ ident: "OK", lat: 0, lon: 0 }]);
    expect(r.warnings.map((w) => w.code)).toEqual(["alternate_skipped", "waypoint_skipped", "waypoint_skipped", "runway_skipped"]);
  });

  it("applies the same limits as file imports", () => {
    const waypoints = Array.from({ length: 2001 }, (_, i) => ({ ident: `W${i}`, lat: 0, lon: 0 }));
    expect(errorCodes(importManual({ departure: "YSSY", destination: "YMML", waypoints }, ctx))).toEqual(["too_many_waypoints"]);
    const alternates = Array.from({ length: 9 }, () => "YMAV");
    expect(errorCodes(importManual({ departure: "YSSY", destination: "YMML", alternates }, ctx))).toEqual(["too_many_alternates"]);
  });
});
