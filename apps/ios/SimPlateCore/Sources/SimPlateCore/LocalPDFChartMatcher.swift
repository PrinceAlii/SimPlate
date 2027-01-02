import Foundation

public struct PDFChartCandidateID: Codable, Equatable, Hashable, Sendable {
    public let provider: String
    public let chartID: String
    public let edition: String

    public init(provider: String, chartID: String, edition: String) {
        self.provider = provider
        self.chartID = chartID
        self.edition = edition
    }
}

/// A catalog adapter record. Entries without an airport identifier should be omitted before matching.
public struct PDFChartMatchCandidate: Codable, Equatable, Hashable, Sendable, Identifiable {
    public struct Procedure: Codable, Equatable, Hashable, Sendable {
        public let type: String
        public let identifier: String?
        public let runway: String?
        public let variant: String?

        public init(type: String, identifier: String? = nil, runway: String? = nil, variant: String? = nil) {
            self.type = type
            self.identifier = identifier
            self.runway = runway
            self.variant = variant
        }
    }

    public let provider: String
    public let chartID: String
    public let airport: String
    public let title: String
    public let edition: String
    public let procedure: Procedure?

    public var id: PDFChartCandidateID { PDFChartCandidateID(provider: provider, chartID: chartID, edition: edition) }

    public init(
        provider: String,
        chartID: String,
        airport: String,
        title: String,
        edition: String,
        procedure: Procedure? = nil
    ) {
        self.provider = provider
        self.chartID = chartID
        self.airport = airport
        self.title = title
        self.edition = edition
        self.procedure = procedure
    }

    private enum CodingKeys: String, CodingKey {
        case provider
        case chartID = "chartId"
        case airport
        case title
        case edition
        case procedure
    }
}

public struct PDFChartMatchInput: Equatable, Sendable {
    public let filename: String
    public let metadataTitle: String?
    public let metadataEdition: String?
    public let flightAirports: [String]

    public init(
        filename: String,
        metadataTitle: String? = nil,
        metadataEdition: String? = nil,
        flightAirports: [String] = []
    ) {
        self.filename = filename
        self.metadataTitle = metadataTitle
        self.metadataEdition = metadataEdition
        self.flightAirports = flightAirports
    }
}

public enum PDFChartMatchDisposition: String, Codable, Equatable, Sendable {
    /// One catalog edition is suggested. The caller must still ask the pilot to confirm the link.
    case suggested
    /// Multiple catalog editions remain supported by the supplied evidence.
    case ambiguous
    /// One candidate remains, but the supplied evidence does not identify a procedure, runway, or variant.
    case insufficientEvidence
    /// No supplied catalog edition is supported by the supplied evidence.
    case noMatch
}

public enum PDFChartMatchEvidenceKind: String, Codable, Equatable, Sendable {
    case airport
    case procedureIdentifier
    case procedureType
    case runway
    case variant
    case edition
}

public enum PDFChartMatchEvidenceSource: String, Codable, Equatable, Sendable {
    case filename
    case metadataTitle
    case metadataEdition
    case flightAirports
}

public struct PDFChartMatchEvidence: Codable, Equatable, Hashable, Sendable {
    public let kind: PDFChartMatchEvidenceKind
    public let source: PDFChartMatchEvidenceSource
    public let value: String

    public init(kind: PDFChartMatchEvidenceKind, source: PDFChartMatchEvidenceSource, value: String) {
        self.kind = kind
        self.source = source
        self.value = value
    }
}

public struct RankedPDFChartCandidate: Codable, Equatable, Sendable, Identifiable {
    public let candidate: PDFChartMatchCandidate
    public let score: Int
    public let evidence: [PDFChartMatchEvidence]

    public var id: PDFChartCandidateID { candidate.id }

    public init(candidate: PDFChartMatchCandidate, score: Int, evidence: [PDFChartMatchEvidence]) {
        self.candidate = candidate
        self.score = score
        self.evidence = evidence
    }
}

public struct PDFChartMatchResult: Codable, Equatable, Sendable {
    public let disposition: PDFChartMatchDisposition
    public let rankedCandidates: [RankedPDFChartCandidate]

    /// A suggestion is not a link. The caller must preserve the pilot confirmation step.
    public var suggestedCandidate: PDFChartMatchCandidate? {
        guard disposition == .suggested else { return nil }
        return rankedCandidates.first?.candidate
    }

    public init(disposition: PDFChartMatchDisposition, rankedCandidates: [RankedPDFChartCandidate]) {
        self.disposition = disposition
        self.rankedCandidates = rankedCandidates
    }
}

/// Local, deterministic matching against candidates already supplied by a catalog.
/// File names and PDF metadata are treated only as data and are never interpreted as instructions.
public struct LocalPDFChartMatcher: Sendable {
    private struct RunwayMention: Equatable {
        let number: String
        let side: String?
        let source: PDFChartMatchEvidenceSource
    }

    private struct VariantMention: Equatable {
        let value: String
        let source: PDFChartMatchEvidenceSource
    }

    private struct CandidateEvaluation {
        let ranked: RankedPDFChartCandidate
    }

    private let candidates: [PDFChartMatchCandidate]

    public init(candidates: [PDFChartMatchCandidate]) {
        var seen = Set<PDFChartCandidateID>()
        self.candidates = candidates.filter { seen.insert($0.id).inserted }
    }

    public func match(_ input: PDFChartMatchInput) -> PDFChartMatchResult {
        guard !candidates.isEmpty else {
            return PDFChartMatchResult(disposition: .noMatch, rankedCandidates: [])
        }

        let filenameTokens = Self.tokens(input.filename)
        let metadataTokens = Self.tokens(input.metadataTitle ?? "")
        let filenameTokenSet = Set(filenameTokens)
        let metadataTokenSet = Set(metadataTokens)
        let knownAirports = Set(candidates.map { $0.airport.uppercased() })
        let identifiers = Set(candidates.compactMap { $0.procedure?.identifier }.map { $0.uppercased() })
            .union(["ILS", "RNP", "VOR", "NDB", "LOC", "RNAV", "DME", "TACAN", "GNSS", "GPS", "LDA", "SDF"])
        let filenameAirports = Self.airportCodes(
            in: input.filename, knownAirports: knownAirports, identifiers: identifiers)
        let metadataAirports = Self.airportCodes(
            in: input.metadataTitle ?? "", knownAirports: knownAirports, identifiers: identifiers)
        let flightAirports = Set(
            input.flightAirports.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() })

        let airportSignalGroups = [filenameAirports, metadataAirports, flightAirports].filter { !$0.isEmpty }
        guard let airports = Self.consistentIntersection(airportSignalGroups), !airports.isEmpty else {
            return PDFChartMatchResult(disposition: .noMatch, rankedCandidates: [])
        }

        let filenameIdentifiers = filenameTokenSet.intersection(identifiers)
        let metadataIdentifiers = metadataTokenSet.intersection(identifiers)
        let identifierSignalGroups = [filenameIdentifiers, metadataIdentifiers].filter { !$0.isEmpty }
        guard let identifierSignals = Self.consistentIntersection(identifierSignalGroups) else {
            return PDFChartMatchResult(disposition: .noMatch, rankedCandidates: [])
        }

        let filenameTypes = Self.procedureTypes(in: filenameTokens)
        let metadataTypes = Self.procedureTypes(in: metadataTokens)
        let procedureTypeSignalGroups = [filenameTypes, metadataTypes].filter { !$0.isEmpty }
        guard let procedureTypeSignals = Self.consistentIntersection(procedureTypeSignalGroups) else {
            return PDFChartMatchResult(disposition: .noMatch, rankedCandidates: [])
        }

        let filenameRunways = Self.runwayMentions(in: input.filename, source: .filename)
        let metadataRunways = Self.runwayMentions(in: input.metadataTitle ?? "", source: .metadataTitle)
        let runwayGroups = [filenameRunways, metadataRunways].filter { !$0.isEmpty }

        let filenameVariants = Self.variantMentions(in: filenameTokens, identifiers: identifiers, source: .filename)
        let metadataVariants = Self.variantMentions(
            in: metadataTokens, identifiers: identifiers, source: .metadataTitle)
        let variantGroups = [filenameVariants, metadataVariants].filter { !$0.isEmpty }

        let filenameEditionMarker = Self.hasEditionMarker(in: filenameTokens)
        let metadataTitleEditionMarker = Self.hasEditionMarker(in: metadataTokens)
        let suppliedEdition = input.metadataEdition?.trimmingCharacters(in: .whitespacesAndNewlines)
        let metadataEditionMarker = suppliedEdition?.isEmpty == false
        let hasEditionMarker = filenameEditionMarker || metadataTitleEditionMarker || metadataEditionMarker

        let evaluated = candidates.compactMap { candidate -> CandidateEvaluation? in
            guard airports.contains(candidate.airport.uppercased()) else { return nil }

            let procedure = candidate.procedure
            if !identifierSignals.isEmpty {
                guard let identifier = procedure?.identifier?.uppercased(), identifierSignals.contains(identifier)
                else { return nil }
            }
            if !procedureTypeSignals.isEmpty {
                guard let type = procedure?.type.lowercased(), procedureTypeSignals.contains(type) else { return nil }
            }

            let candidateRunway = procedure?.runway.flatMap(Self.normalizedRunway)
            let matchedRunwayGroups = runwayGroups.map { group in
                group.filter { mention in
                    guard let candidateRunway else { return false }
                    if let side = mention.side {
                        return candidateRunway == mention.number + side
                    }
                    return candidateRunway == mention.number
                        || ["L", "R", "C"].contains(where: { candidateRunway == mention.number + $0 })
                }
            }
            if matchedRunwayGroups.contains(where: \.isEmpty) { return nil }
            let matchedRunways = matchedRunwayGroups.flatMap { $0 }

            let candidateVariant = procedure?.variant?.uppercased()
            let matchedVariantGroups = variantGroups.map { group in
                group.filter { $0.value == candidateVariant }
            }
            if matchedVariantGroups.contains(where: \.isEmpty) { return nil }
            let matchedVariants = matchedVariantGroups.flatMap { $0 }

            let candidateEditionMatchesFilename = Self.containsEdition(candidate.edition, in: filenameTokens)
            let candidateEditionMatchesMetadataTitle = Self.containsEdition(candidate.edition, in: metadataTokens)
            let candidateEditionMatchesMetadata =
                suppliedEdition.map {
                    Self.normalizedEdition(candidate.edition) == Self.normalizedEdition($0)
                } ?? false
            if hasEditionMarker {
                if filenameEditionMarker && !candidateEditionMatchesFilename { return nil }
                if metadataTitleEditionMarker && !candidateEditionMatchesMetadataTitle { return nil }
                if metadataEditionMarker && !candidateEditionMatchesMetadata { return nil }
            }

            var evidence: [PDFChartMatchEvidence] = []
            if filenameAirports.contains(candidate.airport.uppercased()) {
                evidence.append(.init(kind: .airport, source: .filename, value: candidate.airport.uppercased()))
            }
            if metadataAirports.contains(candidate.airport.uppercased()) {
                evidence.append(.init(kind: .airport, source: .metadataTitle, value: candidate.airport.uppercased()))
            }
            if flightAirports.contains(candidate.airport.uppercased()) {
                evidence.append(.init(kind: .airport, source: .flightAirports, value: candidate.airport.uppercased()))
            }

            if let identifier = procedure?.identifier?.uppercased() {
                if filenameIdentifiers.contains(identifier) {
                    evidence.append(.init(kind: .procedureIdentifier, source: .filename, value: identifier))
                }
                if metadataIdentifiers.contains(identifier) {
                    evidence.append(.init(kind: .procedureIdentifier, source: .metadataTitle, value: identifier))
                }
            }
            if let type = procedure?.type.lowercased() {
                if filenameTypes.contains(type) {
                    evidence.append(.init(kind: .procedureType, source: .filename, value: type))
                }
                if metadataTypes.contains(type) {
                    evidence.append(.init(kind: .procedureType, source: .metadataTitle, value: type))
                }
            }

            if let runway = procedure?.runway.flatMap(Self.normalizedRunway) {
                for mention in matchedRunways {
                    evidence.append(.init(kind: .runway, source: mention.source, value: runway))
                }
            }
            if let candidateVariant {
                for mention in matchedVariants {
                    evidence.append(.init(kind: .variant, source: mention.source, value: candidateVariant))
                }
            }
            if candidateEditionMatchesFilename {
                evidence.append(.init(kind: .edition, source: .filename, value: candidate.edition))
            }
            if candidateEditionMatchesMetadataTitle {
                evidence.append(.init(kind: .edition, source: .metadataTitle, value: candidate.edition))
            }
            if candidateEditionMatchesMetadata {
                evidence.append(.init(kind: .edition, source: .metadataEdition, value: candidate.edition))
            }

            let uniqueEvidence = Array(Set(evidence)).sorted {
                if $0.kind.rawValue != $1.kind.rawValue { return $0.kind.rawValue < $1.kind.rawValue }
                if $0.source.rawValue != $1.source.rawValue { return $0.source.rawValue < $1.source.rawValue }
                return $0.value < $1.value
            }
            let score = uniqueEvidence.reduce(0) { $0 + Self.score(for: $1) }
            return CandidateEvaluation(
                ranked: RankedPDFChartCandidate(candidate: candidate, score: score, evidence: uniqueEvidence))
        }

        let ranked = evaluated.map(\.ranked).sorted {
            if $0.score != $1.score { return $0.score > $1.score }
            if $0.candidate.airport != $1.candidate.airport { return $0.candidate.airport < $1.candidate.airport }
            if $0.candidate.chartID != $1.candidate.chartID { return $0.candidate.chartID < $1.candidate.chartID }
            if $0.candidate.edition != $1.candidate.edition { return $0.candidate.edition < $1.candidate.edition }
            return $0.candidate.provider < $1.candidate.provider
        }

        let disposition: PDFChartMatchDisposition
        if ranked.isEmpty {
            disposition = .noMatch
        } else if ranked.count > 1 {
            disposition = .ambiguous
        } else if ranked[0].evidence.contains(where: { $0.kind != .airport && $0.kind != .edition }) {
            disposition = .suggested
        } else {
            disposition = .insufficientEvidence
        }
        return PDFChartMatchResult(disposition: disposition, rankedCandidates: ranked)
    }

    private static func tokens(_ text: String) -> [String] {
        text.uppercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
    }

    private static func isICAOCode(_ token: String) -> Bool {
        token.utf8.count == 4 && token.utf8.allSatisfy { (65...90).contains($0) }
    }

    private static func airportCodes(in text: String, knownAirports: Set<String>, identifiers: Set<String>) -> Set<
        String
    > {
        let tokens = text.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
        let uppercaseTokens = tokens.map { $0.uppercased() }
        let tokenSet = Set(uppercaseTokens)
        let hasProcedureContext =
            !tokenSet.intersection(identifiers).isEmpty || !procedureTypes(in: uppercaseTokens).isEmpty
            || !runwayMentions(in: text, source: .filename).isEmpty
        return Set(
            tokens.compactMap { token in
                let normalized = token.uppercased()
                if knownAirports.contains(normalized) { return normalized }
                guard hasProcedureContext, isICAOCode(normalized) else { return nil }
                return normalized
            })
    }

    private static func consistentIntersection(_ groups: [Set<String>]) -> Set<String>? {
        guard let first = groups.first else { return [] }
        let intersection = groups.dropFirst().reduce(first) { $0.intersection($1) }
        return intersection.isEmpty ? nil : intersection
    }

    private static func procedureTypes(in tokens: [String]) -> Set<String> {
        let knownTypes: [String: String] = [
            "APPROACH": "approach",
            "SID": "sid",
            "STAR": "star",
        ]
        var result = Set(tokens.compactMap { knownTypes[$0] })
        if tokens.contains("AIRPORT") && tokens.contains("DIAGRAM") {
            result.insert("airport_diagram")
        }
        return result
    }

    private static func runwayMentions(in text: String, source: PDFChartMatchEvidenceSource) -> [RunwayMention] {
        guard
            let expression = try? NSRegularExpression(
                pattern: #"(?<![A-Z0-9])(?:0?[1-9]|[12][0-9]|3[0-6])[LRC]?(?![A-Z0-9])"#,
                options: [.caseInsensitive]
            )
        else { return [] }

        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return expression.matches(in: text, range: range).compactMap { result in
            guard let matchRange = Range(result.range, in: text),
                let normalized = normalizedRunway(String(text[matchRange]))
            else { return nil }
            return RunwayMention(
                number: String(normalized.prefix(2)), side: normalized.count == 3 ? String(normalized.suffix(1)) : nil,
                source: source)
        }
    }

    private static func normalizedRunway(_ runway: String) -> String? {
        let value = runway.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard let match = value.range(of: #"^(0?[1-9]|[12][0-9]|3[0-6])([LRC]?)$"#, options: .regularExpression) else {
            return nil
        }
        let matched = String(value[match])
        let digits = String(matched.prefix { $0.isNumber })
        guard let number = Int(digits) else { return nil }
        return String(format: "%02d", number) + String(matched.dropFirst(digits.count))
    }

    private static func variantMentions(
        in tokens: [String],
        identifiers: Set<String>,
        source: PDFChartMatchEvidenceSource
    ) -> [VariantMention] {
        // Token adjacency matters: ordinary letters elsewhere in a filename are not variants.
        var mentions: [VariantMention] = []
        for index in tokens.indices where identifiers.contains(tokens[index]) {
            let next = tokens.index(after: index)
            guard next < tokens.endIndex else { continue }
            let token = tokens[next]
            if token.count == 1, let character = token.first, character.isLetter {
                mentions.append(VariantMention(value: token, source: source))
            }
        }
        return mentions
    }

    private static func hasEditionMarker(in tokens: [String]) -> Bool {
        if tokens.contains(where: { $0.range(of: #"^20\d{2}[A-Z]$"#, options: .regularExpression) != nil }) {
            return true
        }
        for index in tokens.indices where tokens[index].range(of: #"^20\d{2}$"#, options: .regularExpression) != nil {
            let next = tokens.index(after: index)
            if next < tokens.endIndex && tokens[next].count == 1 && tokens[next].first?.isLetter == true {
                return true
            }
        }
        return false
    }

    private static func containsEdition(_ edition: String, in tokens: [String]) -> Bool {
        let normalized = normalizedEdition(edition)
        guard !normalized.isEmpty else { return false }
        for start in tokens.indices {
            var joined = ""
            var index = start
            while index < tokens.endIndex && joined.count < normalized.count {
                joined += normalizedEdition(tokens[index])
                if joined == normalized { return true }
                if !normalized.hasPrefix(joined) { break }
                index = tokens.index(after: index)
            }
        }
        return false
    }

    private static func normalizedEdition(_ edition: String) -> String {
        String(edition.uppercased().filter { $0.isLetter || $0.isNumber })
    }

    private static func score(for evidence: PDFChartMatchEvidence) -> Int {
        switch (evidence.kind, evidence.source) {
        case (.airport, .filename): 100
        case (.airport, .metadataTitle): 90
        case (.airport, .flightAirports): 25
        case (.airport, .metadataEdition): 0
        case (.procedureIdentifier, _): 50
        case (.procedureType, _): 20
        case (.runway, _): 35
        case (.variant, _): 20
        case (.edition, .filename): 60
        case (.edition, .metadataTitle): 55
        case (.edition, .metadataEdition): 65
        case (.edition, .flightAirports): 0
        }
    }
}
