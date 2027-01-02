import Foundation

// Private procedure linking, ported from apps/web/src/flight/linking.ts. The flight's open slots (a named
// procedure with no plate) stand in for a catalog: the local matcher compares an imported PDF's file name
// with them and may suggest one. A suggestion is stored as a suggestion. Only the pilot's confirmation links
// a plate. File names are data. They are split into tokens by the matcher and never interpreted.

/// A slot the pilot can still link: it has a label and no confirmed plate.
public struct OpenSlot: Equatable, Sendable {
    public var ref: PinRef
    public var pin: FlightPin
}

public enum FlightSlotLinking {
    private static let approachIdentifiers: Set<String> = [
        "ILS", "RNP", "VOR", "NDB", "LOC", "RNAV", "DME", "TACAN", "GNSS", "GPS", "LDA", "SDF",
    ]
    private static let provider = "flight-slot"

    /// Slots with a label and no confirmed plate, in pin order.
    public static func openSlots(in flight: Flight) -> [OpenSlot] {
        (flight.pins ?? []).filter { $0.linkState != .linked }.map {
            OpenSlot(ref: PinRef(phase: $0.phase, slotLabel: $0.slotLabel), pin: $0)
        }
    }

    /// `text.toUpperCase().split(/[^A-Z0-9]+/).filter(nonEmpty)`
    static func tokens(_ text: String) -> [String] {
        var out: [String] = []
        var current = ""
        for scalar in text.uppercased().unicodeScalars {
            if (scalar.value >= 0x41 && scalar.value <= 0x5A) || (scalar.value >= 0x30 && scalar.value <= 0x39) {
                current.unicodeScalars.append(scalar)
            } else if !current.isEmpty {
                out.append(current)
                current = ""
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }

    /// `^(0?[1-9]|[12][0-9]|3[0-6])[LRC]?$`, with one digit given a leading zero.
    private static func normalisedRunway(_ token: String?) -> String? {
        guard let token else { return nil }
        let bytes = Array(token.utf8)
        var digits = bytes
        var side: UInt8?
        if let last = bytes.last, [0x4C, 0x52, 0x43].contains(last) {
            side = last
            digits.removeLast()
        }
        guard !digits.isEmpty, digits.count <= 2, digits.allSatisfy(isASCIIDigit) else { return nil }
        let number = digits.reduce(0) { $0 * 10 + Int($1 - 0x30) }
        guard number >= 1, number <= 36 else { return nil }
        let padded = number < 10 ? "0\(number)" : "\(number)"
        return padded + (side.map { String(UnicodeScalar($0)) } ?? "")
    }

    /// Reads a label such as `ILS Z RWY 16R` or `SID OLSEN1 RWY 34L` into what the matcher compares.
    public static func procedure(ofLabel label: String, phase: String) -> PDFChartMatchCandidate.Procedure? {
        let parts = tokens(label)
        var runway: String?
        if let at = parts.firstIndex(of: "RWY") {
            runway = normalisedRunway(at + 1 < parts.count ? parts[at + 1] : nil)
        }
        var type = "approach"
        if parts.contains("SID") {
            type = "sid"
        } else if parts.contains("STAR") {
            type = "star"
        } else if !parts.contains(where: approachIdentifiers.contains) && phase != "approach" {
            return nil
        }

        var identifier: String?
        var variant: String?
        if type == "approach" {
            if let at = parts.firstIndex(where: approachIdentifiers.contains) {
                identifier = parts[at]
                if at + 1 < parts.count, parts[at + 1].utf8.count == 1, let letter = parts[at + 1].utf8.first,
                    letter >= 0x41 && letter <= 0x5A
                {
                    variant = parts[at + 1]
                }
            }
        } else {
            identifier = parts.first {
                $0 != "SID" && $0 != "STAR" && $0 != "RWY" && $0.unicodeScalars.count >= 3
                    && normalisedRunway($0) == nil
            }
        }
        return PDFChartMatchCandidate.Procedure(type: type, identifier: identifier, runway: runway, variant: variant)
    }

    /// The airport a slot belongs to. Departure-side phases use the departure airport.
    private static func airport(of phase: String, in flight: Flight) -> String {
        ["preflight", "taxi", "departure"].contains(phase) ? flight.route.departure : flight.route.destination
    }

    /// The edition marker in a file name (`2026A`, `2026-A`), or `unknown`. A private file has no catalog edition
    /// to compare.
    public static func edition(ofFilename filename: String) -> String {
        let parts = tokens(filename)
        func isEditionYear(_ text: String) -> Bool {
            let bytes = Array(text.utf8)
            return bytes.count == 4 && bytes[0] == 0x32 && bytes[1] == 0x30 && isASCIIDigit(bytes[2])
                && isASCIIDigit(bytes[3])
        }
        func isLetter(_ text: String) -> Bool {
            let bytes = Array(text.utf8)
            return bytes.count == 1 && bytes[0] >= 0x41 && bytes[0] <= 0x5A
        }
        for (index, part) in parts.enumerated() {
            let bytes = Array(part.utf8)
            if bytes.count == 5, isEditionYear(String(decoding: bytes[0..<4], as: UTF8.self)),
                bytes[4] >= 0x41 && bytes[4] <= 0x5A
            {
                return part
            }
            if isEditionYear(part), index + 1 < parts.count, isLetter(parts[index + 1]) {
                return part + parts[index + 1]
            }
        }
        return "unknown"
    }

    private static func slotKey(_ ref: PinRef) -> String {
        let data = (try? JSONEncoder().encode([ref.phase, ref.slotLabel])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    private static func candidate(for flight: Flight, slot: OpenSlot, edition: String) -> PDFChartMatchCandidate {
        PDFChartMatchCandidate(
            provider: provider,
            chartID: slotKey(slot.ref),
            airport: airport(of: slot.ref.phase, in: flight),
            title: slot.ref.slotLabel,
            edition: edition,
            procedure: procedure(ofLabel: slot.ref.slotLabel, phase: slot.ref.phase)
        )
    }

    /// The one open slot the matcher supports for this file name, or nil. Several matches, too little evidence or
    /// no match all give nil, and the pilot links by hand.
    public static func suggestedSlot(
        for filename: String,
        in flight: Flight,
        among slots: [OpenSlot]? = nil
    ) -> PinRef? {
        let candidates = slots ?? openSlots(in: flight)
        if candidates.isEmpty { return nil }
        let edition = edition(ofFilename: filename)
        let matcher = LocalPDFChartMatcher(
            candidates: candidates.map { candidate(for: flight, slot: $0, edition: edition) })
        let airports = [flight.route.departure, flight.route.destination] + (flight.route.alternates ?? [])
        let result = matcher.match(PDFChartMatchInput(filename: filename, flightAirports: airports))
        guard let suggested = result.suggestedCandidate else { return nil }
        return candidates.first { exactlyEqual(slotKey($0.ref), suggested.chartID) }?.ref
    }

    /// Whether the matcher supports this file name for this slot. Used to mark rows when the pilot searches.
    public static func filename(_ filename: String, suggests ref: PinRef, in flight: Flight) -> Bool {
        guard let slot = openSlots(in: flight).first(where: { exactlyEqual(slotKey($0.ref), slotKey(ref)) }) else {
            return false
        }
        return suggestedSlot(for: filename, in: flight, among: [slot]) != nil
    }
}
