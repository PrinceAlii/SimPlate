import { describe, expect, it } from "vitest";
import {
  CHOICE_KEYS,
  FLIGHT_PHASES,
  airacCycleOfDate,
  applyChoiceEdit,
  applyChoiceEdits,
  chartSlotsForPhase,
  compareAiracCycles,
  compareFlightCycles,
  editFlightChoice,
  isFlightPhase,
  linkPin,
  parseAiracCycle,
  setFlightPhase,
  suggestPin,
  unlinkPin,
  type ChartSlot,
  type ChoiceEdit,
  type CycleRelation,
  type Flight,
  type FlightCycles,
  type PinRef,
  type RevisionedChoice,
} from "../src/index";
import { validate } from "../../contracts-ts/src/index";
import { CONTRACTS_DIR, isRecord } from "./contractDerived";
import { readVectors } from "./vectors";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

interface Fixture {
  flight: Flight;
  choiceVectors: { id: string; initial: RevisionedChoice | null; edits: ChoiceEdit[]; expected: { choice: RevisionedChoice | null; changed: boolean; rejected: unknown[] } }[];
  phaseVectors: { id: string; phase: Flight["phase"]; expected: { phase: string; slots: ChartSlot[] } }[];
  pinVectors: { id: string; steps: { type: "suggest" | "link" | "unlink"; ref: PinRef; chartIds?: string[]; chartId?: string }[]; expectedSlots: Record<string, ChartSlot[]> }[];
  cycleVectors: { id: string; cycles: FlightCycles; routeAiracCycle?: string; expected: { pairs: { a: string; b: string; relation: CycleRelation }[]; mismatch: boolean } }[];
  airacDateVectors: { date: string; cycle: string | null }[];
}
const fixture = readVectors<Fixture>("flight/flight-vectors.synthetic.json");

describe("flight model (golden vectors)", () => {
  it("uses a flight document that satisfies the flight schema", () => {
    expect(validate("flight", fixture.flight)).toEqual({ ok: true });
  });

  for (const vector of fixture.choiceVectors) {
    it(`choice ${vector.id}`, () => {
      const result = applyChoiceEdits(vector.initial ?? undefined, vector.edits);
      expect({ choice: result.choice ?? null, changed: result.changed, rejected: result.rejected }).toEqual(vector.expected);
      if (result.choice !== undefined) {
        const document = { ...fixture.flight, choices: { departureRunway: result.choice } };
        expect(validate("flight", document), "choice must satisfy the flight schema").toEqual({ ok: true });
      }
    });
  }

  for (const vector of fixture.phaseVectors) {
    it(`phase ${vector.id}`, () => {
      const before = structuredCloneJson(fixture.flight);
      const next = setFlightPhase(fixture.flight, vector.phase);
      expect(next.phase).toBe(vector.expected.phase);
      expect(next.openPlate, "open plate is untouched").toEqual(before.openPlate);
      expect(next.pins, "pins are untouched").toEqual(before.pins);
      expect(chartSlotsForPhase(next)).toEqual(vector.expected.slots);
      expect(fixture.flight, "input flight is not mutated").toEqual(before);
    });
  }

  for (const vector of fixture.pinVectors) {
    it(`pins ${vector.id}`, () => {
      let flight = fixture.flight;
      for (const step of vector.steps) {
        if (step.type === "suggest") flight = suggestPin(flight, step.ref, step.chartIds ?? []);
        else if (step.type === "link") flight = linkPin(flight, step.ref, step.chartId ?? "");
        else flight = unlinkPin(flight, step.ref);
      }
      for (const [phase, slots] of Object.entries(vector.expectedSlots)) expect(chartSlotsForPhase(flight, phase)).toEqual(slots);
      expect(validate("flight", flight), "pins must satisfy the flight schema").toEqual({ ok: true });
    });
  }

  for (const vector of fixture.cycleVectors) {
    it(`cycles ${vector.id}`, () => {
      const route = vector.routeAiracCycle === undefined ? fixture.flight.route : { ...fixture.flight.route, airacCycle: vector.routeAiracCycle };
      const comparison = compareFlightCycles({ ...fixture.flight, route, cycles: vector.cycles });
      expect({ pairs: comparison.pairs, mismatch: comparison.mismatch }).toEqual(vector.expected);
    });
  }

  it("maps dates to AIRAC cycles", () => {
    for (const { date, cycle } of fixture.airacDateVectors) expect(airacCycleOfDate(date), date).toBe(cycle);
  });
});

describe("flight model (unit)", () => {
  it("matches every phase and choice key in the flight schema", () => {
    const schema = JSON.parse(readFileSync(join(CONTRACTS_DIR, "schemas/flight.schema.json"), "utf8")) as Record<string, unknown>;
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const phase = properties["phase"];
    const choices = properties["choices"];
    expect([...FLIGHT_PHASES]).toEqual(isRecord(phase) ? phase["enum"] : null);
    expect([...CHOICE_KEYS]).toEqual(isRecord(choices) && isRecord(choices["properties"]) ? Object.keys(choices["properties"]) : null);
  });

  it("validates every golden flight and keeps them valid after choice edits", () => {
    const dir = join(CONTRACTS_DIR, "golden/flight/valid");
    for (const file of readdirSync(dir)) {
      const flight = JSON.parse(readFileSync(join(dir, file), "utf8")) as Flight;
      const { flight: edited } = editFlightChoice(flight, "arrivalRunway", { value: "16R", at: "2026-12-30T01:00:00Z", deviceId: "dev_000001" });
      expect(validate("flight", edited), file).toEqual({ ok: true });
      expect(validate("flight", setFlightPhase(flight, "approach")), file).toEqual({ ok: true });
    }
  });

  it("recognises phase names", () => {
    expect(isFlightPhase("approach")).toBe(true);
    for (const value of ["Approach", "", "cruise", null, 3, undefined]) expect(isFlightPhase(value)).toBe(false);
  });

  it("does not change the flight when an edit changes nothing", () => {
    const flight: Flight = { ...fixture.flight, choices: { departureRunway: { value: "34L", rev: 1, at: "2026-12-30T00:05:00Z" } } };
    const same = editFlightChoice(flight, "departureRunway", { value: "34L", at: "2026-12-30T00:06:00Z" });
    expect(same.flight).toBe(flight);
    const changed = editFlightChoice(flight, "departureRunway", { value: "16R", at: "2026-12-30T00:06:00Z" });
    expect(changed.flight).not.toBe(flight);
    expect(flight.choices?.departureRunway?.rev, "input is not mutated").toBe(1);
    expect(flight.choices?.departureRunway?.history).toBeUndefined();
  });

  it("keeps history ascending with unique revisions across many edits and restores", () => {
    let choice: RevisionedChoice | undefined;
    const values = ["34L", "16R", "34R", "16L", "34L", "16R"];
    values.forEach((value, index) => {
      const result = applyChoiceEdit(choice, { value, at: `2026-12-30T00:${String(10 + index)}:00Z`, deviceId: "dev_000001" });
      if (!result.ok) throw new Error(result.error);
      choice = result.choice;
    });
    const restore = applyChoiceEdit(choice, { value: "", at: "2026-12-30T00:30:00Z", restoreFromRev: 3 });
    if (!restore.ok) throw new Error(restore.error);
    const later = applyChoiceEdit(restore.choice, { value: "16L", at: "2026-12-30T00:31:00Z" });
    if (!later.ok) throw new Error(later.error);
    const revs = (later.choice.history ?? []).map((entry) => entry.rev);
    expect(revs).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(later.choice.rev).toBe(8);
    expect(later.choice.history?.find((entry) => entry.rev === 7)?.restoredFromRev).toBe(3);
    expect(later.choice.history?.find((entry) => entry.rev === 7)?.value).toBe("34R");
  });

  it("parses and compares AIRAC identifiers", () => {
    expect(parseAiracCycle("2613")).toEqual([26, 13]);
    expect(parseAiracCycle("2014")).toEqual([20, 14]);
    for (const text of ["2600", "2615", "26-13", "261", "26130", "abcd", "2026-A", ""]) expect(parseAiracCycle(text), text).toBeNull();
    expect(compareAiracCycles("2613", "2613")).toBe("same");
    expect(compareAiracCycles("2701", "2613")).toBe("newer");
    expect(compareAiracCycles("2613", "2701")).toBe("older");
    expect(compareAiracCycles(undefined, "2613")).toBe("unknown");
  });
});

/** JSON round trip, so the test does not depend on structuredClone being present. */
function structuredCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
