/** Checks and normalisers for values read from untrusted files. Each returns undefined when the value is unusable. */
import { IMPORT_LIMITS } from "./limits";
import type { FlightChoice, ImportContext, ImportIssue } from "./types";

const ICAO = /^[A-Z]{4}$/;
const FLIGHT_ID = /^[A-Za-z0-9_-]{6,64}$/;
const CYCLE = /^[0-9]{4}$/;
const RUNWAY = /^(0[1-9]|[12][0-9]|3[0-6])[LRC]?$/;
const DATE_TIME = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
/** Zero-width and bidirectional formatting characters can make a label read differently from its content. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

export function normaliseIcao(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().toUpperCase();
  return ICAO.test(s) ? s : undefined;
}

export function normaliseCycle(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isInteger(v)) v = String(v);
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return CYCLE.test(s) ? s : undefined;
}

/** Runway designator such as "34L". Accepts "RWY 34L" and "4" forms seen in flight plans. */
export function normaliseRunway(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  let s = v.trim().toUpperCase().replace(/^RWY\s*/, "");
  if (/^[1-9][LRC]?$/.test(s)) s = `0${s}`;
  return RUNWAY.test(s) ? s : undefined;
}

/** Imported label kept as data: control characters removed, trimmed, length capped. */
export function cleanLabel(v: unknown, max: number = IMPORT_LIMITS.maxLabelChars): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(INVISIBLE, "").replace(CONTROL, " ").trim();
  if (s === "") return undefined;
  return Array.from(s).slice(0, max).join("");
}

export function finiteNumber(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(v.trim())) return Number(v.trim());
  return undefined;
}

export function latLon(lat: unknown, lon: unknown): { lat: number; lon: number } | undefined {
  const a = finiteNumber(lat);
  const b = finiteNumber(lon);
  if (a === undefined || b === undefined) return undefined;
  if (a < -90 || a > 90 || b < -180 || b > 180) return undefined;
  return { lat: a, lon: b };
}

export function isFlightId(v: unknown): v is string {
  return typeof v === "string" && FLIGHT_ID.test(v);
}

export function isDateTime(v: unknown): v is string {
  return typeof v === "string" && v.length <= 40 && DATE_TIME.test(v) && !Number.isNaN(Date.parse(v));
}

/** Short excerpt of an untrusted value for `ImportIssue.detail`. */
export function excerpt(v: unknown): string | undefined {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  return cleanLabel(String(v), 24);
}

export function runwayChoice(runway: string, ctx: ImportContext): FlightChoice {
  return { value: runway, rev: 0, at: ctx.importedAt };
}

/** Checks the caller-supplied context. Returns errors, or none when it is usable. */
export function checkContext(ctx: ImportContext): ImportIssue[] {
  const errors: ImportIssue[] = [];
  if (!isFlightId(ctx.flightId)) errors.push({ code: "flight_id_invalid", path: "flightId" });
  if (!isDateTime(ctx.importedAt)) errors.push({ code: "imported_at_invalid", path: "importedAt" });
  if (ctx.airacCycle !== undefined && normaliseCycle(ctx.airacCycle) === undefined) {
    errors.push({ code: "cycle_invalid", path: "airacCycle" });
  }
  return errors;
}

/** Input-size check shared by every text importer. */
export function checkText(text: unknown): ImportIssue | undefined {
  if (typeof text !== "string") return { code: "input_not_text" };
  if (text.length > IMPORT_LIMITS.maxInputChars) return { code: "input_too_large" };
  if (text.trim() === "") return { code: "input_empty" };
  return undefined;
}
