import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compareFlightCycles, type Flight } from "@simplate/domain";
import { describe, expect, it } from "vitest";
import { cleanChoiceText, flightEngine as engine, parseCycle, parseIcao, parseIcaoList, parseRunway, sniffFlightFile } from "./engine";
import { exportErrorMessage, importErrorMessage, importWarningMessage } from "./importErrors";

const ctx = { id: "flt_abcdef123456", now: "2027-01-01T00:00:00.000Z" };
const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../packages/importers/fixtures/${name}`, import.meta.url)), "utf8");
const meta = (at: string) => ({ at, deviceId: "web_device_one" });

function manual(alternates: string[] = ["YMAV", "YMAV", "YSCB"]): Flight {
  const result = engine.createManual({ departure: "YSSY", destination: "YMML", alternates }, ctx);
  if (!result.ok) throw new Error("manual flight rejected");
  return result.flight;
}

describe("flight engine over the domain package", () => {
  const flight = manual();

  it("creates a manual flight in the contract shape", () => {
    expect(flight).toMatchObject({ schemaVersion: "1.0", flightId: ctx.id, phase: "preflight", title: "YSSY to YMML" });
    expect(flight.route).toMatchObject({ source: "manual", departure: "YSSY", destination: "YMML", alternates: ["YMAV", "YSCB"] });
  });

  it("rejects a manual flight the importer refuses", () => {
    const result = engine.createManual({ departure: "YS", destination: "YMML", alternates: [] }, ctx);
    expect(result.ok).toBe(false);
  });

  it("keeps the open plate when the phase changes", () => {
    const open = engine.openPlate(flight, { chartId: "pdf_aaaaaa", assetSha256: "a".repeat(64), page: 2 });
    const next = engine.setPhase(open, "approach");
    expect(next.phase).toBe("approach");
    expect(next.openPlate).toEqual({ chartId: "pdf_aaaaaa", assetSha256: "a".repeat(64), page: 2 });
  });

  it("pins once per phase and unpins a slot the pilot made", () => {
    const pin = { phase: "approach" as const, chartId: "pdf_aaaaaa", slotLabel: "ILS RWY 34L" };
    const once = engine.pinChart(flight, pin);
    expect(engine.pinChart(once, pin)).toBe(once);
    expect(once.pins).toEqual([{ phase: "approach", slotLabel: "ILS RWY 34L", chartId: "pdf_aaaaaa", linkState: "linked" }]);
    const other = engine.pinChart(once, { ...pin, phase: "arrival" });
    expect(other.pins).toHaveLength(2);
    expect(engine.unpinChart(other, "approach", "pdf_aaaaaa").pins).toHaveLength(1);
  });

  it("ignores a page change with no open plate", () => {
    expect(engine.setOpenPage(flight, 3)).toBe(flight);
  });

  it("stores notes and clears them", () => {
    const noted = engine.setNotes(flight, "Hold short of 16R");
    expect(noted.notes).toBe("Hold short of 16R");
    expect(engine.setNotes(noted, "Hold short of 16R")).toBe(noted);
    expect(engine.setNotes(noted, "")).not.toHaveProperty("notes");
  });
});

describe("runway and procedure choices", () => {
  it("records revisions and keeps the earlier value in history", () => {
    let f = manual();
    const first = engine.setChoice(f, "departureRunway", "16R", meta("2027-01-01T00:01:00.000Z"));
    expect(first.ok && first.flight.choices?.departureRunway).toMatchObject({ value: "16R", rev: 1, deviceId: "web_device_one" });
    if (!first.ok) throw new Error("edit failed");
    f = first.flight;
    const second = engine.setChoice(f, "departureRunway", "34L", meta("2027-01-01T00:02:00.000Z"));
    if (!second.ok) throw new Error("edit failed");
    expect(second.flight.choices?.departureRunway).toMatchObject({ value: "34L", rev: 2 });
    expect(second.flight.choices?.departureRunway?.history).toEqual([{ value: "16R", rev: 1, at: "2027-01-01T00:01:00.000Z" }]);
  });

  it("changes nothing when the value is already current", () => {
    const set = engine.setChoice(manual(), "arrivalRunway", "16R", meta("2027-01-01T00:01:00.000Z"));
    if (!set.ok) throw new Error("edit failed");
    const again = engine.setChoice(set.flight, "arrivalRunway", "16R", meta("2027-01-01T00:05:00.000Z"));
    expect(again.ok && again.changed).toBe(false);
    expect(again.ok && again.flight).toBe(set.flight);
  });

  it("restores an earlier revision as a new revision", () => {
    let f = manual();
    for (const [value, minute] of [["16R", "01"], ["34L", "02"]] as const) {
      const r = engine.setChoice(f, "departureRunway", value, meta(`2027-01-01T00:${minute}:00.000Z`));
      if (!r.ok) throw new Error("edit failed");
      f = r.flight;
    }
    const restored = engine.restoreChoice(f, "departureRunway", 1, meta("2027-01-01T00:03:00.000Z"));
    if (!restored.ok) throw new Error("restore failed");
    expect(restored.flight.choices?.departureRunway).toMatchObject({ value: "16R", rev: 3 });
    expect(restored.flight.choices?.departureRunway?.history?.at(-1)).toMatchObject({ value: "16R", rev: 3, restoredFromRev: 1 });
    expect(engine.restoreChoice(f, "departureRunway", 99, meta("2027-01-01T00:03:00.000Z"))).toEqual({ ok: false, error: "unknown_revision" });
  });

  it("names a slot in the matching phase for a procedure or approach and leaves runways alone", () => {
    let f = manual();
    const steps: [Parameters<typeof engine.setChoice>[1], string][] = [["approach", "ILS RWY 34L"], ["departureProcedure", "SID OLSEN1"], ["departureRunway", "34L"]];
    for (const [key, value] of steps) {
      const r = engine.setChoice(f, key, value, meta("2027-01-01T00:01:00.000Z"));
      if (!r.ok) throw new Error("edit failed");
      f = r.flight;
    }
    expect(f.pins).toEqual([
      { phase: "approach", slotLabel: "ILS RWY 34L", linkState: "unlinked" },
      { phase: "departure", slotLabel: "SID OLSEN1", linkState: "unlinked" },
    ]);
    expect(engine.slotsForPhase(f, "approach")).toMatchObject([{ slotLabel: "ILS RWY 34L", state: "unlinked", actions: ["find", "import"] }]);
  });

  it("drops the old unlinked slot when the approach changes and keeps a linked one", () => {
    let f = manual();
    const set = (value: string, minute: string) => {
      const r = engine.setChoice(f, "approach", value, meta(`2027-01-01T00:${minute}:00.000Z`));
      if (!r.ok) throw new Error("edit failed");
      f = r.flight;
    };
    set("ILS RWY 34L", "01");
    set("RNAV RWY 16R", "02");
    expect(f.pins?.map((p) => p.slotLabel)).toEqual(["RNAV RWY 16R"]);
    f = engine.confirmSlot(f, { phase: "approach", slotLabel: "RNAV RWY 16R" }, "pdf_aaaaaa");
    set("ILS RWY 34L", "03");
    expect(f.pins?.map((p) => `${p.slotLabel}:${p.linkState}`)).toEqual(["RNAV RWY 16R:linked", "ILS RWY 34L:unlinked"]);
  });

  it("unpinning a plate from a procedure slot keeps the slot and its label", () => {
    let f = manual();
    const r = engine.setChoice(f, "approach", "ILS RWY 34L", meta("2027-01-01T00:01:00.000Z"));
    if (!r.ok) throw new Error("edit failed");
    f = engine.confirmSlot(r.flight, { phase: "approach", slotLabel: "ILS RWY 34L" }, "pdf_aaaaaa");
    const unpinned = engine.unpinChart(f, "approach", "pdf_aaaaaa");
    expect(unpinned.pins).toEqual([{ phase: "approach", slotLabel: "ILS RWY 34L", linkState: "unlinked" }]);
  });
});

describe("suggestions and confirmation", () => {
  it("a suggestion is not a link until the pilot confirms", () => {
    let f = manual();
    const r = engine.setChoice(f, "approach", "ILS RWY 34L", meta("2027-01-01T00:01:00.000Z"));
    if (!r.ok) throw new Error("edit failed");
    f = engine.suggestSlot(r.flight, { phase: "approach", slotLabel: "ILS RWY 34L" }, "pdf_aaaaaa");
    const [slot] = engine.slotsForPhase(f, "approach");
    expect(slot).toMatchObject({ state: "suggested", suggestedChartIds: ["pdf_aaaaaa"], actions: ["confirm_suggestion", "find", "import"] });
    expect(slot).not.toHaveProperty("chartId");
    const confirmed = engine.confirmSlot(f, { phase: "approach", slotLabel: "ILS RWY 34L" }, "pdf_aaaaaa");
    expect(engine.slotsForPhase(confirmed, "approach")[0]).toMatchObject({ state: "linked", chartId: "pdf_aaaaaa", slotLabel: "ILS RWY 34L" });
  });
});

describe("cycles", () => {
  it("shows a mismatch between route and chart cycles and none when they agree", () => {
    const f = manual();
    const routeOnly = engine.setCycle(f, "route", "2613");
    expect(compareFlightCycles(routeOnly).mismatch).toBe(false);
    const differing = engine.setCycle(routeOnly, "chart", "2612");
    const comparison = compareFlightCycles(differing);
    expect(comparison.mismatch).toBe(true);
    expect(comparison.pairs[0]).toEqual({ a: "route", b: "chart", relation: "newer" });
    expect(compareFlightCycles(engine.setCycle(differing, "chart", "2613")).mismatch).toBe(false);
  });

  it("clears a cycle and the empty cycles object", () => {
    const f = engine.setCycle(manual(), "chart", "2613");
    const cleared = engine.setCycle(f, "chart", undefined);
    expect(cleared).not.toHaveProperty("cycles");
  });

  it("accepts only AIRAC identifiers", () => {
    expect(parseCycle(" 2613 ")).toBe("2613");
    expect(parseCycle("2615")).toBeUndefined();
    expect(parseCycle("26")).toBeUndefined();
  });
});

describe("file import and export", () => {
  it("imports a SimBrief OFP in JSON and XML with the route cycle", () => {
    for (const name of ["simbrief-ofp.synthetic.json", "simbrief-ofp.synthetic.xml"]) {
      const text = fixture(name);
      expect(sniffFlightFile(text)).toBe("simbrief");
      const result = engine.importFlightText(sniffFlightFile(text), text, ctx);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.flight.route.source).toBe("simbrief");
      expect(result.flight.route.airacCycle).toMatch(/^[0-9]{4}$/);
      expect(result.flight.cycles?.route).toBe(result.flight.route.airacCycle);
    }
  });

  it("imports a PLN, then exports it with the same endpoints", () => {
    const text = fixture("route-ymml-yscb.synthetic.pln");
    expect(sniffFlightFile(text)).toBe("pln");
    const result = engine.importFlightText("pln", text, ctx);
    if (!result.ok) throw new Error("import failed");
    expect(result.flight.route).toMatchObject({ source: "pln", departure: "YMML", destination: "YSCB" });
    const out = engine.exportPln(result.flight);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.pln).toContain("<DepartureID>YMML</DepartureID>");
    const again = engine.importFlightText("pln", out.pln, ctx);
    expect(again.ok && again.flight.route.waypoints?.length).toBe(result.flight.route.waypoints?.length);
  });

  it("cannot export a manual route that has no airport positions", () => {
    const out = engine.exportPln(manual());
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(exportErrorMessage(out.errors)).toBe("YSSY has no position in this route, so the plan cannot be exported.");
  });

  it("maps importer failures to authored text without echoing the file", () => {
    const result = engine.importFlightText("simbrief", "<html><script>alert(1)</script></html>", ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const message = importErrorMessage(result.errors);
    expect(message).toBe("SimPlate cannot read this file as a SimBrief OFP or an MSFS flight plan.");
    expect(message).not.toContain("script");
    expect(importErrorMessage([{ code: "departure_invalid", detail: "<b>x</b>" }])).toBe("The file has no valid departure airport.");
  });

  it("summarises what an import skipped", () => {
    expect(importWarningMessage([])).toBeUndefined();
    expect(importWarningMessage([{ code: "waypoint_skipped" }, { code: "waypoint_skipped" }, { code: "cycle_missing" }])).toBe("Skipped waypoints: 2. The file has no route cycle.");
  });
});

describe("input parsing", () => {
  it("accepts four-letter ICAO codes in any case", () => {
    expect(parseIcao(" yssy ")).toBe("YSSY");
    expect(parseIcao("YSS")).toBeUndefined();
    expect(parseIcao("YS5Y")).toBeUndefined();
  });
  it("splits lists and rejects any bad entry", () => {
    expect(parseIcaoList("ymav, YSCB  YMEN")).toEqual(["YMAV", "YSCB", "YMEN"]);
    expect(parseIcaoList("")).toEqual([]);
    expect(parseIcaoList("YMAV, 12")).toBeUndefined();
  });
  it("normalises runways", () => {
    expect(parseRunway("34l")).toBe("34L");
    expect(parseRunway("RWY 4")).toBe("04");
    expect(parseRunway("37")).toBeUndefined();
    expect(parseRunway("34X")).toBeUndefined();
  });
  it("cleans procedure text", () => {
    expect(cleanChoiceText("  ILS\u0000  RWY 34L ")).toBe("ILS RWY 34L");
    expect(cleanChoiceText("   ")).toBeUndefined();
    expect(Array.from(cleanChoiceText("x".repeat(100)) ?? "").length).toBe(64);
  });
});
