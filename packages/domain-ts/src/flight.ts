/**
 * Flight model rules (R6, task 3.1): phases, revisioned choices with history, cycle comparison
 * and chart-strip slots. The data shape is `contracts/schemas/flight.schema.json`. Functions
 * return new objects and never change their input. Shared golden vectors are in
 * `contracts/testdata/flight`. SimPlateCore must produce the same results.
 *
 * Nothing here is user-facing text. Callers map states and actions to authored strings.
 */

export const FLIGHT_SCHEMA_VERSION = "1.0";

// ---------------------------------------------------------------------------------------------
// Phases

export const FLIGHT_PHASES = ["preflight", "taxi", "departure", "enroute", "arrival", "approach", "landing", "parking"] as const;
export type FlightPhase = (typeof FLIGHT_PHASES)[number];

export const isFlightPhase = (value: unknown): value is FlightPhase =>
  typeof value === "string" && (FLIGHT_PHASES as readonly string[]).includes(value);

// ---------------------------------------------------------------------------------------------
// Flight shape (the parts these rules read and write)

export const CHOICE_KEYS = ["departureRunway", "departureProcedure", "arrivalRunway", "arrivalProcedure", "approach"] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];

export interface ChoiceHistoryEntry {
  value: string;
  rev: number;
  at: string;
  /** Set on the record of a restore: the revision whose value was brought back. */
  restoredFromRev?: number;
}

export interface RevisionedChoice {
  value: string;
  rev: number;
  deviceId?: string;
  at: string;
  /** Ascending by `rev`. */
  history?: ChoiceHistoryEntry[];
}

export type PinLinkState = "linked" | "unlinked" | "suggested";

export interface FlightPin {
  phase: string;
  slotLabel: string;
  chartId?: string;
  linkState: PinLinkState;
  suggestedChartIds?: string[];
}

export interface OpenPlate {
  chartId: string;
  assetSha256?: string;
  page: number;
}

export interface FlightCycles {
  route?: string;
  chart?: string;
  simulator?: string;
}

export interface Flight {
  schemaVersion: string;
  flightId: string;
  title?: string;
  route: { source: "simbrief" | "pln" | "manual" | "pack"; importedAt?: string; airacCycle?: string; departure: string; destination: string; alternates?: string[]; waypoints?: { ident: string; lat: number; lon: number }[] };
  cycles?: FlightCycles;
  phase: FlightPhase;
  choices?: Partial<Record<ChoiceKey, RevisionedChoice>>;
  pins?: FlightPin[];
  notes?: string;
  openPlate?: OpenPlate;
}

// ---------------------------------------------------------------------------------------------
// Revisioned choices

/** A runway, procedure or approach selection made on one device. */
export interface ChoiceEdit {
  value: string;
  at: string;
  deviceId?: string;
  /** Restore the value of this earlier revision instead of setting `value`. Recorded as a new revision. */
  restoreFromRev?: number;
}

export type ChoiceEditResult =
  | { ok: true; choice: RevisionedChoice; changed: boolean }
  | { ok: false; error: "unknown_revision" | "empty_value" };

/** The first revision number of a choice. */
export const FIRST_CHOICE_REV = 1;

/**
 * Applies one edit. Edits arrive in revision order (on the local device, or server order after
 * sync), so the latest applied edit wins. The superseded value moves to `history`, and the edit
 * becomes revision `rev + 1`. The contract's history item has no device, so it is not recorded there.
 *
 * - An edit whose value is already current changes nothing and takes no revision.
 * - An edit that repeats a recorded revision (same value, same `at`) is a retried edit. It changes
 *   nothing, even after later edits.
 * - A restore takes the value of a revision that is in `history`. It adds a history record with
 *   `restoredFromRev` for the new revision, so a later edit does not add that revision a second time.
 */
export function applyChoiceEdit(current: RevisionedChoice | undefined, edit: ChoiceEdit): ChoiceEditResult {
  let value = edit.value;
  let restoredFromRev: number | undefined;
  if (edit.restoreFromRev !== undefined) {
    const source = current?.history?.find((entry) => entry.rev === edit.restoreFromRev);
    if (source === undefined) return { ok: false, error: "unknown_revision" };
    value = source.value;
    restoredFromRev = source.rev;
  }
  if (value.length === 0) return { ok: false, error: "empty_value" };

  if (current === undefined) {
    const first: RevisionedChoice = { value, rev: FIRST_CHOICE_REV, at: edit.at };
    if (edit.deviceId !== undefined) first.deviceId = edit.deviceId;
    return { ok: true, choice: first, changed: true };
  }
  if (current.value === value) return { ok: true, choice: current, changed: false };
  if (current.history?.some((entry) => entry.value === value && entry.at === edit.at) === true) {
    return { ok: true, choice: current, changed: false };
  }

  const history = [...(current.history ?? [])];
  if (!history.some((entry) => entry.rev === current.rev)) {
    history.push({ value: current.value, rev: current.rev, at: current.at });
  }
  const rev = current.rev + 1;
  if (restoredFromRev !== undefined) history.push({ value, rev, at: edit.at, restoredFromRev });
  history.sort((a, b) => a.rev - b.rev);
  const next: RevisionedChoice = { value, rev, at: edit.at, history };
  if (edit.deviceId !== undefined) next.deviceId = edit.deviceId;
  return { ok: true, choice: next, changed: true };
}

export interface ChoiceEditsResult {
  /** `undefined` only when there was no choice and no edit could be applied. */
  choice: RevisionedChoice | undefined;
  changed: boolean;
  /** Edits that could not be applied, by position. They do not stop later edits. */
  rejected: { index: number; error: "unknown_revision" | "empty_value" }[];
}

/** Applies edits in the given order, for example the server revision order of synced edits. */
export function applyChoiceEdits(current: RevisionedChoice | undefined, edits: readonly ChoiceEdit[]): ChoiceEditsResult {
  let choice = current;
  let changed = false;
  const rejected: ChoiceEditsResult["rejected"] = [];
  edits.forEach((edit, index) => {
    const result = applyChoiceEdit(choice, edit);
    if (!result.ok) {
      rejected.push({ index, error: result.error });
      return;
    }
    choice = result.choice;
    changed = changed || result.changed;
  });
  return { choice, changed, rejected };
}

/** Sets or restores one choice on a flight. The flight is unchanged when the edit changes nothing. */
export function editFlightChoice(flight: Flight, key: ChoiceKey, edit: ChoiceEdit): { flight: Flight; result: ChoiceEditResult } {
  const result = applyChoiceEdit(flight.choices?.[key], edit);
  if (!result.ok || !result.changed) return { flight, result };
  return { flight: { ...flight, choices: { ...flight.choices, [key]: result.choice } }, result };
}

// ---------------------------------------------------------------------------------------------
// Phase and chart strip

/** Changes the phase. The open plate, its page and every pin stay as they are. */
export function setFlightPhase(flight: Flight, phase: FlightPhase): Flight {
  return flight.phase === phase ? flight : { ...flight, phase };
}

/** Actions the chart strip offers for a slot. Callers map them to authored labels. */
export type ChartSlotAction = "open" | "confirm_suggestion" | "find" | "import";

export interface ChartSlot {
  phase: string;
  /** The label the pilot saw on import. It does not change when a plate is linked. */
  slotLabel: string;
  state: PinLinkState;
  chartId?: string;
  suggestedChartIds: string[];
  actions: ChartSlotAction[];
}

/** The chart strip for a phase, in pin order. Unlinked and suggested slots stay listed. */
export function chartSlotsForPhase(flight: Flight, phase: string = flight.phase): ChartSlot[] {
  return (flight.pins ?? []).filter((pin) => pin.phase === phase).map((pin) => {
    const suggested = [...(pin.suggestedChartIds ?? [])];
    // A link without its chart id, or a suggestion without candidates, is not usable. Show it as unlinked.
    let state: PinLinkState = pin.linkState;
    if (state === "linked" && pin.chartId === undefined) state = "unlinked";
    if (state === "suggested" && suggested.length === 0) state = "unlinked";
    const actions: ChartSlotAction[] = state === "linked"
      ? ["open"]
      : state === "suggested"
        ? ["confirm_suggestion", "find", "import"]
        : ["find", "import"];
    const slot: ChartSlot = { phase: pin.phase, slotLabel: pin.slotLabel, state, suggestedChartIds: suggested, actions };
    if (state === "linked" && pin.chartId !== undefined) slot.chartId = pin.chartId;
    return slot;
  });
}

export interface PinRef {
  phase: string;
  slotLabel: string;
}

function replacePin(flight: Flight, ref: PinRef, change: (pin: FlightPin) => FlightPin): Flight {
  const pins = flight.pins ?? [];
  const index = pins.findIndex((pin) => pin.phase === ref.phase && pin.slotLabel === ref.slotLabel);
  const found = pins[index];
  if (index < 0 || found === undefined) return flight;
  const next = [...pins];
  next[index] = change(found);
  return { ...flight, pins: next };
}

/** Records candidate charts for a slot. Nothing is linked until the pilot confirms with {@link linkPin}. */
export function suggestPin(flight: Flight, ref: PinRef, chartIds: readonly string[]): Flight {
  return replacePin(flight, ref, (pin) => {
    if (pin.linkState === "linked") return pin;
    const { chartId: _dropped, ...rest } = pin;
    void _dropped;
    return chartIds.length === 0
      ? { ...rest, linkState: "unlinked", suggestedChartIds: [] }
      : { ...rest, linkState: "suggested", suggestedChartIds: [...chartIds] };
  });
}

/** The pilot's confirmation. Only this links a plate to a slot. The slot keeps its label. */
export function linkPin(flight: Flight, ref: PinRef, chartId: string): Flight {
  return replacePin(flight, ref, (pin) => {
    const { suggestedChartIds: _dropped, ...rest } = pin;
    void _dropped;
    return { ...rest, chartId, linkState: "linked" };
  });
}

export function unlinkPin(flight: Flight, ref: PinRef): Flight {
  return replacePin(flight, ref, (pin) => {
    const { chartId: _chart, suggestedChartIds: _suggested, ...rest } = pin;
    void _chart;
    void _suggested;
    return { ...rest, linkState: "unlinked" };
  });
}

// ---------------------------------------------------------------------------------------------
// Cycles

export const CYCLE_NAMES = ["route", "chart", "simulator"] as const;
export type CycleName = (typeof CYCLE_NAMES)[number];

/** `a` compared with `b`. `unknown` when either cycle is missing or is not an AIRAC cycle. */
export type CycleRelation = "same" | "newer" | "older" | "unknown";

export interface CyclePair {
  a: CycleName;
  b: CycleName;
  relation: CycleRelation;
}

export interface CycleComparison {
  /** The cycles as given, for display. Absent when not known. */
  cycles: FlightCycles;
  /** route with chart, route with simulator, chart with simulator. */
  pairs: CyclePair[];
  /** At least one pair is comparable and differs. */
  mismatch: boolean;
}

const AIRAC = /^(\d{2})(\d{2})$/;
const MAX_CYCLES_PER_YEAR = 14;

/** `[year, number]` of an AIRAC identifier such as `2613`, or `null`. */
export function parseAiracCycle(cycle: string): [number, number] | null {
  const match = AIRAC.exec(cycle);
  if (match === null) return null;
  const year = Number(match[1]);
  const index = Number(match[2]);
  return index >= 1 && index <= MAX_CYCLES_PER_YEAR ? [year, index] : null;
}

/** Compares two AIRAC identifiers. Identifiers in other formats, such as an edition label, are `unknown`. */
export function compareAiracCycles(a: string | undefined, b: string | undefined): CycleRelation {
  const left = a === undefined ? null : parseAiracCycle(a);
  const right = b === undefined ? null : parseAiracCycle(b);
  if (left === null || right === null) return "unknown";
  if (left[0] !== right[0]) return left[0] > right[0] ? "newer" : "older";
  if (left[1] === right[1]) return "same";
  return left[1] > right[1] ? "newer" : "older";
}

const PAIRS: readonly (readonly [CycleName, CycleName])[] = [["route", "chart"], ["route", "simulator"], ["chart", "simulator"]];

/** Compares the route, chart and simulator cycles pairwise. A mismatch is exposed, never corrected. */
export function compareCycles(cycles: FlightCycles): CycleComparison {
  const pairs: CyclePair[] = PAIRS.map(([a, b]) => ({ a, b, relation: compareAiracCycles(cycles[a], cycles[b]) }));
  return { cycles: { ...cycles }, pairs, mismatch: pairs.some((pair) => pair.relation === "newer" || pair.relation === "older") };
}

/** The flight's cycles. The route cycle falls back to the imported route's AIRAC cycle. */
export function compareFlightCycles(flight: Flight): CycleComparison {
  const cycles: FlightCycles = { ...flight.cycles };
  if (cycles.route === undefined && flight.route.airacCycle !== undefined) cycles.route = flight.route.airacCycle;
  return compareCycles(cycles);
}

const MS_PER_DAY = 86_400_000;
const DAYS_PER_CYCLE = 28;
const MIN_AIRAC_DATE_YEAR = 100;
/** AIRAC 2001 took effect on 2020-01-02. Every cycle is 28 days. */
const AIRAC_ANCHOR_DAY = Date.UTC(2020, 0, 2) / MS_PER_DAY;

/** Epoch milliseconds of 00:00 UTC on a date. Unlike `Date.UTC`, years 0 to 99 stay in those years. */
function utcMidnightMs(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date.getTime();
}

/**
 * The AIRAC cycle in effect on a calendar date (`YYYY-MM-DD`, UTC). `null` for anything else.
 * Years before 0100 return `null`. A two-digit cycle year cannot tell them apart from later
 * years, and `Date.UTC` would read them as 19xx. The Swift port does the same.
 */
export function airacCycleOfDate(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_AIRAC_DATE_YEAR) return null;
  const ms = utcMidnightMs(year, month - 1, day);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const days = ms / MS_PER_DAY;
  const effectiveDay = AIRAC_ANCHOR_DAY + Math.floor((days - AIRAC_ANCHOR_DAY) / DAYS_PER_CYCLE) * DAYS_PER_CYCLE;
  const effective = new Date(effectiveDay * MS_PER_DAY);
  const cycleYear = effective.getUTCFullYear();
  // The first cycle of a year is the first cycle that takes effect on or after 1 January.
  const yearStartDay = utcMidnightMs(cycleYear, 0, 1) / MS_PER_DAY;
  const firstDay = AIRAC_ANCHOR_DAY + Math.ceil((yearStartDay - AIRAC_ANCHOR_DAY) / DAYS_PER_CYCLE) * DAYS_PER_CYCLE;
  const index = (effectiveDay - firstDay) / DAYS_PER_CYCLE + 1;
  return `${String(cycleYear % 100).padStart(2, "0")}${String(index).padStart(2, "0")}`;
}
