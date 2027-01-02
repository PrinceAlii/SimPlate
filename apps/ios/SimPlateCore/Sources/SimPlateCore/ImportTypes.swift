import Foundation

// Swift port of packages/importers/src/types.ts, limits.ts and flight.ts (task 3.2, R6.2).
// The importers read no clock, generate no ids and make no network calls. They return codes only,
// so the caller maps each code to authored text and never shows file content as a message.
// The synthetic fixtures are packages/importers/fixtures, read in place by the tests.

/// Hard limits applied to every untrusted input. Exceeding one rejects the import.
public enum ImportLimits {
    /// Input length in UTF-16 code units. A SimBrief OFP with a full navlog is well under 2 MB.
    public static let maxInputChars = 4 * 1024 * 1024
    /// Waypoints kept in one route.
    public static let maxWaypoints = 2000
    public static let maxAlternates = 8
    /// Longest identifier or label kept from a file, in Unicode code points.
    public static let maxLabelChars = 64
    public static let maxXMLDepth = 48
    public static let maxXMLElements = 100_000
    public static let maxXMLAttributesPerElement = 32
    public static let maxXMLNameChars = 128
}

/// Stable identifiers for the UI to map to authored copy. Raw values match the TypeScript `ISSUE_CODES`.
public enum ImportIssueCode: String, CaseIterable, Sendable {
    // Input shape and limits
    case inputTooLarge = "input_too_large"
    case inputNotText = "input_not_text"
    case inputEmpty = "input_empty"
    case jsonInvalid = "json_invalid"
    case xmlInvalid = "xml_invalid"
    case xmlDoctypeNotAllowed = "xml_doctype_not_allowed"
    case xmlEntityNotAllowed = "xml_entity_not_allowed"
    case xmlLimitExceeded = "xml_limit_exceeded"
    case xmlInvalidCharacter = "xml_invalid_character"
    case formatUnrecognised = "format_unrecognised"
    // Missing or bad fields
    case notSimbriefOFP = "not_simbrief_ofp"
    case notPLN = "not_pln"
    case departureMissing = "departure_missing"
    case destinationMissing = "destination_missing"
    case departureInvalid = "departure_invalid"
    case destinationInvalid = "destination_invalid"
    case flightIdInvalid = "flight_id_invalid"
    case importedAtInvalid = "imported_at_invalid"
    case cycleInvalid = "cycle_invalid"
    case tooManyWaypoints = "too_many_waypoints"
    case tooManyAlternates = "too_many_alternates"
    // Dropped or ignored parts (warnings)
    case cycleMissing = "cycle_missing"
    case waypointSkipped = "waypoint_skipped"
    case alternateSkipped = "alternate_skipped"
    case runwaySkipped = "runway_skipped"
}

/// One problem found while importing. `path` locates it in the input and `detail` is a short, sanitised
/// excerpt of an untrusted value. Neither is meant to be shown as it is.
public struct ImportIssue: Equatable, Sendable {
    public var code: ImportIssueCode
    public var path: String?
    public var detail: String?

    public init(_ code: ImportIssueCode, path: String? = nil, detail: String? = nil) {
        self.code = code
        self.path = path
        self.detail = detail
    }
}

/// Caller-supplied values. The importers read no clock and generate no ids, so they stay pure.
public struct ImportContext: Equatable, Sendable {
    /// Matches `^[A-Za-z0-9_-]{6,64}$`.
    public var flightId: String
    /// RFC 3339 date-time with an offset. Recorded as `route.importedAt`.
    public var importedAt: String
    /// Four-digit AIRAC cycle of the route data. PLN files and manual entries carry no cycle, so the caller
    /// supplies one when it knows it. SimBrief files carry their own and ignore this.
    public var airacCycle: String?

    public init(flightId: String, importedAt: String, airacCycle: String? = nil) {
        self.flightId = flightId
        self.importedAt = importedAt
        self.airacCycle = airacCycle
    }
}

public enum ImportResult: Equatable, Sendable {
    case success(flight: Flight, warnings: [ImportIssue])
    case failure(errors: [ImportIssue], warnings: [ImportIssue])

    public var flight: Flight? {
        if case .success(let flight, _) = self { return flight }
        return nil
    }

    public var warnings: [ImportIssue] {
        switch self {
        case .success(_, let warnings), .failure(_, let warnings): return warnings
        }
    }

    /// Empty for a success.
    public var errors: [ImportIssue] {
        if case .failure(let errors, _) = self { return errors }
        return []
    }

    public var isSuccess: Bool { flight != nil }

    static func failure(_ errors: [ImportIssue], _ warnings: [ImportIssue] = []) -> ImportResult {
        .failure(errors: errors, warnings: warnings)
    }
}

/// What every importer needs to assemble a flight from values that are already checked.
struct RouteParts {
    var source: FlightRouteSource
    var departure: String
    var destination: String
    var alternates: [String]
    var waypoints: [FlightWaypoint]
    var airacCycle: String?
    var title: String?
    var departureRunway: String?
    var arrivalRunway: String?
}

enum FlightAssembly {
    /// Route provenance and cycle are kept on the route. A flight starts in the preflight phase.
    static func build(_ parts: RouteParts, _ context: ImportContext) -> Flight {
        var route = FlightRoute(
            source: parts.source,
            importedAt: context.importedAt,
            departure: parts.departure,
            destination: parts.destination
        )
        var cycles: FlightCycles?
        if let cycle = parts.airacCycle {
            route.airacCycle = cycle
            cycles = FlightCycles(route: cycle)
        }
        if !parts.alternates.isEmpty { route.alternates = parts.alternates }
        if !parts.waypoints.isEmpty { route.waypoints = parts.waypoints }

        var choices = FlightChoices()
        var hasChoice = false
        if let runway = parts.departureRunway, !runway.isEmpty {
            choices.departureRunway = runwayChoice(runway, context)
            hasChoice = true
        }
        if let runway = parts.arrivalRunway, !runway.isEmpty {
            choices.arrivalRunway = runwayChoice(runway, context)
            hasChoice = true
        }
        return Flight(
            flightId: context.flightId,
            title: parts.title ?? "\(parts.departure) to \(parts.destination)",
            route: route,
            cycles: cycles,
            phase: .preflight,
            choices: hasChoice ? choices : nil
        )
    }

    /// An imported runway is the first revision (0), so the pilot's first edit becomes revision 1.
    private static func runwayChoice(_ runway: String, _ context: ImportContext) -> RevisionedChoice {
        RevisionedChoice(value: runway, rev: 0, at: context.importedAt)
    }
}
