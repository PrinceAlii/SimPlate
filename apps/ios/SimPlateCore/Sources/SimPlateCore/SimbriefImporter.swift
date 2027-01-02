import Foundation

// Swift port of packages/importers/src/simbrief.ts: SimBrief OFP import from JSON or XML text that a
// caller already holds. Fetching an OFP is a separate concern and is not part of this file.
//
// Fields read (same names in JSON and XML): origin.icao_code, origin.plan_rwy, destination.icao_code,
// destination.plan_rwy, alternate.icao_code, navlog.fix[].ident/pos_lat/pos_long and params.airac.
// Everything else in the OFP is ignored.

public enum SimbriefImporter {
    /// Top-of-climb and top-of-descent markers are computed points, not route waypoints.
    private static let computedPoints: Set<String> = ["TOC", "TOD"]

    public static func importJSON(_ text: String, context: ImportContext) -> ImportResult {
        let bad = ImportFields.checkContext(context)
        if !bad.isEmpty { return .failure(bad) }
        if let tooBig = ImportFields.checkText(text) { return .failure([tooBig]) }
        // JSON.parse refuses a leading byte order mark, so this does too.
        if text.unicodeScalars.first == "\u{FEFF}" { return .failure([ImportIssue(.jsonInvalid)]) }
        guard let parsed = ImportJSON.parse(text) else { return .failure([ImportIssue(.jsonInvalid)]) }
        return map(parsed, context)
    }

    public static func importXML(_ text: String, context: ImportContext) -> ImportResult {
        let bad = ImportFields.checkContext(context)
        if !bad.isEmpty { return .failure(bad) }
        if let tooBig = ImportFields.checkText(text) { return .failure([tooBig]) }
        switch ImportXML.parse(text) {
        case .failure(let code):
            return .failure([ImportIssue(code)])
        case .root(let root):
            guard exactlyEqual(root.name, "OFP") else { return .failure([ImportIssue(.notSimbriefOFP)]) }
            return map(ImportTree.value(of: root), context)
        }
    }

    /// Picks the parser from the first character: `{` is JSON and `<` is XML.
    public static func importOFP(_ text: String, context: ImportContext) -> ImportResult {
        if let tooBig = ImportFields.checkText(text) { return .failure([tooBig]) }
        var scalars = Substring(text).unicodeScalars
        if scalars.first == "\u{FEFF}" { scalars = scalars.dropFirst() }
        switch scalars.first(where: { !isJavaScriptWhitespace($0) }) {
        case "{": return importJSON(text, context: context)
        case "<": return importXML(text, context: context)
        default: return .failure([ImportIssue(.formatUnrecognised)])
        }
    }

    private struct AirportNode {
        let node: JSONValue?
        let raw: JSONValue?
        let icao: String?
    }

    private static func airport(_ root: JSONValue, _ key: String) -> AirportNode {
        let node = ImportTree.prop(root, key)
        let raw = ImportTree.prop(node, "icao_code")
        return AirportNode(node: node, raw: raw, icao: ImportFields.normaliseICAO(raw))
    }

    private static func isMissing(_ raw: JSONValue?) -> Bool {
        raw == nil || raw == .string("")
    }

    private static func map(_ parsed: JSONValue, _ context: ImportContext) -> ImportResult {
        let root = parsed
        guard ImportTree.record(root) != nil,
            ImportTree.record(ImportTree.prop(root, "origin")) != nil
                || ImportTree.record(ImportTree.prop(root, "destination")) != nil
        else { return .failure([ImportIssue(.notSimbriefOFP)]) }

        var errors: [ImportIssue] = []
        var warnings: [ImportIssue] = []

        let departure = airport(root, "origin")
        let destination = airport(root, "destination")
        if departure.icao == nil {
            let detail = ImportFields.excerpt(departure.raw)
            errors.append(
                isMissing(departure.raw)
                    ? ImportIssue(.departureMissing, path: "origin.icao_code")
                    : ImportIssue(.departureInvalid, path: "origin.icao_code", detail: detail))
        }
        if destination.icao == nil {
            let detail = ImportFields.excerpt(destination.raw)
            errors.append(
                isMissing(destination.raw)
                    ? ImportIssue(.destinationMissing, path: "destination.icao_code")
                    : ImportIssue(.destinationInvalid, path: "destination.icao_code", detail: detail))
        }

        let fixes = ImportTree.list(ImportTree.prop(ImportTree.prop(root, "navlog"), "fix"))
        if fixes.count > ImportLimits.maxWaypoints { errors.append(ImportIssue(.tooManyWaypoints, path: "navlog.fix")) }
        let alternateNodes = ImportTree.list(ImportTree.prop(root, "alternate"))
        if alternateNodes.count > ImportLimits.maxAlternates {
            errors.append(ImportIssue(.tooManyAlternates, path: "alternate"))
        }
        guard errors.isEmpty, let departureICAO = departure.icao, let destinationICAO = destination.icao else {
            return .failure(errors, warnings)
        }

        var waypoints: [FlightWaypoint] = []
        for (index, fix) in fixes.enumerated() {
            let ident = ImportFields.cleanLabel(ImportTree.prop(fix, "ident"))
            if let ident, computedPoints.contains(ident.uppercased()) { continue }
            let position = ImportFields.latLon(ImportTree.prop(fix, "pos_lat"), ImportTree.prop(fix, "pos_long"))
            guard let ident, let position else {
                warnings.append(ImportIssue(.waypointSkipped, path: "navlog.fix[\(index)]"))
                continue
            }
            waypoints.append(FlightWaypoint(ident: ident, lat: position.lat, lon: position.lon))
        }

        var alternates: [String] = []
        for (index, node) in alternateNodes.enumerated() {
            let raw = ImportTree.prop(node, "icao_code")
            if isMissing(raw) { continue }
            if let icao = ImportFields.normaliseICAO(raw) {
                if !alternates.contains(icao) { alternates.append(icao) }
            } else {
                warnings.append(
                    ImportIssue(.alternateSkipped, path: "alternate[\(index)]", detail: ImportFields.excerpt(raw)))
            }
        }

        let rawCycle = ImportTree.prop(ImportTree.prop(root, "params"), "airac")
        let airacCycle = ImportFields.normaliseCycle(rawCycle)
        if airacCycle == nil {
            warnings.append(
                isMissing(rawCycle)
                    ? ImportIssue(.cycleMissing, path: "params.airac")
                    : ImportIssue(.cycleInvalid, path: "params.airac", detail: ImportFields.excerpt(rawCycle)))
        }

        func runway(_ airport: AirportNode, _ path: String) -> String? {
            let raw = ImportTree.prop(airport.node, "plan_rwy")
            if isMissing(raw) { return nil }
            let runway = ImportFields.normaliseRunway(raw)
            if runway == nil {
                warnings.append(ImportIssue(.runwaySkipped, path: path, detail: ImportFields.excerpt(raw)))
            }
            return runway
        }
        let departureRunway = runway(departure, "origin.plan_rwy")
        let arrivalRunway = runway(destination, "destination.plan_rwy")

        let flight = FlightAssembly.build(
            RouteParts(
                source: .simbrief,
                departure: departureICAO,
                destination: destinationICAO,
                alternates: alternates,
                waypoints: waypoints,
                airacCycle: airacCycle,
                departureRunway: departureRunway,
                arrivalRunway: arrivalRunway
            ),
            context
        )
        return .success(flight: flight, warnings: warnings)
    }
}
