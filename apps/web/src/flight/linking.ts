import {
  LocalPdfChartMatcher,
  suggestedPdfChartCandidate,
  type Flight,
  type FlightPin,
  type PdfChartMatchCandidate,
  type PdfChartProcedure,
  type PinRef,
} from "@simplate/domain";

/**
 * Private procedure linking. The flight's open slots (a named procedure with no plate) stand in
 * for a catalog: the domain matcher compares an imported PDF's file name with them and may
 * suggest one. A suggestion is stored as a suggestion. Only the pilot's confirmation links a plate.
 *
 * File names are data. They are tokenised by the matcher and never interpreted.
 */

const APPROACH_IDENTIFIERS = new Set(["ILS", "RNP", "VOR", "NDB", "LOC", "RNAV", "DME", "TACAN", "GNSS", "GPS", "LDA", "SDF"]);
const RUNWAY = /^(0?[1-9]|[12][0-9]|3[0-6])[LRC]?$/;
const PROVIDER = "flight-slot";

/** A slot the pilot can still link: it has a label and no confirmed plate. */
export interface OpenSlot {
  ref: PinRef;
  pin: FlightPin;
}

export function openSlots(flight: Flight): OpenSlot[] {
  return (flight.pins ?? [])
    .filter((pin) => pin.linkState !== "linked")
    .map((pin) => ({ ref: { phase: pin.phase, slotLabel: pin.slotLabel }, pin }));
}

const tokens = (text: string): string[] => text.toUpperCase().split(/[^A-Z0-9]+/).filter((token) => token.length > 0);

function normalisedRunway(token: string | undefined): string | undefined {
  if (token === undefined || !RUNWAY.test(token)) return undefined;
  return token.length === 1 || /^[1-9][LRC]$/.test(token) ? `0${token}` : token;
}

/** Reads a label such as `ILS Z RWY 16R` or `SID OLSEN1 RWY 34L` into what the matcher compares. */
export function procedureOfLabel(label: string, phase: string): PdfChartProcedure | null {
  const parts = tokens(label);
  const rwyAt = parts.indexOf("RWY");
  const runway = normalisedRunway(rwyAt >= 0 ? parts[rwyAt + 1] : undefined);
  const procedure: PdfChartProcedure = { type: "approach" };
  if (parts.includes("SID")) procedure.type = "sid";
  else if (parts.includes("STAR")) procedure.type = "star";
  else if (!parts.some((part) => APPROACH_IDENTIFIERS.has(part)) && phase !== "approach") return null;

  if (procedure.type === "approach") {
    const at = parts.findIndex((part) => APPROACH_IDENTIFIERS.has(part));
    if (at >= 0) {
      procedure.identifier = parts[at] ?? "";
      const next = parts[at + 1];
      if (next !== undefined && /^[A-Z]$/.test(next)) procedure.variant = next;
    }
  } else {
    const name = parts.find((part) => part !== "SID" && part !== "STAR" && part !== "RWY" && part.length >= 3 && normalisedRunway(part) === undefined);
    if (name !== undefined) procedure.identifier = name;
  }
  if (runway !== undefined) procedure.runway = runway;
  return procedure;
}

/** The airport a slot belongs to. Departure-side phases use the departure airport. */
function airportOfPhase(flight: Flight, phase: string): string {
  return phase === "preflight" || phase === "taxi" || phase === "departure" ? flight.route.departure : flight.route.destination;
}

/** The edition marker in a file name (`2026A`, `2026-A`), or `unknown`. A private file has no catalog edition to compare. */
export function editionOfFilename(filename: string): string {
  const parts = tokens(filename);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] as string;
    if (/^20\d{2}[A-Z]$/.test(part)) return part;
    const next = parts[index + 1];
    if (/^20\d{2}$/.test(part) && next !== undefined && /^[A-Z]$/.test(next)) return `${part}${next}`;
  }
  return "unknown";
}

function slotKey(ref: PinRef): string {
  return JSON.stringify([ref.phase, ref.slotLabel]);
}

function candidateFor(flight: Flight, slot: OpenSlot, edition: string): PdfChartMatchCandidate {
  return {
    provider: PROVIDER,
    chartId: slotKey(slot.ref),
    airport: airportOfPhase(flight, slot.ref.phase),
    title: slot.ref.slotLabel,
    edition,
    procedure: procedureOfLabel(slot.ref.slotLabel, slot.ref.phase),
  };
}

function flightAirports(flight: Flight): string[] {
  return [flight.route.departure, flight.route.destination, ...(flight.route.alternates ?? [])];
}

/**
 * The one open slot the matcher supports for this file name, or null. Several matches, too little
 * evidence or no match all give null, and the pilot links by hand.
 */
export function suggestSlotForFilename(flight: Flight, filename: string, slots: readonly OpenSlot[] = openSlots(flight)): PinRef | null {
  if (slots.length === 0) return null;
  const edition = editionOfFilename(filename);
  const matcher = new LocalPdfChartMatcher(slots.map((slot) => candidateFor(flight, slot, edition)));
  const result = matcher.match({ filename, flightAirports: flightAirports(flight) });
  const candidate = suggestedPdfChartCandidate(result);
  if (candidate === null) return null;
  return slots.find((slot) => slotKey(slot.ref) === candidate.chartId)?.ref ?? null;
}

/** Whether the matcher supports this file name for this slot. Used to mark rows when the pilot searches. */
export function filenameSuggestsSlot(flight: Flight, ref: PinRef, filename: string): boolean {
  const slot = openSlots(flight).find((open) => slotKey(open.ref) === slotKey(ref));
  if (slot === undefined) return false;
  const found = suggestSlotForFilename(flight, filename, [slot]);
  return found !== null;
}
