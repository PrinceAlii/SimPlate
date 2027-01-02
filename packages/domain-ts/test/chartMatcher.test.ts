import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LocalPdfChartMatcher,
  suggestedPdfChartCandidate,
  type PdfChartMatchCandidate,
} from "../src/index";
import { CONTRACTS_DIR } from "./contractDerived";

// Mirrors apps/ios/SimPlateCore/Tests/SimPlateCoreTests/LocalPDFChartMatcherTests.swift and runs
// the same labeled corpus, contracts/fixtures/matching-corpus.json.

interface CorpusCase {
  id: string;
  filename: string;
  metadata?: { title?: string; edition?: string };
  flightAirports?: string[];
  expected: { outcome: "match" | "ambiguous" | "no_match"; candidates: { chartId: string; edition: string }[] };
}
interface Corpus { candidates: PdfChartMatchCandidate[]; cases: CorpusCase[] }

const corpus = JSON.parse(readFileSync(join(CONTRACTS_DIR, "fixtures/matching-corpus.json"), "utf8")) as Corpus;
const references = (items: { chartId: string; edition: string }[]): string[] =>
  items.map((item) => `${item.chartId}@${item.edition}`).sort();

const procedure = { type: "approach", identifier: "ILS", runway: "34R" };
const single = (overrides: Partial<PdfChartMatchCandidate> = {}): PdfChartMatchCandidate => ({
  provider: "test-provider", chartId: "only-known-chart", airport: "YSSY", title: "ILS RWY 34R", edition: "2026-A", procedure, ...overrides,
});

describe("local PDF chart matcher (parity with SimPlateCore)", () => {
  it("runs all labeled corpus cases with identical outcomes and exact precision and recall", () => {
    const matcher = new LocalPdfChartMatcher(corpus.candidates);
    expect(corpus.cases.length).toBe(45);
    let truePositives = 0;
    let predictedMatches = 0;
    let expectedMatches = 0;
    let correctOutcomes = 0;

    for (const testCase of corpus.cases) {
      const result = matcher.match({
        filename: testCase.filename,
        metadataTitle: testCase.metadata?.title ?? null,
        metadataEdition: testCase.metadata?.edition ?? null,
        flightAirports: testCase.flightAirports ?? [],
      });
      const actual = references(result.rankedCandidates.map((r) => r.candidate));
      const expected = references(testCase.expected.candidates);
      if (result.disposition === "suggested") predictedMatches += 1;

      if (testCase.expected.outcome === "match") {
        expectedMatches += 1;
        if (result.disposition === "suggested" && actual.join() === expected.join()) {
          truePositives += 1;
          correctOutcomes += 1;
        }
        expect(result.disposition, testCase.id).toBe("suggested");
        expect(suggestedPdfChartCandidate(result)?.chartId, testCase.id).toBe(testCase.expected.candidates[0]?.chartId);
      } else if (testCase.expected.outcome === "ambiguous") {
        if (result.disposition === "ambiguous" && actual.join() === expected.join()) correctOutcomes += 1;
        expect(result.disposition, testCase.id).toBe("ambiguous");
        expect(suggestedPdfChartCandidate(result), `${testCase.id} must not be suggested`).toBeNull();
      } else {
        if (result.disposition === "noMatch" && actual.length === 0) correctOutcomes += 1;
        expect(result.disposition, testCase.id).toBe("noMatch");
        expect(result.rankedCandidates, testCase.id).toHaveLength(0);
      }
      expect(actual, `${testCase.id} candidate set`).toEqual(expected);
    }

    expect(truePositives / predictedMatches).toBe(1);
    expect(truePositives / expectedMatches).toBe(1);
    expect(correctOutcomes).toBe(corpus.cases.length);
  });

  it("returns structured evidence from the source that supplied it", () => {
    const matcher = new LocalPdfChartMatcher(corpus.candidates);
    const filenameCase = corpus.cases.find((c) => c.id === "cor-001");
    const first = matcher.match({ filename: filenameCase?.filename ?? "" }).rankedCandidates[0];
    expect(first?.evidence).toContainEqual({ kind: "airport", source: "filename", value: "YSSY" });
    expect(first?.evidence).toContainEqual({ kind: "procedureIdentifier", source: "filename", value: "ILS" });
    expect(first?.evidence).toContainEqual({ kind: "runway", source: "filename", value: "34R" });

    const editionCase = corpus.cases.find((c) => c.id === "dup-005");
    const result = matcher.match({ filename: editionCase?.filename ?? "", metadataEdition: editionCase?.metadata?.edition });
    const suggestion = suggestedPdfChartCandidate(result);
    expect(suggestion).not.toBeNull();
    const ranked = result.rankedCandidates.find((r) => r.candidate === suggestion);
    expect(ranked?.evidence).toContainEqual({ kind: "edition", source: "metadataEdition", value: "2026-B" });
  });

  it("scores and orders evidence like the Swift matcher", () => {
    const matcher = new LocalPdfChartMatcher(corpus.candidates);
    const top = matcher.match({ filename: "YSSY ILS RWY 34R.pdf" }).rankedCandidates[0];
    expect(top?.evidence.map((e) => `${e.kind}/${e.source}/${e.value}`)).toEqual([
      "airport/filename/YSSY", "procedureIdentifier/filename/ILS", "runway/filename/34R",
    ]);
    expect(top?.score).toBe(100 + 50 + 35);
  });

  it("does not invent candidates outside the supplied catalog", () => {
    const known = corpus.candidates.find((c) => c.chartId === "fx_yssy_ils_34r");
    if (known === undefined) throw new Error("corpus candidate missing");
    const result = new LocalPdfChartMatcher([known, known]).match({ filename: "YSSY ILS RWY 34R.pdf" });
    expect(result.disposition).toBe("suggested");
    expect(result.rankedCandidates.map((r) => r.candidate)).toEqual([known]);
  });

  it("does not select a candidate when the flight airport conflicts with the filename", () => {
    const matcher = new LocalPdfChartMatcher([single({ chartId: "known" })]);
    const conflict = matcher.match({ filename: "YSSY ILS RWY 34R.pdf", flightAirports: ["YMML"] });
    expect(conflict.disposition).toBe("noMatch");
    expect(suggestedPdfChartCandidate(conflict)).toBeNull();
    const unknown = matcher.match({ filename: "kjfk ILS RWY 34R.pdf", flightAirports: ["YSSY"] });
    expect(unknown.disposition).toBe("noMatch");
  });

  it("does not suggest a singleton from airport or edition context alone", () => {
    const matcher = new LocalPdfChartMatcher([single()]);
    const airportOnly = matcher.match({ filename: "scan.pdf", flightAirports: ["YSSY"] });
    expect(airportOnly.disposition).toBe("insufficientEvidence");
    expect(airportOnly.rankedCandidates.map((r) => r.candidate)).toEqual([single()]);
    expect(suggestedPdfChartCandidate(airportOnly)).toBeNull();
    const withEdition = matcher.match({ filename: "scan.pdf", metadataEdition: "2026-A", flightAirports: ["YSSY"] });
    expect(withEdition.disposition).toBe("insufficientEvidence");
  });

  it("keeps the same chart id and edition from separate providers distinct", () => {
    const first = single({ provider: "provider-a", chartId: "same-id" });
    const second = single({ provider: "provider-b", chartId: "same-id" });
    const result = new LocalPdfChartMatcher([first, second]).match({ filename: "YSSY ILS RWY 34R.pdf" });
    expect(result.disposition).toBe("ambiguous");
    expect(result.rankedCandidates.map((r) => r.candidate.provider)).toEqual(["provider-a", "provider-b"]);
  });

  it("keeps conflicting filename and metadata evidence unlinked", () => {
    const matcher = new LocalPdfChartMatcher(corpus.candidates);
    const airports = matcher.match({ filename: "YSSY ILS RWY 34R.pdf", metadataTitle: "YMML RNP RWY 03", flightAirports: ["YSSY", "YMML"] });
    expect(airports).toEqual({ disposition: "noMatch", rankedCandidates: [] });
    const procedures = matcher.match({ filename: "YPPH ILS RWY 03.pdf", metadataTitle: "YPPH RNP RWY 03" });
    expect(procedures).toEqual({ disposition: "noMatch", rankedCandidates: [] });
  });

  it("returns no match for an empty catalog and treats a blank flight airport as a conflicting signal", () => {
    expect(new LocalPdfChartMatcher([]).match({ filename: "YSSY ILS RWY 34R.pdf" }).disposition).toBe("noMatch");
    const matcher = new LocalPdfChartMatcher([single()]);
    expect(matcher.match({ filename: "YSSY ILS RWY 34R.pdf", flightAirports: [""] }).disposition).toBe("noMatch");
  });
});
