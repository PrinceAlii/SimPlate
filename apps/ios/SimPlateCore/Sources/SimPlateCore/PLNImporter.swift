import Foundation

// Swift port of packages/importers/src/pln.ts: MSFS .PLN import. Reads SimBase.Document >
// FlightPlan.FlightPlan: Title, DepartureID, DestinationID and the ATCWaypoint list (id, WorldPosition,
// RunwayNumberFP, RunwayDesignatorFP, ICAO.ICAOIdent). The file carries no AIRAC cycle, so the route cycle
// comes from `context.airacCycle` when the caller has one.

public enum PLNImporter {
    /// `N33° 56' 46.00",E151° 10' 38.00",+000021.00`. The pattern is the TypeScript one, with ASCII digit and
    /// JavaScript whitespace classes written out, because ICU's `\d` and `\s` match more characters.
    private static let worldPosition: NSRegularExpression = {
        let s = #"[\t\n\u000B\u000C\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]"#
        let d = "[0-9]"
        let pattern =
            "^([NS])\(s){0,3}(\(d){1,2})\(s){0,3}\u{00B0}\(s){0,3}(\(d){1,2})\(s){0,3}'\(s){0,3}(\(d){1,2}(?:\\.\(d){1,12})?)"
            + "\(s){0,3}\"?\(s){0,3},\(s){0,3}([EW])\(s){0,3}(\(d){1,3})\(s){0,3}\u{00B0}\(s){0,3}(\(d){1,2})\(s){0,3}'"
            + "\(s){0,3}(\(d){1,2}(?:\\.\(d){1,12})?)\(s){0,3}\"?\(s){0,3}(?:,\(s){0,3}([+-]?\(d){1,9}(?:\\.\(d){1,6})?))?\\z"
        // The pattern is a constant. A failure here is a programming error caught by the first test run.
        return try! NSRegularExpression(pattern: pattern)
    }()

    /// Parses a world position. Altitude is checked but not returned.
    public static func parseWorldPosition(_ text: String?) -> (lat: Double, lon: Double)? {
        guard let text, text.utf16.count <= 120 else { return nil }
        let upper = trimmedAsJavaScript(text).uppercased()
        let range = NSRange(upper.startIndex..., in: upper)
        guard let match = worldPosition.firstMatch(in: upper, range: range) else { return nil }
        func group(_ index: Int) -> String? {
            guard let r = Range(match.range(at: index), in: upper) else { return nil }
            return String(upper[r])
        }
        guard let northSouth = group(1), let latD = group(2), let latM = group(3), let latS = group(4),
            let eastWest = group(5), let lonD = group(6), let lonM = group(7), let lonS = group(8)
        else { return nil }
        func degrees(_ d: String, _ m: String, _ s: String) -> Double? {
            guard let deg = Double(d), let min = Double(m), let sec = Double(s), min < 60, sec < 60 else { return nil }
            return deg + min / 60 + sec / 3600
        }
        guard let lat = degrees(latD, latM, latS), let lon = degrees(lonD, lonM, lonS), lat <= 90, lon <= 180 else {
            return nil
        }
        return (northSouth == "S" ? -lat : lat, eastWest == "W" ? -lon : lon)
    }

    private static let designators: [String: String] = ["LEFT": "L", "RIGHT": "R", "CENTER": "C"]

    private enum PlanRunway {
        case runway(String?)
        case unusable(detail: String?)
    }

    /// Combines RunwayNumberFP and RunwayDesignatorFP. Absent, water and unusable runways give no runway.
    private static func planRunway(_ waypoint: ImportXMLElement) -> PlanRunway {
        guard let number = waypoint.childText("RunwayNumberFP"), number != "", number != "0" else {
            return .runway(nil)
        }
        let designator = (waypoint.childText("RunwayDesignatorFP") ?? "").uppercased()
        if designator == "WATER" { return .unusable(detail: "WATER") }
        let suffix: String? = designator == "" || designator == "NONE" ? "" : designators[designator]
        if let suffix, let value = ImportFields.normaliseRunway("\(number)\(suffix)") { return .runway(value) }
        return .unusable(detail: ImportFields.cleanLabel("\(number) \(designator)", max: 24))
    }

    public static func importPLN(_ text: String, context: ImportContext) -> ImportResult {
        let bad = ImportFields.checkContext(context)
        if !bad.isEmpty { return .failure(bad) }
        if let tooBig = ImportFields.checkText(text) { return .failure([tooBig]) }
        let root: ImportXMLElement
        switch ImportXML.parse(text) {
        case .failure(let code): return .failure([ImportIssue(code)])
        case .root(let element): root = element
        }
        guard exactlyEqual(root.name, "SimBase.Document"), let plan = root.child("FlightPlan.FlightPlan") else {
            return .failure([ImportIssue(.notPLN)])
        }

        var warnings: [ImportIssue] = []
        let nodes = plan.children(named: "ATCWaypoint")
        if nodes.count > ImportLimits.maxWaypoints {
            return .failure([ImportIssue(.tooManyWaypoints, path: "ATCWaypoint")])
        }

        func identOf(_ waypoint: ImportXMLElement) -> String? {
            ImportFields.cleanLabel(waypoint.attributes["id"])
                ?? ImportFields.cleanLabel((waypoint.child("ICAO") ?? waypoint).childText("ICAOIdent"))
        }
        let first = nodes.first
        let last = nodes.last

        // DepartureID and DestinationID are authoritative. The end waypoints cover files that omit them.
        func endpoint(
            declared: String?,
            fallback: ImportXMLElement?,
            missing: ImportIssueCode,
            invalid: ImportIssueCode,
            path: String
        ) -> (icao: String?, errors: [ImportIssue]) {
            let raw: String?
            if let declared, declared != "" {
                raw = declared
            } else {
                raw = fallback.flatMap(identOf)
            }
            guard let raw, raw != "" else { return (nil, [ImportIssue(missing, path: path)]) }
            if let icao = ImportFields.normaliseICAO(raw) { return (icao, []) }
            return (nil, [ImportIssue(invalid, path: path, detail: ImportFields.excerpt(.string(raw)))])
        }
        let departure = endpoint(
            declared: plan.childText("DepartureID"), fallback: first,
            missing: .departureMissing, invalid: .departureInvalid, path: "DepartureID")
        let destination = endpoint(
            declared: plan.childText("DestinationID"), fallback: last,
            missing: .destinationMissing, invalid: .destinationInvalid, path: "DestinationID")
        guard let departureICAO = departure.icao, let destinationICAO = destination.icao else {
            return .failure(departure.errors + destination.errors)
        }

        var waypoints: [FlightWaypoint] = []
        var departureRunway: String?
        var arrivalRunway: String?
        for (index, waypoint) in nodes.enumerated() {
            let path = "ATCWaypoint[\(index)]"
            let ident = identOf(waypoint)
            let position = parseWorldPosition(waypoint.childText("WorldPosition"))
            guard let ident, let position else {
                warnings.append(ImportIssue(.waypointSkipped, path: path))
                continue
            }
            waypoints.append(FlightWaypoint(ident: ident, lat: position.lat, lon: position.lon))
            // Only the end waypoints carry a plan runway that applies to this route.
            guard waypoint === first || waypoint === last else { continue }
            switch planRunway(waypoint) {
            case .unusable(let detail):
                warnings.append(ImportIssue(.runwaySkipped, path: path, detail: detail))
            case .runway(let value?):
                if waypoint === first, identOf(waypoint)?.uppercased() == departureICAO { departureRunway = value }
                if waypoint === last, identOf(waypoint)?.uppercased() == destinationICAO { arrivalRunway = value }
            case .runway(nil):
                break
            }
        }

        let title = ImportFields.cleanLabel(plan.childText("Title"))
        let airacCycle = context.airacCycle.flatMap { ImportFields.normaliseCycle($0) }

        let flight = FlightAssembly.build(
            RouteParts(
                source: .pln,
                departure: departureICAO,
                destination: destinationICAO,
                alternates: [],
                waypoints: waypoints,
                airacCycle: airacCycle,
                title: title,
                departureRunway: departureRunway,
                arrivalRunway: arrivalRunway
            ),
            context
        )
        return .success(flight: flight, warnings: warnings)
    }
}
