import Foundation

// Swift port of packages/importers/src/manual.ts: manual airport entry. Departure, destination and optional
// alternates, waypoints, title and runways. Values are checked as if they came from a file, because the
// fields of a form can hold anything.

public struct ManualRouteInput: Equatable, Sendable {
    public var departure: String
    public var destination: String
    public var alternates: [String]
    public var waypoints: [FlightWaypoint]
    public var title: String?
    public var departureRunway: String?
    public var arrivalRunway: String?

    public init(
        departure: String,
        destination: String,
        alternates: [String] = [],
        waypoints: [FlightWaypoint] = [],
        title: String? = nil,
        departureRunway: String? = nil,
        arrivalRunway: String? = nil
    ) {
        self.departure = departure
        self.destination = destination
        self.alternates = alternates
        self.waypoints = waypoints
        self.title = title
        self.departureRunway = departureRunway
        self.arrivalRunway = arrivalRunway
    }
}

public enum ManualRouteImporter {
    public static func importRoute(_ input: ManualRouteInput, context: ImportContext) -> ImportResult {
        let bad = ImportFields.checkContext(context)
        if !bad.isEmpty { return .failure(bad) }

        var errors: [ImportIssue] = []
        var warnings: [ImportIssue] = []

        func airport(_ raw: String, missing: ImportIssueCode, invalid: ImportIssueCode, path: String) -> String? {
            if raw.isEmpty {
                errors.append(ImportIssue(missing, path: path))
                return nil
            }
            let icao = ImportFields.normaliseICAO(raw)
            if icao == nil {
                errors.append(ImportIssue(invalid, path: path, detail: ImportFields.excerpt(.string(raw))))
            }
            return icao
        }
        let departure = airport(
            input.departure, missing: .departureMissing, invalid: .departureInvalid, path: "departure")
        let destination = airport(
            input.destination, missing: .destinationMissing, invalid: .destinationInvalid, path: "destination")

        if input.alternates.count > ImportLimits.maxAlternates {
            errors.append(ImportIssue(.tooManyAlternates, path: "alternates"))
        }
        if input.waypoints.count > ImportLimits.maxWaypoints {
            errors.append(ImportIssue(.tooManyWaypoints, path: "waypoints"))
        }
        guard errors.isEmpty, let departure, let destination else { return .failure(errors, warnings) }

        var alternates: [String] = []
        for (index, raw) in input.alternates.enumerated() {
            if let icao = ImportFields.normaliseICAO(raw) {
                if !alternates.contains(icao) { alternates.append(icao) }
            } else {
                warnings.append(
                    ImportIssue(
                        .alternateSkipped, path: "alternates[\(index)]", detail: ImportFields.excerpt(.string(raw))))
            }
        }

        var waypoints: [FlightWaypoint] = []
        for (index, waypoint) in input.waypoints.enumerated() {
            if let ident = ImportFields.cleanLabel(waypoint.ident),
                let position = ImportFields.latLon(waypoint.lat, waypoint.lon)
            {
                waypoints.append(FlightWaypoint(ident: ident, lat: position.lat, lon: position.lon))
            } else {
                warnings.append(ImportIssue(.waypointSkipped, path: "waypoints[\(index)]"))
            }
        }

        func runway(_ raw: String?, path: String) -> String? {
            guard let raw, !raw.isEmpty else { return nil }
            let runway = ImportFields.normaliseRunway(raw)
            if runway == nil {
                warnings.append(ImportIssue(.runwaySkipped, path: path, detail: ImportFields.excerpt(.string(raw))))
            }
            return runway
        }
        let departureRunway = runway(input.departureRunway, path: "departureRunway")
        let arrivalRunway = runway(input.arrivalRunway, path: "arrivalRunway")

        let flight = FlightAssembly.build(
            RouteParts(
                source: .manual,
                departure: departure,
                destination: destination,
                alternates: alternates,
                waypoints: waypoints,
                airacCycle: context.airacCycle.map(trimmedAsJavaScript),
                title: ImportFields.cleanLabel(input.title),
                departureRunway: departureRunway,
                arrivalRunway: arrivalRunway
            ),
            context
        )
        return .success(flight: flight, warnings: warnings)
    }
}
