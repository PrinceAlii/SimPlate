/**
 * Local, deterministic matching of an imported PDF against catalog candidates. This is a port of
 * `LocalPDFChartMatcher.swift` in `apps/ios/SimPlateCore`. Both must give identical outcomes on
 * `contracts/fixtures/matching-corpus.json`. Keep rule changes in step with the Swift file.
 *
 * File names and PDF metadata are data. They are tokenised and compared, and never interpreted.
 * A suggestion is not a link: the caller must keep the pilot confirmation step (R8.3).
 */
import { compareText, isSingleLetter, splitOnNonAlphanumerics, trimWhitespaceAndNewlines } from "./text";

export interface PdfChartProcedure {
  type: string;
  identifier?: string | null;
  runway?: string | null;
  variant?: string | null;
}

/** A catalog adapter record. Entries without an airport identifier should be omitted before matching. */
export interface PdfChartMatchCandidate {
  provider: string;
  chartId: string;
  airport: string;
  title: string;
  edition: string;
  procedure?: PdfChartProcedure | null;
}

export interface PdfChartMatchInput {
  filename: string;
  metadataTitle?: string | null;
  metadataEdition?: string | null;
  flightAirports?: readonly string[];
}

export type PdfChartMatchDisposition =
  /** One catalog edition is suggested. The caller must still ask the pilot to confirm the link. */
  | "suggested"
  /** Several catalog editions remain supported by the supplied evidence. */
  | "ambiguous"
  /** One candidate remains, but the evidence does not identify a procedure, runway or variant. */
  | "insufficientEvidence"
  /** No supplied catalog edition is supported by the supplied evidence. */
  | "noMatch";

export type PdfChartMatchEvidenceKind = "airport" | "procedureIdentifier" | "procedureType" | "runway" | "variant" | "edition";
export type PdfChartMatchEvidenceSource = "filename" | "metadataTitle" | "metadataEdition" | "flightAirports";

export interface PdfChartMatchEvidence {
  kind: PdfChartMatchEvidenceKind;
  source: PdfChartMatchEvidenceSource;
  value: string;
}

export interface RankedPdfChartCandidate {
  candidate: PdfChartMatchCandidate;
  score: number;
  evidence: PdfChartMatchEvidence[];
}

export interface PdfChartMatchResult {
  disposition: PdfChartMatchDisposition;
  rankedCandidates: RankedPdfChartCandidate[];
}

/** The single candidate to offer for confirmation, or `null` unless the disposition is `suggested`. */
export function suggestedPdfChartCandidate(result: PdfChartMatchResult): PdfChartMatchCandidate | null {
  return result.disposition === "suggested" ? (result.rankedCandidates[0]?.candidate ?? null) : null;
}

interface RunwayMention { number: string; side: string | null; source: PdfChartMatchEvidenceSource }
interface VariantMention { value: string; source: PdfChartMatchEvidenceSource }

const BUILT_IN_IDENTIFIERS = ["ILS", "RNP", "VOR", "NDB", "LOC", "RNAV", "DME", "TACAN", "GNSS", "GPS", "LDA", "SDF"];
const KNOWN_TYPES = new Map<string, string>([["APPROACH", "approach"], ["SID", "sid"], ["STAR", "star"]]);
const RUNWAY_MENTION = /(?<![A-Z0-9])(?:0?[1-9]|[12][0-9]|3[0-6])[LRC]?(?![A-Z0-9])/gi;
const RUNWAY_VALUE = /^(0?[1-9]|[12][0-9]|3[0-6])([LRC]?)$/;
const EDITION_WITH_LETTER = /^20\p{Nd}{2}[A-Z]$/u;
const EDITION_YEAR = /^20\p{Nd}{2}$/u;

const candidateKey = (c: PdfChartMatchCandidate): string => JSON.stringify([c.provider, c.chartId, c.edition]);
const evidenceKey = (e: PdfChartMatchEvidence): string => JSON.stringify([e.kind, e.source, e.value]);

function intersect(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  return new Set([...a].filter((value) => b.has(value)));
}

/** Intersection of every non-empty signal group. `null` when the groups disagree. */
function consistentIntersection(groups: readonly ReadonlySet<string>[]): Set<string> | null {
  const [first, ...rest] = groups;
  if (first === undefined) return new Set();
  const result = rest.reduce<Set<string>>((acc, group) => intersect(acc, group), new Set(first));
  return result.size === 0 ? null : result;
}

const tokensOf = (text: string): string[] => splitOnNonAlphanumerics(text.toUpperCase());

function isIcaoCode(token: string): boolean {
  return /^[A-Z]{4}$/.test(token);
}

function procedureTypes(tokens: readonly string[]): Set<string> {
  const result = new Set<string>();
  for (const token of tokens) {
    const known = KNOWN_TYPES.get(token);
    if (known !== undefined) result.add(known);
  }
  if (tokens.includes("AIRPORT") && tokens.includes("DIAGRAM")) result.add("airport_diagram");
  return result;
}

function airportCodes(text: string, knownAirports: ReadonlySet<string>, identifiers: ReadonlySet<string>): Set<string> {
  const upperTokens = splitOnNonAlphanumerics(text).map((token) => token.toUpperCase());
  const hasProcedureContext = upperTokens.some((token) => identifiers.has(token)) ||
    procedureTypes(upperTokens).size > 0 ||
    runwayMentions(text, "filename").length > 0;
  const result = new Set<string>();
  for (const token of upperTokens) {
    if (knownAirports.has(token)) result.add(token);
    else if (hasProcedureContext && isIcaoCode(token)) result.add(token);
  }
  return result;
}

function normalizedRunway(runway: string): string | null {
  const match = RUNWAY_VALUE.exec(trimWhitespaceAndNewlines(runway).toUpperCase());
  if (match === null) return null;
  const number = Number(match[1]);
  return String(number).padStart(2, "0") + (match[2] ?? "");
}

function runwayMentions(text: string, source: PdfChartMatchEvidenceSource): RunwayMention[] {
  const mentions: RunwayMention[] = [];
  for (const found of text.matchAll(RUNWAY_MENTION)) {
    const normalized = normalizedRunway(found[0]);
    if (normalized === null) continue;
    mentions.push({
      number: normalized.slice(0, 2),
      side: normalized.length === 3 ? normalized.slice(2) : null,
      source,
    });
  }
  return mentions;
}

/** A single letter directly after a procedure identifier. Other letters in a filename are not variants. */
function variantMentions(tokens: readonly string[], identifiers: ReadonlySet<string>, source: PdfChartMatchEvidenceSource): VariantMention[] {
  const mentions: VariantMention[] = [];
  tokens.forEach((token, index) => {
    if (!identifiers.has(token)) return;
    const next = tokens[index + 1];
    if (next !== undefined && isSingleLetter(next)) mentions.push({ value: next, source });
  });
  return mentions;
}

function hasEditionMarker(tokens: readonly string[]): boolean {
  if (tokens.some((token) => EDITION_WITH_LETTER.test(token))) return true;
  return tokens.some((token, index) => {
    if (!EDITION_YEAR.test(token)) return false;
    const next = tokens[index + 1];
    return next !== undefined && isSingleLetter(next);
  });
}

const normalizedEdition = (edition: string): string =>
  Array.from(edition.toUpperCase()).filter((character) => /^[\p{L}\p{N}]$/u.test(character)).join("");

function containsEdition(edition: string, tokens: readonly string[]): boolean {
  const normalized = normalizedEdition(edition);
  if (normalized.length === 0) return false;
  for (let start = 0; start < tokens.length; start += 1) {
    let joined = "";
    let index = start;
    while (index < tokens.length && joined.length < normalized.length) {
      joined += normalizedEdition(tokens[index] ?? "");
      if (joined === normalized) return true;
      if (!normalized.startsWith(joined)) break;
      index += 1;
    }
  }
  return false;
}

function scoreFor(evidence: PdfChartMatchEvidence): number {
  switch (evidence.kind) {
    case "airport":
      if (evidence.source === "filename") return 100;
      if (evidence.source === "metadataTitle") return 90;
      if (evidence.source === "flightAirports") return 25;
      return 0;
    case "procedureIdentifier": return 50;
    case "procedureType": return 20;
    case "runway": return 35;
    case "variant": return 20;
    case "edition":
      if (evidence.source === "filename") return 60;
      if (evidence.source === "metadataTitle") return 55;
      if (evidence.source === "metadataEdition") return 65;
      return 0;
  }
}

const rankOrder = (a: RankedPdfChartCandidate, b: RankedPdfChartCandidate): number => {
  if (a.score !== b.score) return b.score - a.score;
  return compareText(a.candidate.airport, b.candidate.airport) ||
    compareText(a.candidate.chartId, b.candidate.chartId) ||
    compareText(a.candidate.edition, b.candidate.edition) ||
    compareText(a.candidate.provider, b.candidate.provider);
};

const noMatch = (): PdfChartMatchResult => ({ disposition: "noMatch", rankedCandidates: [] });

export class LocalPdfChartMatcher {
  readonly #candidates: readonly PdfChartMatchCandidate[];

  /** Candidates are de-duplicated on provider, chart id and edition. The first one wins. */
  constructor(candidates: readonly PdfChartMatchCandidate[]) {
    const seen = new Set<string>();
    this.#candidates = candidates.filter((candidate) => {
      const key = candidateKey(candidate);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  match(input: PdfChartMatchInput): PdfChartMatchResult {
    const candidates = this.#candidates;
    if (candidates.length === 0) return noMatch();

    const metadataTitle = input.metadataTitle ?? "";
    const filenameTokens = tokensOf(input.filename);
    const metadataTokens = tokensOf(metadataTitle);
    const filenameTokenSet = new Set(filenameTokens);
    const metadataTokenSet = new Set(metadataTokens);
    const knownAirports = new Set(candidates.map((c) => c.airport.toUpperCase()));
    const identifiers = new Set<string>(BUILT_IN_IDENTIFIERS);
    for (const c of candidates) {
      const identifier = c.procedure?.identifier;
      if (identifier !== undefined && identifier !== null) identifiers.add(identifier.toUpperCase());
    }
    const filenameAirports = airportCodes(input.filename, knownAirports, identifiers);
    const metadataAirports = airportCodes(metadataTitle, knownAirports, identifiers);
    const flightAirports = new Set((input.flightAirports ?? []).map((a) => trimWhitespaceAndNewlines(a).toUpperCase()));

    const airports = consistentIntersection([filenameAirports, metadataAirports, flightAirports].filter((g) => g.size > 0));
    if (airports === null || airports.size === 0) return noMatch();

    const filenameIdentifiers = intersect(filenameTokenSet, identifiers);
    const metadataIdentifiers = intersect(metadataTokenSet, identifiers);
    const identifierSignals = consistentIntersection([filenameIdentifiers, metadataIdentifiers].filter((g) => g.size > 0));
    if (identifierSignals === null) return noMatch();

    const filenameTypes = procedureTypes(filenameTokens);
    const metadataTypes = procedureTypes(metadataTokens);
    const procedureTypeSignals = consistentIntersection([filenameTypes, metadataTypes].filter((g) => g.size > 0));
    if (procedureTypeSignals === null) return noMatch();

    const runwayGroups = [
      runwayMentions(input.filename, "filename"),
      runwayMentions(metadataTitle, "metadataTitle"),
    ].filter((group) => group.length > 0);
    const variantGroups = [
      variantMentions(filenameTokens, identifiers, "filename"),
      variantMentions(metadataTokens, identifiers, "metadataTitle"),
    ].filter((group) => group.length > 0);

    const filenameEditionMarker = hasEditionMarker(filenameTokens);
    const metadataTitleEditionMarker = hasEditionMarker(metadataTokens);
    const suppliedEdition = input.metadataEdition === undefined || input.metadataEdition === null
      ? null
      : trimWhitespaceAndNewlines(input.metadataEdition);
    const metadataEditionMarker = suppliedEdition !== null && suppliedEdition.length > 0;

    const ranked: RankedPdfChartCandidate[] = [];
    for (const candidate of candidates) {
      const airport = candidate.airport.toUpperCase();
      if (!airports.has(airport)) continue;

      const procedure = candidate.procedure ?? null;
      const candidateIdentifier = procedure?.identifier?.toUpperCase();
      const candidateType = procedure?.type.toLowerCase();
      if (identifierSignals.size > 0 && !(candidateIdentifier !== undefined && identifierSignals.has(candidateIdentifier))) continue;
      if (procedureTypeSignals.size > 0 && !(candidateType !== undefined && procedureTypeSignals.has(candidateType))) continue;

      const candidateRunway = procedure?.runway === undefined || procedure.runway === null
        ? null
        : normalizedRunway(procedure.runway);
      const matchedRunwayGroups = runwayGroups.map((group) => group.filter((mention) => {
        if (candidateRunway === null) return false;
        if (mention.side !== null) return candidateRunway === mention.number + mention.side;
        return candidateRunway === mention.number || ["L", "R", "C"].some((side) => candidateRunway === mention.number + side);
      }));
      if (matchedRunwayGroups.some((group) => group.length === 0)) continue;
      const matchedRunways = matchedRunwayGroups.flat();

      const candidateVariant = procedure?.variant?.toUpperCase();
      const matchedVariantGroups = variantGroups.map((group) => group.filter((mention) => mention.value === candidateVariant));
      if (matchedVariantGroups.some((group) => group.length === 0)) continue;
      const matchedVariants = matchedVariantGroups.flat();

      const editionInFilename = containsEdition(candidate.edition, filenameTokens);
      const editionInMetadataTitle = containsEdition(candidate.edition, metadataTokens);
      const editionInMetadata = suppliedEdition !== null &&
        normalizedEdition(candidate.edition) === normalizedEdition(suppliedEdition);
      if (filenameEditionMarker && !editionInFilename) continue;
      if (metadataTitleEditionMarker && !editionInMetadataTitle) continue;
      if (metadataEditionMarker && !editionInMetadata) continue;

      const evidence: PdfChartMatchEvidence[] = [];
      if (filenameAirports.has(airport)) evidence.push({ kind: "airport", source: "filename", value: airport });
      if (metadataAirports.has(airport)) evidence.push({ kind: "airport", source: "metadataTitle", value: airport });
      if (flightAirports.has(airport)) evidence.push({ kind: "airport", source: "flightAirports", value: airport });

      if (candidateIdentifier !== undefined) {
        if (filenameIdentifiers.has(candidateIdentifier)) evidence.push({ kind: "procedureIdentifier", source: "filename", value: candidateIdentifier });
        if (metadataIdentifiers.has(candidateIdentifier)) evidence.push({ kind: "procedureIdentifier", source: "metadataTitle", value: candidateIdentifier });
      }
      if (candidateType !== undefined) {
        if (filenameTypes.has(candidateType)) evidence.push({ kind: "procedureType", source: "filename", value: candidateType });
        if (metadataTypes.has(candidateType)) evidence.push({ kind: "procedureType", source: "metadataTitle", value: candidateType });
      }
      if (candidateRunway !== null) {
        for (const mention of matchedRunways) evidence.push({ kind: "runway", source: mention.source, value: candidateRunway });
      }
      if (candidateVariant !== undefined) {
        for (const mention of matchedVariants) evidence.push({ kind: "variant", source: mention.source, value: candidateVariant });
      }
      if (editionInFilename) evidence.push({ kind: "edition", source: "filename", value: candidate.edition });
      if (editionInMetadataTitle) evidence.push({ kind: "edition", source: "metadataTitle", value: candidate.edition });
      if (editionInMetadata) evidence.push({ kind: "edition", source: "metadataEdition", value: candidate.edition });

      const unique = [...new Map(evidence.map((e) => [evidenceKey(e), e] as const)).values()].sort((a, b) =>
        compareText(a.kind, b.kind) || compareText(a.source, b.source) || compareText(a.value, b.value));
      const score = unique.reduce((sum, e) => sum + scoreFor(e), 0);
      ranked.push({ candidate, score, evidence: unique });
    }

    ranked.sort(rankOrder);

    let disposition: PdfChartMatchDisposition;
    const top = ranked[0];
    if (top === undefined) disposition = "noMatch";
    else if (ranked.length > 1) disposition = "ambiguous";
    else if (top.evidence.some((e) => e.kind !== "airport" && e.kind !== "edition")) disposition = "suggested";
    else disposition = "insufficientEvidence";
    return { disposition, rankedCandidates: ranked };
  }
}
