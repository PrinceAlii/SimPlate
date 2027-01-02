import {
  chartSlotsForPhase,
  editFlightChoice,
  linkPin,
  parseAiracCycle,
  setFlightPhase,
  suggestPin,
  unlinkPin,
  type ChoiceKey,
  type Flight,
  type FlightPhase,
  type PinRef,
} from "@simplate/domain";
import { exportPln, importManual, importPln, importSimbriefOfp, type ImportIssue, type PlnExportResult } from "@simplate/importers";
import type { OpenPlate } from "./types";

/**
 * Flight logic the workspace calls. Phases, choices, pins and cycles go through `@simplate/domain`
 * and routes come from `@simplate/importers`. This file only adds what the web app needs on top:
 * the named slots a procedure choice creates, and the flight fields the domain package has no
 * function for (notes, open plate). Every function returns a new object.
 */

export interface ManualFlightInput {
  departure: string;
  destination: string;
  alternates: string[];
}

export interface EngineContext {
  id: string;
  now: string;
}

export type CreateResult =
  | { ok: true; flight: Flight; warnings: ImportIssue[] }
  | { ok: false; errors: ImportIssue[]; warnings: ImportIssue[] };

export type FlightFileKind = "simbrief" | "pln";

/** What the pilot typed or the device supplied for one choice edit. */
export interface ChoiceMeta {
  at: string;
  deviceId: string;
}

export type CycleName = "route" | "chart" | "simulator";

/** Phase whose chart strip shows the named slot for a procedure choice. Runways have no plate. */
const PROCEDURE_PHASE: Partial<Record<ChoiceKey, FlightPhase>> = {
  departureProcedure: "departure",
  arrivalProcedure: "arrival",
  approach: "approach",
};

const ICAO = /^[A-Z]{4}$/;

export function parseIcao(input: string): string | undefined {
  const code = input.trim().toUpperCase();
  return ICAO.test(code) ? code : undefined;
}

/** Splits a comma, space or semicolon separated list. Returns undefined if any entry is not an ICAO code. */
export function parseIcaoList(input: string): string[] | undefined {
  const parts = input.split(/[\s,;]+/).filter(Boolean);
  const codes: string[] = [];
  for (const part of parts) {
    const code = parseIcao(part);
    if (!code) return undefined;
    codes.push(code);
  }
  return codes;
}

/** A runway such as `34L`. `RWY 4` and `4` become `04`. Undefined when the text is not a runway. */
export function parseRunway(input: string): string | undefined {
  let text = input.trim().toUpperCase().replace(/^RWY\s*/, "");
  if (/^[1-9][LRC]?$/.test(text)) text = `0${text}`;
  return /^(0[1-9]|[12][0-9]|3[0-6])[LRC]?$/.test(text) ? text : undefined;
}

/** A four-digit AIRAC cycle such as `2613`, or undefined. */
export function parseCycle(input: string): string | undefined {
  const text = input.trim();
  return parseAiracCycle(text) === null ? undefined : text;
}

const MAX_CHOICE_CHARS = 64;

/** Procedure and approach names are free text. Control characters are dropped and the length is capped. */
export function cleanChoiceText(input: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const text = input.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim();
  if (text === "") return undefined;
  return Array.from(text).slice(0, MAX_CHOICE_CHARS).join("");
}

// ---------------------------------------------------------------------------------------------
// Creating and importing

function context(ctx: EngineContext) {
  return { flightId: ctx.id, importedAt: ctx.now };
}

export function createManual(input: ManualFlightInput, ctx: EngineContext): CreateResult {
  return importManual(input, context(ctx));
}

/** Imports the text of a SimBrief OFP (JSON or XML) or an MSFS .PLN. */
export function importFlightText(kind: FlightFileKind, text: string, ctx: EngineContext): CreateResult {
  return kind === "pln" ? importPln(text, context(ctx)) : importSimbriefOfp(text, context(ctx));
}

/** Chooses the parser from the file content. A `.pln` is AceXML, and an OFP is JSON or other XML. */
export function sniffFlightFile(text: string): FlightFileKind {
  return /<SimBase\.Document[\s>]/.test(text.slice(0, 4096)) ? "pln" : "simbrief";
}

export function exportFlightPln(flight: Flight): PlnExportResult {
  return exportPln(flight);
}

// ---------------------------------------------------------------------------------------------
// Phase, open plate, notes, cycles

export const setPhase = setFlightPhase;

export function openPlate(flight: Flight, plate: OpenPlate): Flight {
  return { ...flight, openPlate: { ...plate } };
}

export function setOpenPage(flight: Flight, page: number): Flight {
  if (!flight.openPlate || flight.openPlate.page === page) return flight;
  return { ...flight, openPlate: { ...flight.openPlate, page } };
}

export function setNotes(flight: Flight, notes: string): Flight {
  if ((flight.notes ?? "") === notes) return flight;
  const { notes: _dropped, ...rest } = flight;
  void _dropped;
  return notes === "" ? rest : { ...rest, notes };
}

/** Sets or clears one cycle. The caller checks the value with {@link parseCycle}. */
export function setCycle(flight: Flight, name: CycleName, value: string | undefined): Flight {
  const current = flight.cycles?.[name];
  if (current === value) return flight;
  const cycles = { ...flight.cycles };
  if (value === undefined) delete cycles[name];
  else cycles[name] = value;
  const { cycles: _dropped, ...rest } = flight;
  void _dropped;
  return Object.keys(cycles).length === 0 ? rest : { ...rest, cycles };
}

// ---------------------------------------------------------------------------------------------
// Choices and the slots they create

/**
 * A procedure or approach choice names a slot in the chart strip. The slot stays unlinked until
 * the pilot confirms a plate. When the choice changes, the old slot goes away unless a plate is
 * linked to it.
 */
function syncProcedureSlot(flight: Flight, key: ChoiceKey, previous: string | undefined): Flight {
  const phase = PROCEDURE_PHASE[key];
  const value = flight.choices?.[key]?.value;
  if (phase === undefined || value === undefined) return flight;
  let pins = flight.pins ?? [];
  if (previous !== undefined && previous !== value) {
    pins = pins.filter((pin) => !(pin.phase === phase && pin.slotLabel === previous && pin.linkState !== "linked"));
  }
  if (!pins.some((pin) => pin.phase === phase && pin.slotLabel === value)) {
    pins = [...pins, { phase, slotLabel: value, linkState: "unlinked" }];
  }
  return { ...flight, pins };
}

export type ChoiceChange = { ok: true; flight: Flight; changed: boolean } | { ok: false; error: "unknown_revision" | "empty_value" };

/** Sets a runway, procedure or approach. An edit that repeats the current value changes nothing. */
export function setChoice(flight: Flight, key: ChoiceKey, value: string, meta: ChoiceMeta): ChoiceChange {
  const previous = flight.choices?.[key]?.value;
  const { flight: next, result } = editFlightChoice(flight, key, { value, at: meta.at, deviceId: meta.deviceId });
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, flight: result.changed ? syncProcedureSlot(next, key, previous) : next, changed: result.changed };
}

/** Brings back the value of an earlier revision as a new revision. */
export function restoreChoice(flight: Flight, key: ChoiceKey, rev: number, meta: ChoiceMeta): ChoiceChange {
  const previous = flight.choices?.[key]?.value;
  const { flight: next, result } = editFlightChoice(flight, key, { value: "", at: meta.at, deviceId: meta.deviceId, restoreFromRev: rev });
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, flight: result.changed ? syncProcedureSlot(next, key, previous) : next, changed: result.changed };
}

// ---------------------------------------------------------------------------------------------
// Pins and slots

/** Pins a chart to a phase as a new slot named after the plate. Pinning it again changes nothing. */
export function pinChart(flight: Flight, pin: { phase: FlightPhase; chartId: string; slotLabel: string }): Flight {
  const pins = flight.pins ?? [];
  if (pins.some((p) => p.phase === pin.phase && p.chartId === pin.chartId && p.linkState === "linked")) return flight;
  return { ...flight, pins: [...pins, { phase: pin.phase, slotLabel: pin.slotLabel, chartId: pin.chartId, linkState: "linked" }] };
}

/**
 * Unpins a chart. A slot named by a procedure choice keeps its label and becomes unlinked. A slot
 * the pilot made by pinning a plate is removed.
 */
export function unpinChart(flight: Flight, phase: FlightPhase, chartId: string): Flight {
  const pin = (flight.pins ?? []).find((p) => p.phase === phase && p.chartId === chartId && p.linkState === "linked");
  if (pin === undefined) return flight;
  const named = (Object.keys(PROCEDURE_PHASE) as ChoiceKey[]).some(
    (key) => PROCEDURE_PHASE[key] === phase && flight.choices?.[key]?.value === pin.slotLabel,
  );
  if (named) return unlinkPin(flight, { phase, slotLabel: pin.slotLabel });
  return { ...flight, pins: (flight.pins ?? []).filter((p) => p !== pin) };
}

/** The chart strip slots for a phase, from the domain rules. */
export const slotsForPhase = chartSlotsForPhase;

/** Records a plate as the suggestion for a slot. Nothing is linked until {@link confirmSlot}. */
export function suggestSlot(flight: Flight, ref: PinRef, chartId: string): Flight {
  return suggestPin(flight, ref, [chartId]);
}

/** The pilot's confirmation: links the plate to the slot. */
export function confirmSlot(flight: Flight, ref: PinRef, chartId: string): Flight {
  return linkPin(flight, ref, chartId);
}

export interface FlightEngine {
  createManual: typeof createManual;
  importFlightText: typeof importFlightText;
  exportPln: typeof exportFlightPln;
  setPhase: typeof setPhase;
  openPlate: typeof openPlate;
  setOpenPage: typeof setOpenPage;
  setNotes: typeof setNotes;
  setCycle: typeof setCycle;
  setChoice: typeof setChoice;
  restoreChoice: typeof restoreChoice;
  pinChart: typeof pinChart;
  unpinChart: typeof unpinChart;
  suggestSlot: typeof suggestSlot;
  confirmSlot: typeof confirmSlot;
  slotsForPhase: typeof slotsForPhase;
}

export const flightEngine: FlightEngine = {
  createManual,
  importFlightText,
  exportPln: exportFlightPln,
  setPhase,
  openPlate,
  setOpenPage,
  setNotes,
  setCycle,
  setChoice,
  restoreChoice,
  pinChart,
  unpinChart,
  suggestSlot,
  confirmSlot,
  slotsForPhase,
};
