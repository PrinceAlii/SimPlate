import Foundation
import Testing

@testable import SimPlateCore

private struct MatchingCorpus: Decodable {
    struct Case: Decodable {
        struct Metadata: Decodable {
            let title: String?
            let edition: String?
        }

        struct Expected: Decodable {
            enum Outcome: String, Decodable {
                case match
                case ambiguous
                case noMatch = "no_match"
            }

            struct CandidateReference: Decodable, Hashable {
                let chartID: String
                let edition: String

                enum CodingKeys: String, CodingKey {
                    case chartID = "chartId"
                    case edition
                }
            }

            let outcome: Outcome
            let candidates: [CandidateReference]
        }

        let id: String
        let filename: String
        let metadata: Metadata?
        let flightAirports: [String]?
        let expected: Expected
    }

    let candidates: [PDFChartMatchCandidate]
    let cases: [Case]
}

@Suite("Local PDF chart matching")
struct LocalPDFChartMatcherTests {
    private func corpus() throws -> MatchingCorpus {
        let url = Contracts.dir.appendingPathComponent("fixtures/matching-corpus.json")
        return try JSONDecoder().decode(MatchingCorpus.self, from: Data(contentsOf: url))
    }

    @Test("runs all labeled corpus cases and reports exact precision and recall")
    func matchesCorpus() throws {
        let corpus = try corpus()
        let matcher = LocalPDFChartMatcher(candidates: corpus.candidates)
        var truePositiveMatches = 0
        var predictedMatches = 0
        var expectedMatches = 0
        var predictedAmbiguous = 0
        var expectedAmbiguous = 0
        var correctOutcomes = 0

        for testCase in corpus.cases {
            let input = PDFChartMatchInput(
                filename: testCase.filename,
                metadataTitle: testCase.metadata?.title,
                metadataEdition: testCase.metadata?.edition,
                flightAirports: testCase.flightAirports ?? []
            )
            let result = matcher.match(input)
            let actualReferences = Set(
                result.rankedCandidates.map {
                    MatchingCorpus.Case.Expected.CandidateReference(
                        chartID: $0.candidate.chartID, edition: $0.candidate.edition)
                })
            let expectedReferences = Set(testCase.expected.candidates)
            if result.disposition == .suggested { predictedMatches += 1 }

            switch testCase.expected.outcome {
            case .match:
                expectedMatches += 1
                if result.disposition == .suggested, actualReferences == expectedReferences {
                    truePositiveMatches += 1
                    correctOutcomes += 1
                }
                #expect(
                    result.suggestedCandidate?.chartID == (testCase.expected.candidates.first?.chartID),
                    "\(testCase.id)")
            case .ambiguous:
                expectedAmbiguous += 1
                if result.disposition == .ambiguous, actualReferences == expectedReferences {
                    predictedAmbiguous += 1
                    correctOutcomes += 1
                }
                #expect(result.disposition == .ambiguous, "\(testCase.id)")
                #expect(result.suggestedCandidate == nil, "\(testCase.id) must not be linked or suggested")
            case .noMatch:
                if result.disposition == .noMatch, actualReferences.isEmpty {
                    correctOutcomes += 1
                }
                #expect(result.disposition == .noMatch, "\(testCase.id)")
                #expect(result.rankedCandidates.isEmpty, "\(testCase.id)")
            }

            #expect(actualReferences == expectedReferences, "\(testCase.id) candidate set")
        }

        let precision = Double(truePositiveMatches) / Double(predictedMatches)
        let recall = Double(truePositiveMatches) / Double(expectedMatches)
        #expect(precision == 1.0)
        #expect(recall == 1.0)
        #expect(predictedAmbiguous == expectedAmbiguous)
        #expect(correctOutcomes == corpus.cases.count)
    }

    @Test("returns structured evidence from the source that supplied it")
    func reasonsAreStructured() throws {
        let corpus = try corpus()
        let matcher = LocalPDFChartMatcher(candidates: corpus.candidates)
        let filenameCase = try #require(corpus.cases.first { $0.id == "cor-001" })
        let filenameResult = matcher.match(.init(filename: filenameCase.filename))
        let filenameSuggestion = try #require(filenameResult.rankedCandidates.first)
        #expect(filenameSuggestion.evidence.contains(.init(kind: .airport, source: .filename, value: "YSSY")))
        #expect(
            filenameSuggestion.evidence.contains(.init(kind: .procedureIdentifier, source: .filename, value: "ILS")))
        #expect(filenameSuggestion.evidence.contains(.init(kind: .runway, source: .filename, value: "34R")))

        let editionCase = try #require(corpus.cases.first { $0.id == "dup-005" })
        let editionResult = matcher.match(
            .init(filename: editionCase.filename, metadataEdition: editionCase.metadata?.edition))
        let editionSuggestion = try #require(editionResult.suggestedCandidate)
        let editionRanked = try #require(
            editionResult.rankedCandidates.first { $0.candidate.id == editionSuggestion.id })
        #expect(editionRanked.evidence.contains(.init(kind: .edition, source: .metadataEdition, value: "2026-B")))
    }

    @Test("does not invent candidates outside the supplied catalog")
    func onlyRanksSuppliedCandidates() throws {
        let corpus = try corpus()
        let known = try #require(corpus.candidates.first { $0.chartID == "fx_yssy_ils_34r" })
        let matcher = LocalPDFChartMatcher(candidates: [known, known])
        let result = matcher.match(.init(filename: "YSSY ILS RWY 34R.pdf"))
        #expect(result.disposition == .suggested)
        #expect(result.rankedCandidates.map(\.candidate) == [known])
    }

    @Test("does not select a candidate when flight airport conflicts with the filename")
    func conflictingAirportContextStaysUnlinked() {
        let candidate = PDFChartMatchCandidate(
            provider: "test-provider",
            chartID: "known",
            airport: "YSSY",
            title: "ILS RWY 34R",
            edition: "2026-A",
            procedure: .init(type: "approach", identifier: "ILS", runway: "34R")
        )
        let matcher = LocalPDFChartMatcher(candidates: [candidate])
        let result = matcher.match(.init(filename: "YSSY ILS RWY 34R.pdf", flightAirports: ["YMML"]))
        #expect(result.disposition == .noMatch)
        #expect(result.suggestedCandidate == nil)

        let lowercaseUnknownAirport = matcher.match(
            .init(
                filename: "kjfk ILS RWY 34R.pdf",
                flightAirports: ["YSSY"]
            ))
        #expect(lowercaseUnknownAirport.disposition == .noMatch)
        #expect(lowercaseUnknownAirport.suggestedCandidate == nil)
    }

    @Test("does not suggest a singleton from airport context alone")
    func singletonAirportContextIsInsufficient() {
        let candidate = PDFChartMatchCandidate(
            provider: "test-provider",
            chartID: "only-known-chart",
            airport: "YSSY",
            title: "ILS RWY 34R",
            edition: "2026-A",
            procedure: .init(type: "approach", identifier: "ILS", runway: "34R")
        )
        let matcher = LocalPDFChartMatcher(candidates: [candidate])
        let result = matcher.match(.init(filename: "scan.pdf", flightAirports: ["YSSY"]))
        #expect(result.disposition == .insufficientEvidence)
        #expect(result.rankedCandidates.map(\.candidate) == [candidate])
        #expect(result.suggestedCandidate == nil)
    }

    @Test("edition evidence alone does not identify a generic PDF as a procedure chart")
    func genericFilenameAndEditionAreInsufficient() {
        let candidate = PDFChartMatchCandidate(
            provider: "test-provider",
            chartID: "only-known-chart",
            airport: "YSSY",
            title: "ILS RWY 34R",
            edition: "2026-A",
            procedure: .init(type: "approach", identifier: "ILS", runway: "34R")
        )
        let matcher = LocalPDFChartMatcher(candidates: [candidate])
        let result = matcher.match(
            .init(
                filename: "scan.pdf",
                metadataEdition: "2026-A",
                flightAirports: ["YSSY"]
            ))
        #expect(result.disposition == .insufficientEvidence)
        #expect(result.suggestedCandidate == nil)
    }

    @Test("keeps same chart ID and edition from separate providers distinct")
    func providerScopedIdentity() {
        let procedure = PDFChartMatchCandidate.Procedure(type: "approach", identifier: "ILS", runway: "34R")
        let first = PDFChartMatchCandidate(
            provider: "provider-a",
            chartID: "same-id",
            airport: "YSSY",
            title: "ILS RWY 34R",
            edition: "2026-A",
            procedure: procedure
        )
        let second = PDFChartMatchCandidate(
            provider: "provider-b",
            chartID: "same-id",
            airport: "YSSY",
            title: "ILS RWY 34R",
            edition: "2026-A",
            procedure: procedure
        )
        let matcher = LocalPDFChartMatcher(candidates: [first, second])
        let result = matcher.match(.init(filename: "YSSY ILS RWY 34R.pdf"))
        #expect(first.id != second.id)
        #expect(result.disposition == .ambiguous)
        #expect(Set(result.rankedCandidates.map(\.candidate.id)) == [first.id, second.id])
    }

    @Test("keeps conflicting filename and metadata ICAO identifiers unlinked")
    func conflictingExplicitAirportsStayUnlinked() throws {
        let corpus = try corpus()
        let matcher = LocalPDFChartMatcher(candidates: corpus.candidates)
        let result = matcher.match(
            .init(
                filename: "YSSY ILS RWY 34R.pdf",
                metadataTitle: "YMML RNP RWY 03",
                flightAirports: ["YSSY", "YMML"]
            ))
        #expect(result.disposition == .noMatch)
        #expect(result.rankedCandidates.isEmpty)
    }

    @Test("keeps conflicting filename and metadata procedure identifiers unlinked")
    func conflictingExplicitProceduresStayUnlinked() throws {
        let corpus = try corpus()
        let matcher = LocalPDFChartMatcher(candidates: corpus.candidates)
        let result = matcher.match(
            .init(
                filename: "YPPH ILS RWY 03.pdf",
                metadataTitle: "YPPH RNP RWY 03"
            ))
        #expect(result.disposition == .noMatch)
        #expect(result.rankedCandidates.isEmpty)
    }
}
