import Foundation
import Testing

@testable import SimPlateCore

// The Swift importers must behave like packages/importers. These tests repeat the cases of the TypeScript
// suite (simbrief, pln, manual and security tests) against the same synthetic fixtures, read in place.
// Set SIMPLATE_IMPORTER_FIXTURES_DIR to read another checkout.

enum ImporterFixtures {
    static let directory: URL = {
        if let override = ProcessInfo.processInfo.environment["SIMPLATE_IMPORTER_FIXTURES_DIR"] {
            return URL(fileURLWithPath: override)
        }
        var url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while url.path != "/" {
            let candidate = url.appendingPathComponent("packages/importers/fixtures")
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            url.deleteLastPathComponent()
        }
        fatalError("packages/importers/fixtures not found above \(#filePath)")
    }()

    static func text(_ name: String) -> String {
        do {
            return try String(contentsOf: directory.appendingPathComponent(name), encoding: .utf8)
        } catch {
            fatalError("cannot read \(name): \(error)")
        }
    }

    static let context = ImportContext(flightId: "flt_test01", importedAt: "2026-12-30T00:00:00Z")
}

private let ctx = ImporterFixtures.context

/// Asserts the import succeeded and the flight passes flight.schema.json.
private func validFlight(_ result: ImportResult, sourceLocation: SourceLocation = #_sourceLocation) throws -> Flight {
    let flight = try #require(result.flight, "import failed: \(result.errors)", sourceLocation: sourceLocation)
    #expect(try DomainVectors.validate(.flight, flight) == .valid, sourceLocation: sourceLocation)
    return flight
}

private func codes(_ result: ImportResult) -> [String] {
    result.errors.map(\.code.rawValue)
}

private func warningPaths(_ result: ImportResult) -> [String?] {
    result.warnings.map(\.path)
}

private func json(_ object: Any) -> String {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    return String(decoding: data, as: UTF8.self)
}

@Suite("SimBrief OFP import (synthetic fixtures)")
struct SimbriefImporterTests {
    private let jsonText = ImporterFixtures.text("simbrief-ofp.synthetic.json")
    private let xmlText = ImporterFixtures.text("simbrief-ofp.synthetic.xml")

    @Test("imports the JSON fixture with provenance, cycle, alternates, runways and route")
    func jsonFixture() throws {
        let result = SimbriefImporter.importJSON(jsonText, context: ctx)
        let flight = try validFlight(result)
        #expect(flight.route.source == .simbrief)
        #expect(flight.route.importedAt == ctx.importedAt)
        #expect(flight.route.airacCycle == "2613")
        #expect(flight.cycles == FlightCycles(route: "2613"))
        #expect(flight.route.departure == "YSSY")
        #expect(flight.route.destination == "YMML")
        #expect(flight.route.alternates == ["YMAV"])
        #expect(
            flight.route.waypoints?.map(\.ident) == ["YSSY", "SYNAA", "SYNBB", "SYNCC", "SYNDD", "SYNEE", "YMML"])
        #expect(flight.route.waypoints?[1] == FlightWaypoint(ident: "SYNAA", lat: -34.2, lon: 150.95))
        #expect(flight.choices?.departureRunway == RevisionedChoice(value: "34L", rev: 0, at: ctx.importedAt))
        #expect(flight.choices?.arrivalRunway?.value == "16")
        #expect(flight.phase == .preflight)
        #expect(flight.flightId == ctx.flightId)
        #expect(flight.title == "YSSY to YMML")
        #expect(result.warnings.isEmpty)
    }

    @Test("gives the XML fixture the same flight as the JSON fixture")
    func xmlMatchesJSON() throws {
        let a = try validFlight(SimbriefImporter.importJSON(jsonText, context: ctx))
        let b = try validFlight(SimbriefImporter.importXML(xmlText, context: ctx))
        #expect(a == b)
    }

    @Test("picks the parser from the content")
    func sniffs() throws {
        #expect(try validFlight(SimbriefImporter.importOFP(jsonText, context: ctx)).route.source == .simbrief)
        #expect(
            try validFlight(SimbriefImporter.importOFP("\u{FEFF}\n\(xmlText)", context: ctx)).route.source == .simbrief)
        #expect(codes(SimbriefImporter.importOFP("hello", context: ctx)) == ["format_unrecognised"])
    }

    @Test("imports a single-fix XML navlog and several alternates")
    func singleFixXML() throws {
        let xml = """
            <OFP><origin><icao_code>YSSY</icao_code></origin><destination><icao_code>YMML</icao_code></destination>
              <alternate><icao_code>YMAV</icao_code></alternate><alternate><icao_code>ymml</icao_code></alternate>
              <navlog><fix><ident>SYNAA</ident><pos_lat>-34.2</pos_lat><pos_long>150.9</pos_long></fix></navlog></OFP>
            """
        let flight = try validFlight(SimbriefImporter.importXML(xml, context: ctx))
        #expect(flight.route.alternates == ["YMAV", "YMML"])
        #expect(flight.route.waypoints?.count == 1)
    }

    @Test("accepts an array of alternates in JSON")
    func alternateArray() throws {
        let doc: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"],
            "alternate": [["icao_code": "YMAV"], ["icao_code": "YSCB"]],
        ]
        let flight = try validFlight(SimbriefImporter.importJSON(json(doc), context: ctx))
        #expect(flight.route.alternates == ["YMAV", "YSCB"])
    }

    @Test("keeps the flight when the cycle is missing and reports it")
    func missingCycle() throws {
        let doc: [String: Any] = ["origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"]]
        let result = SimbriefImporter.importJSON(json(doc), context: ctx)
        let flight = try validFlight(result)
        #expect(flight.route.airacCycle == nil)
        #expect(flight.cycles == nil)
        #expect(result.warnings.map(\.code.rawValue) == ["cycle_missing"])
    }

    @Test("reports an unusable cycle and ignores the caller's cycle")
    func invalidCycle() throws {
        let doc: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"], "params": ["airac": "26-13"],
        ]
        var context = ctx
        context.airacCycle = "2601"
        let result = SimbriefImporter.importJSON(json(doc), context: context)
        let flight = try validFlight(result)
        #expect(flight.route.airacCycle == nil)
        #expect(result.warnings == [ImportIssue(.cycleInvalid, path: "params.airac", detail: "26-13")])
    }

    @Test("reads a numeric cycle")
    func numericCycle() throws {
        let doc: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"], "params": ["airac": 2613],
        ]
        #expect(try validFlight(SimbriefImporter.importJSON(json(doc), context: ctx)).route.airacCycle == "2613")
    }

    @Test("skips fixes without a name or usable position, and the TOC and TOD markers")
    func skipsFixes() throws {
        let fixes: [Any] = [
            ["ident": "SYNAA", "pos_lat": "-34.2", "pos_long": "150.9"],
            ["ident": "TOC", "pos_lat": "-34.6", "pos_long": "150.5"],
            ["ident": "SYNBB", "pos_lat": "95", "pos_long": "150.9"],
            ["ident": "SYNCC", "pos_lat": "abc", "pos_long": "150.9"],
            ["pos_lat": "-35", "pos_long": "149"],
            "junk",
            ["ident": "TOD", "pos_lat": "-37", "pos_long": "146"],
        ]
        let doc: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"], "navlog": ["fix": fixes],
        ]
        let result = SimbriefImporter.importJSON(json(doc), context: ctx)
        let flight = try validFlight(result)
        #expect(flight.route.waypoints == [FlightWaypoint(ident: "SYNAA", lat: -34.2, lon: 150.9)])
        #expect(
            warningPaths(result) == [
                "navlog.fix[2]", "navlog.fix[3]", "navlog.fix[4]", "navlog.fix[5]", "params.airac",
            ])
    }

    @Test("rejects a missing or invalid airport")
    func airports() {
        let invalid = json(["origin": ["icao_code": "SYD"], "destination": ["icao_code": "YMML"]])
        #expect(codes(SimbriefImporter.importJSON(invalid, context: ctx)) == ["departure_invalid"])
        let result = SimbriefImporter.importJSON(invalid, context: ctx)
        #expect(result.errors == [ImportIssue(.departureInvalid, path: "origin.icao_code", detail: "SYD")])
        let missing = json(["origin": ["icao_code": "YSSY"], "destination": [String: Any]()])
        #expect(codes(SimbriefImporter.importJSON(missing, context: ctx)) == ["destination_missing"])
        let number = json(["origin": ["icao_code": 1234], "destination": ["icao_code": "YMML"]])
        #expect(
            SimbriefImporter.importJSON(number, context: ctx).errors
                == [ImportIssue(.departureInvalid, path: "origin.icao_code", detail: "1234")])
    }

    @Test("rejects documents that are not an OFP")
    func notAnOFP() {
        #expect(codes(SimbriefImporter.importJSON("[]", context: ctx)) == ["not_simbrief_ofp"])
        #expect(codes(SimbriefImporter.importJSON("{}", context: ctx)) == ["not_simbrief_ofp"])
        #expect(codes(SimbriefImporter.importJSON("5", context: ctx)) == ["not_simbrief_ofp"])
        #expect(codes(SimbriefImporter.importJSON("{nope", context: ctx)) == ["json_invalid"])
        #expect(codes(SimbriefImporter.importJSON("\u{FEFF}{}", context: ctx)) == ["json_invalid"])
        #expect(codes(SimbriefImporter.importXML("<Other/>", context: ctx)) == ["not_simbrief_ofp"])
        #expect(codes(SimbriefImporter.importJSON("", context: ctx)) == ["input_empty"])
    }

    @Test("rejects a bad caller context")
    func badContext() {
        let bad = ImportContext(flightId: "x", importedAt: "yesterday", airacCycle: "abc")
        #expect(
            codes(SimbriefImporter.importJSON(jsonText, context: bad))
                == ["flight_id_invalid", "imported_at_invalid", "cycle_invalid"])
    }

    @Test("does not read inherited or prototype keys from untrusted JSON")
    func prototypeKeys() throws {
        let doc = #"{"__proto__":{"origin":{"icao_code":"YSSY"},"destination":{"icao_code":"YMML"}}}"#
        #expect(codes(SimbriefImporter.importJSON(doc, context: ctx)) == ["not_simbrief_ofp"])
        let fix = """
            {"origin":{"icao_code":"YSSY"},"destination":{"icao_code":"YMML"},\
            "navlog":{"fix":[{"ident":"__proto__","pos_lat":"1","pos_long":"2"}]}}
            """
        let flight = try validFlight(SimbriefImporter.importJSON(fix, context: ctx))
        #expect(flight.route.waypoints == [FlightWaypoint(ident: "__proto__", lat: 1, lon: 2)])
    }

    @Test("strips control and bidirectional characters from labels")
    func cleansLabels() throws {
        let doc: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"],
            "navlog": ["fix": [["ident": "AB\u{0}\u{202E}CD\u{200B}\n", "pos_lat": "1", "pos_long": "2"]]],
        ]
        let flight = try validFlight(SimbriefImporter.importJSON(json(doc), context: ctx))
        #expect(flight.route.waypoints?.first?.ident == "AB CD")
    }

    @Test("truncates long labels by code point")
    func truncatesLabels() throws {
        let ident = String(repeating: "A", count: 500)
        let doc: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"],
            "navlog": ["fix": [["ident": ident, "pos_lat": "0", "pos_long": "0"]]],
        ]
        let flight = try validFlight(SimbriefImporter.importJSON(json(doc), context: ctx))
        #expect(flight.route.waypoints?.first?.ident.count == ImportLimits.maxLabelChars)
        let emoji = String(repeating: "\u{1F6EB}", count: 100)
        #expect(ImportFields.cleanLabel(emoji)?.unicodeScalars.count == ImportLimits.maxLabelChars)
    }

    @Test("rejects routes with too many waypoints and alternates")
    func limits() {
        let fixes = (0...ImportLimits.maxWaypoints).map { ["ident": "W\($0)", "pos_lat": "0", "pos_long": "0"] }
        let doc: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"], "navlog": ["fix": fixes],
        ]
        #expect(codes(SimbriefImporter.importJSON(json(doc), context: ctx)) == ["too_many_waypoints"])
        let alternates = (0...ImportLimits.maxAlternates).map { _ in ["icao_code": "YMAV"] }
        let many: [String: Any] = [
            "origin": ["icao_code": "YSSY"], "destination": ["icao_code": "YMML"], "alternate": alternates,
        ]
        #expect(codes(SimbriefImporter.importJSON(json(many), context: ctx)) == ["too_many_alternates"])
    }

    @Test("rejects input over the size limit before parsing")
    func tooLarge() {
        let big = String(repeating: " ", count: ImportLimits.maxInputChars + 1)
        #expect(codes(SimbriefImporter.importJSON(big, context: ctx)) == ["input_too_large"])
        #expect(codes(SimbriefImporter.importXML(big, context: ctx)) == ["input_too_large"])
        #expect(codes(PLNImporter.importPLN(big, context: ctx)) == ["input_too_large"])
        #expect(codes(SimbriefImporter.importOFP(big, context: ctx)) == ["input_too_large"])
    }

    @Test("handles deeply nested JSON without crashing")
    func deepJSON() {
        let deep = String(repeating: "[", count: 100_000) + String(repeating: "]", count: 100_000)
        #expect(!SimbriefImporter.importJSON(deep, context: ctx).isSuccess)
    }
}

@Suite("PLN import (synthetic fixture)")
struct PLNImporterTests {
    private let pln = ImporterFixtures.text("route-ymml-yscb.synthetic.pln")

    @Test("imports the fixture with provenance and the file's own route")
    func fixture() throws {
        let result = PLNImporter.importPLN(pln, context: ctx)
        let flight = try validFlight(result)
        #expect(flight.route.source == .pln)
        #expect(flight.route.importedAt == ctx.importedAt)
        #expect(flight.route.departure == "YMML")
        #expect(flight.route.destination == "YSCB")
        #expect(flight.title == "YMML to YSCB")
        #expect(flight.route.waypoints?.map(\.ident) == ["YMML", "SYNFF", "SYNGG", "YSCB"])
        let firstLat: Double = try #require(flight.route.waypoints?[0].lat)
        let thirdLon: Double = try #require(flight.route.waypoints?[2].lon)
        let expectedLat: Double = -(37.0 + 40.0 / 60.0 + 12.0 / 3600.0)
        let expectedLon: Double = 147.0 + 45.0 / 60.0 + 15.25 / 3600.0
        #expect(abs(firstLat - expectedLat) < 1e-9)
        #expect(abs(thirdLon - expectedLon) < 1e-9)
        #expect(flight.choices?.departureRunway?.value == "27")
        #expect(flight.choices?.arrivalRunway?.value == "35")
        #expect(result.warnings.isEmpty)
    }

    @Test("has no route cycle unless the caller supplies one")
    func cycle() throws {
        let none = try validFlight(PLNImporter.importPLN(pln, context: ctx))
        #expect(none.route.airacCycle == nil)
        #expect(none.cycles == nil)
        var context = ctx
        context.airacCycle = "2613"
        let given = try validFlight(PLNImporter.importPLN(pln, context: context))
        #expect(given.route.airacCycle == "2613")
        #expect(given.cycles == FlightCycles(route: "2613"))
    }

    private func waypoint(_ id: String, number: String, designator: String) -> String {
        """
        <ATCWaypoint id="\(id)"><WorldPosition>S33° 0' 0.00",E151° 0' 0.00",+0.00</WorldPosition>\
        <RunwayNumberFP>\(number)</RunwayNumberFP><RunwayDesignatorFP>\(designator)</RunwayDesignatorFP></ATCWaypoint>
        """
    }

    @Test("maps runway designators and ignores water runways")
    func runways() throws {
        let doc = """
            <SimBase.Document><FlightPlan.FlightPlan><DepartureID>YSSY</DepartureID><DestinationID>YMML</DestinationID>\
            \(waypoint("YSSY", number: "34", designator: "LEFT"))\(waypoint("YMML", number: "16", designator: "WATER"))\
            </FlightPlan.FlightPlan></SimBase.Document>
            """
        let result = PLNImporter.importPLN(doc, context: ctx)
        let flight = try validFlight(result)
        #expect(flight.choices?.departureRunway?.value == "34L")
        #expect(flight.choices?.arrivalRunway == nil)
        #expect(result.warnings == [ImportIssue(.runwaySkipped, path: "ATCWaypoint[1]", detail: "WATER")])
    }

    @Test("falls back to the end waypoints when DepartureID and DestinationID are absent")
    func endWaypoints() throws {
        func point(_ id: String) -> String {
            """
            <ATCWaypoint id="\(id)"><WorldPosition>S33° 0' 0.00",E151° 0' 0.00",+0.00</WorldPosition></ATCWaypoint>
            """
        }
        let doc =
            "<SimBase.Document><FlightPlan.FlightPlan>\(point("YSSY"))\(point("YMML"))</FlightPlan.FlightPlan></SimBase.Document>"
        let flight = try validFlight(PLNImporter.importPLN(doc, context: ctx))
        #expect([flight.route.departure, flight.route.destination] == ["YSSY", "YMML"])
        #expect(flight.title == "YSSY to YMML")
    }

    @Test("skips a waypoint with a bad position")
    func badPosition() throws {
        let doc = pln.replacingOccurrences(of: "S37° 10' 00.00\"", with: "S97° 10' 00.00\"")
        let result = PLNImporter.importPLN(doc, context: ctx)
        let flight = try validFlight(result)
        #expect(flight.route.waypoints?.map(\.ident) == ["YMML", "SYNGG", "YSCB"])
        #expect(result.warnings == [ImportIssue(.waypointSkipped, path: "ATCWaypoint[1]")])
    }

    @Test("rejects files that are not a PLN or lack airports")
    func rejects() {
        #expect(codes(PLNImporter.importPLN("<OFP/>", context: ctx)) == ["not_pln"])
        #expect(codes(PLNImporter.importPLN("<SimBase.Document/>", context: ctx)) == ["not_pln"])
        #expect(
            codes(
                PLNImporter.importPLN(
                    "<SimBase.Document><FlightPlan.FlightPlan/></SimBase.Document>", context: ctx))
                == ["departure_missing", "destination_missing"])
        let short = pln.replacingOccurrences(of: "<DepartureID>YMML", with: "<DepartureID>MEL")
        #expect(codes(PLNImporter.importPLN(short, context: ctx)) == ["departure_invalid"])
        #expect(codes(PLNImporter.importPLN("not xml", context: ctx)) == ["xml_invalid"])
    }

    @Test("keeps imported labels as data")
    func labels() throws {
        let doc = pln.replacingOccurrences(
            of: "<Title>YMML to YSCB</Title>", with: "<Title>&lt;b&gt;Fly &amp; go&lt;/b&gt;</Title>")
        #expect(try validFlight(PLNImporter.importPLN(doc, context: ctx)).title == "<b>Fly & go</b>")
    }

    @Test("parses degrees, minutes and seconds")
    func worldPosition() throws {
        let london = try #require(PLNImporter.parseWorldPosition("N51° 28' 11.00\",W0° 27' 40.00\",+000083.00"))
        #expect(london.lat == 51 + 28.0 / 60 + 11.0 / 3600)
        #expect(london.lon == -(27.0 / 60 + 40.0 / 3600))
        #expect(PLNImporter.parseWorldPosition("N33° 56' 46.00\",E151° 10' 38.00\"") != nil)
        // The text is trimmed and upper-cased first.
        #expect(PLNImporter.parseWorldPosition(" n33° 56' 46.00\",e151° 10' 38.00\"\n") != nil)
    }

    @Test("rejects malformed or out-of-range positions")
    func badWorldPositions() {
        let bad: [String?] = [
            nil, "", "junk", "N91° 0' 0.00\",E0° 0' 0.00\"", "N0° 60' 0.00\",E0° 0' 0.00\"",
            "N0° 0' 60.00\",E0° 0' 0.00\"", "N0° 0' 0.00\",E181° 0' 0.00\"", String(repeating: "N", count: 500),
            "N0° 0' 0.00\",E0° 0' 0.00\"," + String(repeating: "9", count: 50),
        ]
        for text in bad { #expect(PLNImporter.parseWorldPosition(text) == nil, "\(text ?? "nil")") }
    }

    @Test("finishes quickly on adversarial whitespace")
    func adversarialWhitespace() {
        let start = Date()
        _ = PLNImporter.parseWorldPosition("N0°" + String(repeating: " ", count: 100) + "0'")
        #expect(Date().timeIntervalSince(start) < 0.5)
    }
}

@Suite("Manual airports (synthetic fixture)")
struct ManualRouteImporterTests {
    private struct FixtureInput: Decodable {
        struct Waypoint: Decodable {
            let ident: String
            let lat: Double
            let lon: Double
        }

        let departure: String
        let destination: String
        let alternates: [String]?
        let waypoints: [Waypoint]?
        let title: String?
        let departureRunway: String?
        let arrivalRunway: String?

        var input: ManualRouteInput {
            ManualRouteInput(
                departure: departure,
                destination: destination,
                alternates: alternates ?? [],
                waypoints: (waypoints ?? []).map { FlightWaypoint(ident: $0.ident, lat: $0.lat, lon: $0.lon) },
                title: title,
                departureRunway: departureRunway,
                arrivalRunway: arrivalRunway
            )
        }
    }

    @Test("builds a valid flight from the fixture")
    func fixture() throws {
        let data = Data(ImporterFixtures.text("manual-ypad-ypph.synthetic.json").utf8)
        let input = try JSONDecoder().decode(FixtureInput.self, from: data).input
        var context = ctx
        context.airacCycle = "2613"
        let result = ManualRouteImporter.importRoute(input, context: context)
        let flight = try validFlight(result)
        #expect(
            flight.route
                == FlightRoute(
                    source: .manual,
                    importedAt: ctx.importedAt,
                    airacCycle: "2613",
                    departure: "YPAD",
                    destination: "YPPH",
                    alternates: ["YPKG", "YPJT"],
                    waypoints: [
                        FlightWaypoint(ident: "SYNHH", lat: -33.5, lon: 130.2),
                        FlightWaypoint(ident: "SYNII", lat: -31.8, lon: 122.6),
                    ]
                ))
        #expect(flight.cycles == FlightCycles(route: "2613"))
        #expect(flight.title == "YPAD to YPPH")
        #expect(flight.choices?.departureRunway?.value == "23")
        #expect(flight.choices?.arrivalRunway?.value == "03")
        #expect(result.warnings.isEmpty)
    }

    @Test("builds the minimal flight with only two airports")
    func minimal() throws {
        let flight = try validFlight(
            ManualRouteImporter.importRoute(ManualRouteInput(departure: "YSCB", destination: "YMML"), context: ctx))
        #expect(
            flight.route
                == FlightRoute(source: .manual, importedAt: ctx.importedAt, departure: "YSCB", destination: "YMML"))
        #expect(flight.cycles == nil)
        #expect(flight.choices == nil)
    }

    @Test("rejects missing and invalid airports")
    func airports() {
        func run(_ departure: String, _ destination: String) -> [String] {
            codes(
                ManualRouteImporter.importRoute(
                    ManualRouteInput(departure: departure, destination: destination), context: ctx))
        }
        #expect(run("", "YMML") == ["departure_missing"])
        #expect(run("YSSY", "Y") == ["destination_invalid"])
        #expect(run("  ", "Y1") == ["departure_invalid", "destination_invalid"])
    }

    @Test("skips bad alternates, waypoints and runways with a warning")
    func skips() throws {
        let input = ManualRouteInput(
            departure: "YSSY",
            destination: "YMML",
            alternates: ["YMAV", "bad", "YMAV"],
            waypoints: [
                FlightWaypoint(ident: "A", lat: 91, lon: 0), FlightWaypoint(ident: "", lat: 0, lon: 0),
                FlightWaypoint(ident: "OK", lat: 0, lon: 0),
            ],
            departureRunway: "40"
        )
        let result = ManualRouteImporter.importRoute(input, context: ctx)
        let flight = try validFlight(result)
        #expect(flight.route.alternates == ["YMAV"])
        #expect(flight.route.waypoints == [FlightWaypoint(ident: "OK", lat: 0, lon: 0)])
        #expect(
            result.warnings.map(\.code.rawValue)
                == ["alternate_skipped", "waypoint_skipped", "waypoint_skipped", "runway_skipped"])
    }

    @Test("applies the same limits as file imports")
    func limits() {
        let waypoints = (0...ImportLimits.maxWaypoints).map { FlightWaypoint(ident: "W\($0)", lat: 0, lon: 0) }
        let tooManyWaypoints = ManualRouteInput(departure: "YSSY", destination: "YMML", waypoints: waypoints)
        #expect(codes(ManualRouteImporter.importRoute(tooManyWaypoints, context: ctx)) == ["too_many_waypoints"])
        let alternates = Array(repeating: "YMAV", count: ImportLimits.maxAlternates + 1)
        let tooManyAlternates = ManualRouteInput(departure: "YSSY", destination: "YMML", alternates: alternates)
        #expect(codes(ManualRouteImporter.importRoute(tooManyAlternates, context: ctx)) == ["too_many_alternates"])
    }
}

@Suite("Untrusted XML")
struct ImportXMLTests {
    private let head =
        "<OFP><origin><icao_code>YSSY</icao_code></origin><destination><icao_code>YMML</icao_code></destination>"

    private func root(_ text: String) -> ImportXMLElement? {
        if case .root(let element) = ImportXML.parse(text) { return element }
        return nil
    }

    private func failure(_ text: String) -> ImportIssueCode? {
        if case .failure(let code) = ImportXML.parse(text) { return code }
        return nil
    }

    @Test("rejects a DOCTYPE with internal entities before anything expands")
    func doctype() {
        let xml =
            "<?xml version=\"1.0\"?><!DOCTYPE OFP [<!ENTITY a \"aaaa\"><!ENTITY b \"&a;&a;&a;&a;\">]>\(head)<x>&b;</x></OFP>"
        #expect(codes(SimbriefImporter.importXML(xml, context: ctx)) == ["xml_doctype_not_allowed"])
        #expect(codes(PLNImporter.importPLN(xml, context: ctx)) == ["xml_doctype_not_allowed"])
    }

    @Test("rejects external entity declarations and stray declarations")
    func declarations() {
        let external = "<!DOCTYPE a SYSTEM \"file:///etc/passwd\"><OFP/>"
        #expect(codes(SimbriefImporter.importXML(external, context: ctx)) == ["xml_doctype_not_allowed"])
        #expect(
            codes(SimbriefImporter.importXML("<OFP><!ENTITY a 'b'></OFP>", context: ctx)) == ["xml_doctype_not_allowed"]
        )
        #expect(
            codes(SimbriefImporter.importXML("<!doctype OFP><OFP/>", context: ctx)) == ["xml_doctype_not_allowed"])
    }

    @Test("rejects references to entities that are not predefined")
    func entities() {
        #expect(
            codes(SimbriefImporter.importXML("\(head)<x>&xxe;</x></OFP>", context: ctx)) == ["xml_entity_not_allowed"])
        #expect(
            codes(SimbriefImporter.importXML("\(head)<x>&#0;</x></OFP>", context: ctx)) == ["xml_invalid_character"])
        #expect(
            codes(SimbriefImporter.importXML("\(head)<x>&#x110000;</x></OFP>", context: ctx))
                == ["xml_invalid_character"])
        #expect(codes(SimbriefImporter.importXML("\(head)<x>a & b</x></OFP>", context: ctx)) == ["xml_invalid"])
        #expect(failure("<a>&#x1234567;</a>") == .xmlInvalid)
        #expect(failure("<a>&amp</a>") == .xmlInvalid)
        #expect(failure("<a>&#X41;</a>") == .xmlInvalid)
    }

    @Test("expands only the predefined entities and numeric references, once")
    func expansion() {
        let element = root("<a t=\"&quot;q&quot; &#65;&#x42;\">&lt;&amp;lt;&gt;&apos;</a>")
        #expect(element?.attributes["t"] == "\"q\" AB")
        #expect(element?.text == "<&lt;>'")
    }

    @Test("reads CDATA and skips comments and processing instructions")
    func cdata() {
        let element = root("<?xml version='1.0'?><!-- c --><a><?pi x?><![CDATA[<raw>&]]><!-- d --></a><!-- e -->")
        #expect(element?.text == "<raw>&")
    }

    @Test("caps nesting depth without overflowing the stack")
    func depth() {
        let deep = String(repeating: "<a>", count: 200_000) + String(repeating: "</a>", count: 200_000)
        #expect(failure(deep) == .xmlLimitExceeded)
        let limit = ImportLimits.maxXMLDepth
        #expect(root(String(repeating: "<a>", count: limit) + String(repeating: "</a>", count: limit)) != nil)
        #expect(root(String(repeating: "<a>", count: limit + 1) + String(repeating: "</a>", count: limit + 1)) == nil)
    }

    @Test("caps element count, attributes and name length")
    func caps() {
        let many = "<a>" + String(repeating: "<b/>", count: ImportLimits.maxXMLElements + 1) + "</a>"
        #expect(failure(many) == .xmlLimitExceeded)
        let attributes = (0...ImportLimits.maxXMLAttributesPerElement).map { "a\($0)=\"1\"" }.joined(separator: " ")
        #expect(failure("<a \(attributes)/>") == .xmlLimitExceeded)
        #expect(failure("<\(String(repeating: "n", count: ImportLimits.maxXMLNameChars + 1))/>") == .xmlLimitExceeded)
    }

    @Test("rejects malformed documents")
    func malformed() {
        let bad = [
            "", "   ", "text", "<a>", "<a></b>", "<a/><b/>", "<a/>trailing", "<a b=1/>", "<a b='x' b='y'/>",
            "<a b='<'/>", "<a><!-- open", "<a><![CDATA[ open", "<a b='x'c='y'/>", "<1a/>", "</a>", "<a",
        ]
        for text in bad { #expect(failure(text) != nil, "\(text)") }
    }

    @Test("rejects control characters")
    func controls() {
        #expect(failure("<a>\u{1}</a>") == .xmlInvalidCharacter)
        #expect(failure("<a>\u{FFFE}</a>") == .xmlInvalidCharacter)
    }

    @Test("parses a large flat document in linear time")
    func large() {
        let body = String(repeating: "<b>x</b>", count: 50_000)
        let start = Date()
        #expect(root("<a>\(body)</a>") != nil)
        #expect(Date().timeIntervalSince(start) < 5)
    }

    @Test("converts repeated children to lists and leaves to trimmed text")
    func conversion() throws {
        let element = try #require(root("<a><b> 1 </b><b>2</b><c><d/></c></a>"))
        let value = ImportTree.value(of: element)
        #expect(
            value
                == .object([
                    "b": .array([.string("1"), .string("2")]),
                    "c": .object(["d": .string("")]),
                ]))
    }
}

@Suite("Import field rules")
struct ImportFieldTests {
    @Test("runway designators")
    func runways() {
        let cases: [(String, String?)] = [
            ("34L", "34L"), ("rwy 4", "04"), ("RWY34C", "34C"), ("4R", "04R"), ("36", "36"), ("37", nil), ("00", nil),
            ("0", nil), ("34X", nil), ("", nil), ("RWY", nil), (" 09 ", "09"),
        ]
        for (input, expected) in cases { #expect(ImportFields.normaliseRunway(input) == expected, "\(input)") }
    }

    @Test("ICAO codes and cycles")
    func identifiers() {
        #expect(ImportFields.normaliseICAO(" ymml ") == "YMML")
        #expect(ImportFields.normaliseICAO("YMM") == nil)
        #expect(ImportFields.normaliseICAO("YMM1") == nil)
        #expect(ImportFields.normaliseICAO(.number(1234)) == nil)
        #expect(ImportFields.normaliseCycle(" 2613 ") == "2613")
        #expect(ImportFields.normaliseCycle(.number(2613)) == "2613")
        #expect(ImportFields.normaliseCycle(.number(26.5)) == nil)
        #expect(ImportFields.normaliseCycle("26130") == nil)
    }

    @Test("numbers in strings")
    func numbers() {
        #expect(ImportFields.finiteNumber(.string(" -34.2 ")) == -34.2)
        #expect(ImportFields.finiteNumber(.string("5.")) == 5)
        #expect(ImportFields.finiteNumber(.string(".5")) == 0.5)
        #expect(ImportFields.finiteNumber(.string("+7")) == 7)
        #expect(ImportFields.finiteNumber(.string("1e3")) == nil)
        #expect(ImportFields.finiteNumber(.string("abc")) == nil)
        #expect(ImportFields.finiteNumber(.string("")) == nil)
        #expect(ImportFields.finiteNumber(.string(".")) == nil)
        #expect(ImportFields.finiteNumber(.number(.infinity)) == nil)
        #expect(ImportFields.latLon(.string("90.0001"), .string("0")) == nil)
    }

    @Test("date-times follow what the TypeScript importers accept")
    func dateTimes() {
        let accepted = [
            "2026-12-30T00:00:00Z", "2026-12-30t00:00:00z", "2026-12-30T00:00:00.123456789Z",
            "2026-12-30T00:00:00+23:59", "2026-02-31T00:00:00Z", "2026-12-30T00:00:00.5+10:00",
        ]
        let refused = [
            "2026-12-30T23:59:60Z", "2026-12-30T24:00:00Z", "2026-12-30T00:00:00+24:00", "2026-12-30", "yesterday",
            "2026-13-01T00:00:00Z", "2026-12-00T00:00:00Z", "2026-12-30T00:00:00", "2026-12-30T00:00:00.Z",
            "2026-12-30 00:00:00Z",
        ]
        for text in accepted { #expect(ImportFields.isDateTime(text), "\(text)") }
        for text in refused { #expect(!ImportFields.isDateTime(text), "\(text)") }
    }

    @Test("flight ids")
    func flightIds() {
        #expect(ImportFields.isFlightId("flt_test01"))
        #expect(!ImportFields.isFlightId("short"))
        #expect(!ImportFields.isFlightId("has space"))
        #expect(!ImportFields.isFlightId(String(repeating: "a", count: 65)))
    }
}
