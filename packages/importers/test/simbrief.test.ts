import { describe, expect, it } from "vitest";
import { importSimbriefJson, importSimbriefOfp, importSimbriefXml } from "../src/index";
import { ctx, errorCodes, expectValidFlight, fixture } from "./helpers";

describe("SimBrief OFP import (VC-FLIGHT-1, synthetic)", () => {
  const json = fixture("simbrief-ofp.synthetic.json");
  const xml = fixture("simbrief-ofp.synthetic.xml");

  it("imports the JSON fixture with provenance, cycle, alternates, runways and route", () => {
    const r = importSimbriefJson(json, ctx);
    const f = expectValidFlight(r);
    expect(f.route.source).toBe("simbrief");
    expect(f.route.importedAt).toBe(ctx.importedAt);
    expect(f.route.airacCycle).toBe("2613");
    expect(f.cycles).toEqual({ route: "2613" });
    expect(f.route.departure).toBe("YSSY");
    expect(f.route.destination).toBe("YMML");
    expect(f.route.alternates).toEqual(["YMAV"]);
    expect(f.route.waypoints?.map((w) => w.ident)).toEqual(
      ["YSSY", "SYNAA", "SYNBB", "SYNCC", "SYNDD", "SYNEE", "YMML"],
    );
    expect(f.route.waypoints?.[1]).toEqual({ ident: "SYNAA", lat: -34.2, lon: 150.95 });
    expect(f.choices?.departureRunway).toEqual({ value: "34L", rev: 0, at: ctx.importedAt });
    expect(f.choices?.arrivalRunway?.value).toBe("16");
    expect(f.phase).toBe("preflight");
    expect(f.flightId).toBe(ctx.flightId);
    expect(r.ok && r.warnings).toEqual([]);
  });

  it("gives the XML fixture the same flight as the JSON fixture", () => {
    const a = expectValidFlight(importSimbriefJson(json, ctx));
    const b = expectValidFlight(importSimbriefXml(xml, ctx));
    expect(b).toEqual(a);
  });

  it("picks the parser from the content", () => {
    expect(expectValidFlight(importSimbriefOfp(json, ctx)).route.source).toBe("simbrief");
    expect(expectValidFlight(importSimbriefOfp(`\uFEFF\n${xml}`, ctx)).route.source).toBe("simbrief");
    expect(errorCodes(importSimbriefOfp("hello", ctx))).toEqual(["format_unrecognised"]);
  });

  it("imports a single-fix XML navlog and several alternates", () => {
    const x = `<OFP><origin><icao_code>YSSY</icao_code></origin><destination><icao_code>YMML</icao_code></destination>
      <alternate><icao_code>YMAV</icao_code></alternate><alternate><icao_code>ymml</icao_code></alternate>
      <navlog><fix><ident>SYNAA</ident><pos_lat>-34.2</pos_lat><pos_long>150.9</pos_long></fix></navlog></OFP>`;
    const f = expectValidFlight(importSimbriefXml(x, ctx));
    expect(f.route.alternates).toEqual(["YMAV", "YMML"]);
    expect(f.route.waypoints).toHaveLength(1);
  });

  it("accepts an array of alternates in JSON", () => {
    const doc = { origin: { icao_code: "YSSY" }, destination: { icao_code: "YMML" },
      alternate: [{ icao_code: "YMAV" }, { icao_code: "YSCB" }] };
    const f = expectValidFlight(importSimbriefJson(JSON.stringify(doc), ctx));
    expect(f.route.alternates).toEqual(["YMAV", "YSCB"]);
  });

  it("keeps the flight when the cycle is missing and reports it", () => {
    const doc = { origin: { icao_code: "YSSY" }, destination: { icao_code: "YMML" } };
    const r = importSimbriefJson(JSON.stringify(doc), ctx);
    const f = expectValidFlight(r);
    expect(f.route.airacCycle).toBeUndefined();
    expect(f.cycles).toBeUndefined();
    expect(r.warnings.map((w) => w.code)).toEqual(["cycle_missing"]);
  });

  it("reports an unusable cycle and ignores the caller's cycle", () => {
    const doc = { origin: { icao_code: "YSSY" }, destination: { icao_code: "YMML" }, params: { airac: "26-13" } };
    const r = importSimbriefJson(JSON.stringify(doc), { ...ctx, airacCycle: "2601" });
    const f = expectValidFlight(r);
    expect(f.route.airacCycle).toBeUndefined();
    expect(r.warnings).toEqual([{ code: "cycle_invalid", path: "params.airac", detail: "26-13" }]);
  });

  it("skips fixes without a name or usable position, and the TOC and TOD markers", () => {
    const doc = {
      origin: { icao_code: "YSSY" }, destination: { icao_code: "YMML" },
      navlog: { fix: [
        { ident: "SYNAA", pos_lat: "-34.2", pos_long: "150.9" },
        { ident: "TOC", pos_lat: "-34.6", pos_long: "150.5" },
        { ident: "SYNBB", pos_lat: "95", pos_long: "150.9" },
        { ident: "SYNCC", pos_lat: "abc", pos_long: "150.9" },
        { pos_lat: "-35", pos_long: "149" },
        "junk",
        { ident: "TOD", pos_lat: "-37", pos_long: "146" },
      ] },
    };
    const r = importSimbriefJson(JSON.stringify(doc), ctx);
    const f = expectValidFlight(r);
    expect(f.route.waypoints).toEqual([{ ident: "SYNAA", lat: -34.2, lon: 150.9 }]);
    expect(r.warnings.map((w) => w.path)).toEqual(["navlog.fix[2]", "navlog.fix[3]", "navlog.fix[4]", "navlog.fix[5]", "params.airac"]);
  });

  it("rejects a missing or invalid airport", () => {
    expect(errorCodes(importSimbriefJson(JSON.stringify({ origin: { icao_code: "SYD" }, destination: { icao_code: "YMML" } }), ctx)))
      .toEqual(["departure_invalid"]);
    expect(errorCodes(importSimbriefJson(JSON.stringify({ origin: { icao_code: "YSSY" }, destination: {} }), ctx)))
      .toEqual(["destination_missing"]);
  });

  it("rejects documents that are not an OFP", () => {
    expect(errorCodes(importSimbriefJson("[]", ctx))).toEqual(["not_simbrief_ofp"]);
    expect(errorCodes(importSimbriefJson("{}", ctx))).toEqual(["not_simbrief_ofp"]);
    expect(errorCodes(importSimbriefJson("{nope", ctx))).toEqual(["json_invalid"]);
    expect(errorCodes(importSimbriefXml("<Other/>", ctx))).toEqual(["not_simbrief_ofp"]);
    expect(errorCodes(importSimbriefJson("", ctx))).toEqual(["input_empty"]);
  });

  it("rejects a bad caller context", () => {
    const codes = errorCodes(importSimbriefJson(json, { flightId: "x", importedAt: "yesterday", airacCycle: "abc" }));
    expect(codes).toEqual(["flight_id_invalid", "imported_at_invalid", "cycle_invalid"]);
  });

  it("does not read inherited or prototype keys from untrusted JSON", () => {
    const doc = '{"__proto__":{"origin":{"icao_code":"YSSY"},"destination":{"icao_code":"YMML"}}}';
    expect(errorCodes(importSimbriefJson(doc, ctx))).toEqual(["not_simbrief_ofp"]);
    const f = expectValidFlight(importSimbriefJson(
      '{"origin":{"icao_code":"YSSY"},"destination":{"icao_code":"YMML"},"navlog":{"fix":[{"ident":"__proto__","pos_lat":"1","pos_long":"2"}]}}', ctx));
    expect(f.route.waypoints).toEqual([{ ident: "__proto__", lat: 1, lon: 2 }]);
    expect(({} as Record<string, unknown>)["origin"]).toBeUndefined();
  });

  it("strips control characters from labels", () => {
    const doc = { origin: { icao_code: "YSSY" }, destination: { icao_code: "YMML" },
      navlog: { fix: [{ ident: "AB\u0000\u202ECD\u200B\n", pos_lat: "1", pos_long: "2" }] } };
    const f = expectValidFlight(importSimbriefJson(JSON.stringify(doc), ctx));
    expect(f.route.waypoints?.[0]?.ident).toBe("AB CD");
  });
});
