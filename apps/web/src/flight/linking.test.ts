import type { Flight } from "@simplate/domain";
import { describe, expect, it } from "vitest";
import { flightEngine as engine } from "./engine";
import { editionOfFilename, filenameSuggestsSlot, openSlots, procedureOfLabel, suggestSlotForFilename } from "./linking";

function flightWith(choices: [Parameters<typeof engine.setChoice>[1], string][]): Flight {
  const created = engine.createManual({ departure: "YSSY", destination: "YMML", alternates: ["YMAV"] }, { id: "flt_abcdef123456", now: "2027-01-01T00:00:00.000Z" });
  if (!created.ok) throw new Error("manual flight rejected");
  let flight = created.flight;
  for (const [key, value] of choices) {
    const result = engine.setChoice(flight, key, value, { at: "2027-01-01T00:01:00.000Z", deviceId: "web_device_one" });
    if (!result.ok) throw new Error("edit failed");
    flight = result.flight;
  }
  return flight;
}

const approach34L = { phase: "approach", slotLabel: "ILS RWY 34L" };

describe("reading a slot label", () => {
  it("reads approach, variant and runway", () => {
    expect(procedureOfLabel("ILS Z RWY 16R", "approach")).toEqual({ type: "approach", identifier: "ILS", variant: "Z", runway: "16R" });
    expect(procedureOfLabel("ILS RWY 34L", "approach")).toEqual({ type: "approach", identifier: "ILS", runway: "34L" });
  });
  it("reads a SID or STAR name", () => {
    expect(procedureOfLabel("SID OLSEN1 RWY 34L", "departure")).toEqual({ type: "sid", identifier: "OLSEN1", runway: "34L" });
    expect(procedureOfLabel("STAR RIVET2", "arrival")).toEqual({ type: "star", identifier: "RIVET2" });
  });
  it("gives no procedure for a label it cannot read outside the approach phase", () => {
    expect(procedureOfLabel("Airport diagram", "preflight")).toBeNull();
  });
  it("finds an edition marker in a file name", () => {
    expect(editionOfFilename("yssy-ils-rwy-34l-2026-A.pdf")).toBe("2026A");
    expect(editionOfFilename("ILS 34L 2026B.pdf")).toBe("2026B");
    expect(editionOfFilename("ILS RWY 34L.pdf")).toBe("unknown");
  });
});

describe("suggesting a slot for an imported file", () => {
  const flight = flightWith([["approach", "ILS RWY 34L"]]);

  it("suggests the slot when the file name names the same approach and runway", () => {
    expect(suggestSlotForFilename(flight, "ILS RWY 34L synthetic.pdf")).toEqual(approach34L);
    expect(suggestSlotForFilename(flight, "ymml-ils-rwy-34l-2026-A.pdf")).toEqual(approach34L);
  });

  it("does not suggest a plate for another airport, even with the same approach", () => {
    expect(suggestSlotForFilename(flight, "yssy-ils-rwy-34l-2026-A.pdf")).toBeNull();
  });

  it("does not suggest a different runway", () => {
    expect(suggestSlotForFilename(flight, "ILS RWY 16R.pdf")).toBeNull();
  });

  it("does not suggest when the name gives no evidence beyond the airport", () => {
    expect(suggestSlotForFilename(flight, "chart.pdf")).toBeNull();
    expect(suggestSlotForFilename(flight, "YMML.pdf")).toBeNull();
  });

  it("does not pick between two matching slots", () => {
    const two = flightWith([["approach", "ILS RWY 34L"], ["arrivalProcedure", "STAR RIVET2"]]);
    expect(suggestSlotForFilename(two, "ILS RIVET2.pdf")).toBeNull();
    const twoIls = engine.confirmSlot(two, { phase: "arrival", slotLabel: "STAR RIVET2" }, "pdf_aaaaaa");
    // A linked slot is no longer a candidate.
    expect(openSlots(twoIls)).toHaveLength(1);
  });

  it("treats a file name as data", () => {
    expect(suggestSlotForFilename(flight, '<img src=x onerror=alert(1)> ILS RWY 34L.pdf')).toEqual(approach34L);
  });

  it("marks a library row for a chosen slot", () => {
    expect(filenameSuggestsSlot(flight, approach34L, "ILS RWY 34L.pdf")).toBe(true);
    expect(filenameSuggestsSlot(flight, approach34L, "RNAV RWY 16R.pdf")).toBe(false);
    expect(filenameSuggestsSlot(flight, { phase: "approach", slotLabel: "Missing" }, "ILS RWY 34L.pdf")).toBe(false);
  });

  it("returns null with no open slot", () => {
    expect(suggestSlotForFilename(flightWith([]), "ILS RWY 34L.pdf")).toBeNull();
  });
});
