import { describe, expect, it } from "vitest";
import {
  checkSimbriefQuery, importSimbrief, type SimbriefAdapter, type SimbriefFetchResult, type SimbriefQuery,
} from "../src/index";
import { ctx, errorCodes, expectValidFlight, fixture } from "./helpers";

/** In-memory adapter. No network. */
function adapterReturning(result: SimbriefFetchResult | (() => never)): SimbriefAdapter & { calls: SimbriefQuery[] } {
  const calls: SimbriefQuery[] = [];
  return {
    calls,
    fetchLatestOfp(q) {
      calls.push(q);
      if (typeof result === "function") return Promise.reject(new Error("socket hang up"));
      return Promise.resolve(result);
    },
  };
}

describe("SimBrief adapter boundary", () => {
  const query: SimbriefQuery = { kind: "username", username: "synthetic pilot" };

  it("imports JSON and XML bodies returned by the adapter", async () => {
    const j = adapterReturning({ ok: true, format: "json", body: fixture("simbrief-ofp.synthetic.json") });
    const x = adapterReturning({ ok: true, format: "xml", body: fixture("simbrief-ofp.synthetic.xml") });
    const a = expectValidFlight(await importSimbrief(j, query, ctx));
    const b = expectValidFlight(await importSimbrief(x, { kind: "pilotId", pilotId: "123456" }, ctx));
    expect(a).toEqual(b);
    expect(j.calls).toEqual([query]);
  });

  it("maps adapter failures to codes", async () => {
    for (const [reason, code] of [
      ["not_found", "simbrief_not_found"], ["rate_limited", "simbrief_rate_limited"], ["unavailable", "simbrief_unavailable"],
    ] as const) {
      expect(errorCodes(await importSimbrief(adapterReturning({ ok: false, reason }), query, ctx))).toEqual([code]);
    }
    expect(errorCodes(await importSimbrief(adapterReturning({ ok: false, reason: "other" as "not_found" }), query, ctx)))
      .toEqual(["simbrief_unavailable"]);
  });

  it("reports a throwing adapter as unavailable and leaks no message", async () => {
    const r = await importSimbrief(adapterReturning(() => { throw new Error("secret"); }), query, ctx);
    expect(r).toEqual({ ok: false, errors: [{ code: "simbrief_unavailable" }], warnings: [] });
  });

  it("treats an adapter body as untrusted", async () => {
    const bad = adapterReturning({ ok: true, format: "xml", body: '<!DOCTYPE a [<!ENTITY b "c">]><OFP/>' });
    expect(errorCodes(await importSimbrief(bad, query, ctx))).toEqual(["xml_doctype_not_allowed"]);
    const wrong = adapterReturning({ ok: true, format: "json", body: "<OFP/>" });
    expect(errorCodes(await importSimbrief(wrong, query, ctx))).toEqual(["json_invalid"]);
    const odd = adapterReturning({ ok: true, format: "csv" as "json", body: "x" });
    expect(errorCodes(await importSimbrief(odd, query, ctx))).toEqual(["format_unrecognised"]);
  });

  it("validates the query before calling the adapter", async () => {
    const a = adapterReturning({ ok: false, reason: "unavailable" });
    for (const q of [
      { kind: "username", username: "" }, { kind: "username", username: "a".repeat(65) },
      { kind: "username", username: "a\nb" }, { kind: "pilotId", pilotId: "12a" }, { kind: "pilotId", pilotId: "" },
      { kind: "other" }, {},
    ]) {
      expect(errorCodes(await importSimbrief(a, q as SimbriefQuery, ctx)), JSON.stringify(q)).toEqual(["simbrief_query_invalid"]);
    }
    expect(a.calls).toEqual([]);
    expect(checkSimbriefQuery({ kind: "username", username: "Name With Spaces" })).toBeUndefined();
  });

  it("checks the context before calling the adapter", async () => {
    const a = adapterReturning({ ok: false, reason: "unavailable" });
    expect(errorCodes(await importSimbrief(a, query, { ...ctx, flightId: "no" }))).toEqual(["flight_id_invalid"]);
    expect(a.calls).toEqual([]);
  });
});
