import { hasExactKeys, isRecord } from "../http";

/**
 * Strict validation for the match ranking endpoint (R8.4, R20.3).
 *
 * Input carries only selected metadata and candidate ids. It never carries PDF
 * bytes or annotations, and unknown fields are rejected. Output is accepted
 * only as `{candidateId, rank}` entries whose ids all come from the request.
 */
export const MATCH_SCHEMA_VERSION = "1.0";

export const LIMITS = {
  maxBodyBytes: 16 * 1024,
  maxCandidates: 20,
  maxFlightAirports: 8,
  maxFileName: 255,
  maxText: 200,
  maxShortText: 40,
} as const;

const ID = /^[A-Za-z0-9_-]{6,64}$/;
const ICAO = /^[A-Z]{4}$/;
const RUNWAY = /^[0-9]{2}[LRC]?$/;
const PROCEDURE_TYPES = ["sid", "star", "approach", "airport_diagram", "other"] as const;
type ProcedureType = (typeof PROCEDURE_TYPES)[number];
/** Control characters and lone surrogates. Markup and instruction-like text pass as plain data. */
const UNSAFE_TEXT = /[\p{Cc}\p{Cs}]/u;

export interface RankCandidate {
  candidateId: string;
  airport?: string;
  title: string;
  edition?: string;
  procedure?: { type: ProcedureType; identifier?: string; runway?: string; variant?: string };
}

export interface RankInput {
  file: { name: string; title?: string; edition?: string };
  flightAirports: string[];
  candidates: RankCandidate[];
}

export interface RankedCandidate {
  candidateId: string;
  rank: number;
}

export type RequestCheck =
  | { ok: true; input: RankInput }
  | { ok: false; code: "unsupported_schema_version" | "internal" };

const BAD: RequestCheck = { ok: false, code: "internal" };

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max && !UNSAFE_TEXT.test(value);
}

function parseProcedure(value: unknown): RankCandidate["procedure"] | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["type"], ["identifier", "runway", "variant"])) return undefined;
  const { type, identifier, runway, variant } = value;
  if (typeof type !== "string" || !(PROCEDURE_TYPES as readonly string[]).includes(type)) return undefined;
  const out: NonNullable<RankCandidate["procedure"]> = { type: type as ProcedureType };
  if (identifier !== undefined) {
    if (!text(identifier, LIMITS.maxShortText)) return undefined;
    out.identifier = identifier;
  }
  if (runway !== undefined) {
    if (typeof runway !== "string" || !RUNWAY.test(runway)) return undefined;
    out.runway = runway;
  }
  if (variant !== undefined) {
    if (!text(variant, LIMITS.maxShortText)) return undefined;
    out.variant = variant;
  }
  return out;
}

function parseCandidate(value: unknown): RankCandidate | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["candidateId", "title"], ["airport", "edition", "procedure"])) return undefined;
  const { candidateId, title, airport, edition, procedure } = value;
  if (typeof candidateId !== "string" || !ID.test(candidateId) || !text(title, LIMITS.maxText)) return undefined;
  const out: RankCandidate = { candidateId, title };
  if (airport !== undefined) {
    if (typeof airport !== "string" || !ICAO.test(airport)) return undefined;
    out.airport = airport;
  }
  if (edition !== undefined) {
    if (!text(edition, LIMITS.maxShortText)) return undefined;
    out.edition = edition;
  }
  if (procedure !== undefined) {
    const parsed = parseProcedure(procedure);
    if (parsed === undefined) return undefined;
    out.procedure = parsed;
  }
  return out;
}

export function parseRankRequest(value: unknown): RequestCheck {
  if (!isRecord(value)) return BAD;
  const version = value.schemaVersion;
  if (typeof version !== "string" || !/^[0-9]+\.[0-9]+$/.test(version)) return BAD;
  if (version !== MATCH_SCHEMA_VERSION) return { ok: false, code: "unsupported_schema_version" };
  if (!hasExactKeys(value, ["schemaVersion", "file", "candidates"], ["flightAirports"])) return BAD;

  const { file, flightAirports, candidates } = value;
  if (!isRecord(file) || !hasExactKeys(file, ["name"], ["title", "edition"])) return BAD;
  if (!text(file.name, LIMITS.maxFileName)) return BAD;
  const parsedFile: RankInput["file"] = { name: file.name };
  if (file.title !== undefined) {
    if (!text(file.title, LIMITS.maxText)) return BAD;
    parsedFile.title = file.title;
  }
  if (file.edition !== undefined) {
    if (!text(file.edition, LIMITS.maxShortText)) return BAD;
    parsedFile.edition = file.edition;
  }

  let airports: string[] = [];
  if (flightAirports !== undefined) {
    if (!Array.isArray(flightAirports) || flightAirports.length > LIMITS.maxFlightAirports) return BAD;
    if (!flightAirports.every((a) => typeof a === "string" && ICAO.test(a))) return BAD;
    airports = flightAirports as string[];
  }

  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > LIMITS.maxCandidates) return BAD;
  const parsed: RankCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of candidates) {
    const candidate = parseCandidate(entry);
    if (candidate === undefined || seen.has(candidate.candidateId)) return BAD;
    seen.add(candidate.candidateId);
    parsed.push(candidate);
  }
  return { ok: true, input: { file: parsedFile, flightAirports: airports, candidates: parsed } };
}

export type OutputCheck = { ok: true; ranked: RankedCandidate[] } | { ok: false };

/**
 * Accepts a model result only as `{ ranked: [{ candidateId, rank }] }`. Fields
 * beyond those are dropped. A result is rejected as a whole when an id is not
 * an allowed candidate, an id repeats, a rank is not a positive integer or two
 * entries share a rank. Accepted entries are ordered by rank and renumbered
 * from 1, so the response never carries a rank the model invented out of range.
 */
export function validateRankOutput(raw: unknown, input: RankInput): OutputCheck {
  if (!isRecord(raw) || !Array.isArray(raw.ranked)) return { ok: false };
  const entries: unknown[] = raw.ranked;
  if (entries.length > input.candidates.length) return { ok: false };
  const allowed = new Set(input.candidates.map((c) => c.candidateId));
  const ids = new Set<string>();
  const ranks = new Set<number>();
  const accepted: RankedCandidate[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) return { ok: false };
    const { candidateId, rank } = entry;
    if (typeof candidateId !== "string" || !allowed.has(candidateId) || ids.has(candidateId)) return { ok: false };
    if (typeof rank !== "number" || !Number.isSafeInteger(rank) || rank < 1 || ranks.has(rank)) return { ok: false };
    ids.add(candidateId);
    ranks.add(rank);
    accepted.push({ candidateId, rank });
  }
  accepted.sort((a, b) => a.rank - b.rank);
  return { ok: true, ranked: accepted.map((entry, index) => ({ candidateId: entry.candidateId, rank: index + 1 })) };
}
