import Foundation
import Testing

@testable import SimPlateCore

// Cases from apps/web/src/flight/engine.test.ts and linking.test.ts, run against the Swift engine.

private let context = ImportContext(flightId: "flt_abcdef123456", importedAt: "2027-01-01T00:00:00.000Z")

private func meta(_ minute: String) -> ChoiceEditMeta {
    ChoiceEditMeta(at: "2027-01-01T00:\(minute):00.000Z", deviceId: "ios_device_one")
}

private func manual(_ alternates: [String] = ["YMAV", "YMAV", "YSCB"]) throws -> Flight {
    let input = ManualRouteInput(departure: "YSSY", destination: "YMML", alternates: alternates)
    return try #require(ManualRouteImporter.importRoute(input, context: context).flight)
}

private func makeFlight(with choices: [(ChoiceKey, String)]) throws -> Flight {
    var flight = try manual(["YMAV"])
    for (key, value) in choices {
        flight = try flight.settingChoice(key, to: value, meta: meta("01")).get().flight
    }
    return flight
}

@Suite("Flight engine over the domain model")
struct FlightEngineTests {
    @Test("creates a manual flight in the contract shape")
    func manualShape() throws {
        let flight = try manual()
        #expect(flight.schemaVersion == "1.0")
        #expect(flight.flightId == context.flightId)
        #expect(flight.phase == .preflight)
        #expect(flight.title == "YSSY to YMML")
        #expect(flight.route.alternates == ["YMAV", "YSCB"])
        #expect(try DomainVectors.validate(.flight, flight) == .valid)
    }

    @Test("keeps the open plate when the phase changes")
    func phaseKeepsPlate() throws {
        let plate = OpenPlate(chartId: "pdf_aaaaaa", assetSha256: String(repeating: "a", count: 64), page: 2)
        let next = try manual().openingPlate(plate).settingPhase(.approach)
        #expect(next.phase == .approach)
        #expect(next.openPlate == plate)
    }

    @Test("pins once per phase and unpins a slot the pilot made")
    func pins() throws {
        let once = try manual().pinningChart(phase: .approach, chartId: "pdf_aaaaaa", slotLabel: "ILS RWY 34L")
        #expect(once.pinningChart(phase: .approach, chartId: "pdf_aaaaaa", slotLabel: "ILS RWY 34L") == once)
        #expect(
            once.pins == [
                FlightPin(phase: "approach", slotLabel: "ILS RWY 34L", chartId: "pdf_aaaaaa", linkState: .linked)
            ])
        let other = once.pinningChart(phase: .arrival, chartId: "pdf_aaaaaa", slotLabel: "ILS RWY 34L")
        #expect(other.pins?.count == 2)
        #expect(other.unpinningChart(phase: .approach, chartId: "pdf_aaaaaa").pins?.count == 1)
    }

    @Test("ignores a page change with no open plate")
    func pageWithoutPlate() throws {
        let flight = try manual()
        #expect(flight.settingOpenPage(3) == flight)
    }

    @Test("stores notes and clears them")
    func notes() throws {
        let noted = try manual().settingNotes("Hold short of 16R")
        #expect(noted.notes == "Hold short of 16R")
        #expect(noted.settingNotes("Hold short of 16R") == noted)
        #expect(noted.settingNotes("").notes == nil)
    }

    @Test("records revisions and keeps the earlier value in history")
    func revisions() throws {
        let first = try manual().settingChoice(.departureRunway, to: "16R", meta: meta("01")).get()
        let choice = try #require(first.flight.choices?.departureRunway)
        #expect(choice.value == "16R" && choice.rev == 1 && choice.deviceId == "ios_device_one")
        let second = try first.flight.settingChoice(.departureRunway, to: "34L", meta: meta("02")).get()
        let next = try #require(second.flight.choices?.departureRunway)
        #expect(next.value == "34L" && next.rev == 2)
        #expect(next.history == [ChoiceHistoryEntry(value: "16R", rev: 1, at: "2027-01-01T00:01:00.000Z")])
        #expect(try DomainVectors.validate(.flight, second.flight) == .valid)
    }

    @Test("an imported runway is revision 0 and the first edit replaces it")
    func importedRunway() throws {
        let input = ManualRouteInput(departure: "YSSY", destination: "YMML", departureRunway: "34L")
        let imported = try #require(ManualRouteImporter.importRoute(input, context: context).flight)
        let edited = try imported.settingChoice(.departureRunway, to: "16R", meta: meta("01")).get().flight
        let choice = try #require(edited.choices?.departureRunway)
        #expect(choice.rev == 1)
        #expect(choice.history.map(\.value) == ["34L"])
        #expect(choice.history.map(\.rev) == [0])
    }

    @Test("changes nothing when the value is already current")
    func repeatedValue() throws {
        let set = try manual().settingChoice(.arrivalRunway, to: "16R", meta: meta("01")).get()
        let again = try set.flight.settingChoice(.arrivalRunway, to: "16R", meta: meta("05")).get()
        #expect(!again.changed)
        #expect(again.flight == set.flight)
    }

    @Test("restores an earlier revision as a new revision")
    func restore() throws {
        var flight = try manual()
        for (value, minute) in [("16R", "01"), ("34L", "02")] {
            flight = try flight.settingChoice(.departureRunway, to: value, meta: meta(minute)).get().flight
        }
        let restored = try flight.restoringChoice(.departureRunway, fromRev: 1, meta: meta("03")).get().flight
        let choice = try #require(restored.choices?.departureRunway)
        #expect(choice.value == "16R" && choice.rev == 3)
        #expect(
            choice.history.last
                == ChoiceHistoryEntry(value: "16R", rev: 3, at: "2027-01-01T00:03:00.000Z", restoredFromRev: 1))
        #expect(throws: ChoiceEditError.unknownRevision) {
            try flight.restoringChoice(.departureRunway, fromRev: 99, meta: meta("03")).get()
        }
        #expect(throws: ChoiceEditError.emptyValue) {
            try flight.settingChoice(.approach, to: "", meta: meta("03")).get()
        }
    }

    @Test("names a slot in the matching phase for a procedure or approach and leaves runways alone")
    func slots() throws {
        let flight = try makeFlight(with: [
            (.approach, "ILS RWY 34L"), (.departureProcedure, "SID OLSEN1"), (.departureRunway, "34L"),
        ])
        #expect(
            flight.pins == [
                FlightPin(phase: "approach", slotLabel: "ILS RWY 34L", linkState: .unlinked),
                FlightPin(phase: "departure", slotLabel: "SID OLSEN1", linkState: .unlinked),
            ])
        let slot = try #require(flight.chartSlots(forPhase: "approach").first)
        #expect(slot.slotLabel == "ILS RWY 34L" && slot.state == .unlinked && slot.actions == [.find, .import])
    }

    @Test("drops the old unlinked slot when the approach changes and keeps a linked one")
    func replacedApproach() throws {
        var flight = try manual()
        func set(_ value: String, _ minute: String) throws {
            flight = try flight.settingChoice(.approach, to: value, meta: meta(minute)).get().flight
        }
        try set("ILS RWY 34L", "01")
        try set("RNAV RWY 16R", "02")
        #expect(flight.pins?.map(\.slotLabel) == ["RNAV RWY 16R"])
        flight = flight.linkingPin(PinRef(phase: "approach", slotLabel: "RNAV RWY 16R"), to: "pdf_aaaaaa")
        try set("ILS RWY 34L", "03")
        #expect(
            flight.pins?.map { "\($0.slotLabel):\($0.linkState.rawValue)" } == [
                "RNAV RWY 16R:linked", "ILS RWY 34L:unlinked",
            ])
    }

    @Test("unpinning a plate from a procedure slot keeps the slot and its label")
    func unpinKeepsSlot() throws {
        var flight = try makeFlight(with: [(.approach, "ILS RWY 34L")])
        flight = flight.linkingPin(PinRef(phase: "approach", slotLabel: "ILS RWY 34L"), to: "pdf_aaaaaa")
        let unpinned = flight.unpinningChart(phase: .approach, chartId: "pdf_aaaaaa")
        #expect(unpinned.pins == [FlightPin(phase: "approach", slotLabel: "ILS RWY 34L", linkState: .unlinked)])
    }

    @Test("a suggestion is not a link until the pilot confirms")
    func suggestion() throws {
        let ref = PinRef(phase: "approach", slotLabel: "ILS RWY 34L")
        let suggested = try makeFlight(with: [(.approach, "ILS RWY 34L")]).suggestingPin(ref, chartIds: ["pdf_aaaaaa"])
        let slot = try #require(suggested.chartSlots(forPhase: "approach").first)
        #expect(slot.state == .suggested && slot.suggestedChartIds == ["pdf_aaaaaa"] && slot.chartId == nil)
        #expect(slot.actions == [.confirmSuggestion, .find, .import])
        let confirmed = suggested.linkingPin(ref, to: "pdf_aaaaaa")
        let linked = try #require(confirmed.chartSlots(forPhase: "approach").first)
        #expect(linked.state == .linked && linked.chartId == "pdf_aaaaaa" && linked.slotLabel == "ILS RWY 34L")
    }

    @Test("shows a cycle mismatch and none when the cycles agree")
    func cycles() throws {
        let routeOnly = try manual().settingCycle(.route, to: "2613")
        #expect(!routeOnly.compareCycles().mismatch)
        let differing = routeOnly.settingCycle(.chart, to: "2612")
        let comparison = differing.compareCycles()
        #expect(comparison.mismatch)
        #expect(comparison.pairs.first == CyclePair(a: .route, b: .chart, relation: .newer))
        #expect(!differing.settingCycle(.chart, to: "2613").compareCycles().mismatch)
        #expect(try manual().settingCycle(.chart, to: "2613").settingCycle(.chart, to: nil).cycles == nil)
    }

    @Test("accepts only AIRAC identifiers")
    func parseCycle() {
        #expect(FlightEngine.parseCycle(" 2613 ") == "2613")
        #expect(FlightEngine.parseCycle("2615") == nil)
        #expect(FlightEngine.parseCycle("26") == nil)
    }

    @Test("reads typed airports, runways and procedure names")
    func typedInput() {
        #expect(FlightEngine.parseICAO(" yssy ") == "YSSY")
        #expect(FlightEngine.parseICAOList("ymav, yscb;YPAD  ypph") == ["YMAV", "YSCB", "YPAD", "YPPH"])
        #expect(FlightEngine.parseICAOList("YMAV, 12") == nil)
        #expect(FlightEngine.parseICAOList("")?.isEmpty == true)
        #expect(FlightEngine.parseRunway("RWY 4") == "04")
        #expect(FlightEngine.cleanChoiceText("  ILS\u{0}  RWY\t34L ") == "ILS RWY 34L")
        #expect(FlightEngine.cleanChoiceText(" \n ") == nil)
        #expect(FlightEngine.cleanChoiceText(String(repeating: "A", count: 100))?.count == 64)
    }

    @Test("imports the fixtures through the sniffed parser")
    func importsFixtures() throws {
        for name in ["simbrief-ofp.synthetic.json", "simbrief-ofp.synthetic.xml"] {
            let text = ImporterFixtures.text(name)
            #expect(FlightEngine.sniffFlightFile(text) == .simbrief)
            let flight = try #require(FlightEngine.importFlightText(.simbrief, text, context: context).flight)
            #expect(flight.route.source == .simbrief)
            #expect(flight.cycles?.route == flight.route.airacCycle)
        }
        let pln = ImporterFixtures.text("route-ymml-yscb.synthetic.pln")
        #expect(FlightEngine.sniffFlightFile(pln) == .pln)
        #expect(FlightEngine.importFlightText(.pln, pln, context: context).flight?.route.source == .pln)
    }
}

@Suite("Linking a private PDF to a slot")
struct FlightSlotLinkingTests {
    private let approach34L = PinRef(phase: "approach", slotLabel: "ILS RWY 34L")

    @Test("reads approach, variant and runway from a slot label")
    func readsLabels() {
        #expect(
            FlightSlotLinking.procedure(ofLabel: "ILS Z RWY 16R", phase: "approach")
                == .init(type: "approach", identifier: "ILS", runway: "16R", variant: "Z"))
        #expect(
            FlightSlotLinking.procedure(ofLabel: "ILS RWY 34L", phase: "approach")
                == .init(type: "approach", identifier: "ILS", runway: "34L"))
        #expect(
            FlightSlotLinking.procedure(ofLabel: "SID OLSEN1 RWY 34L", phase: "departure")
                == .init(type: "sid", identifier: "OLSEN1", runway: "34L"))
        #expect(
            FlightSlotLinking.procedure(ofLabel: "STAR RIVET2", phase: "arrival")
                == .init(type: "star", identifier: "RIVET2"))
        #expect(FlightSlotLinking.procedure(ofLabel: "Airport diagram", phase: "preflight") == nil)
    }

    @Test("finds an edition marker in a file name")
    func editions() {
        #expect(FlightSlotLinking.edition(ofFilename: "yssy-ils-rwy-34l-2026-A.pdf") == "2026A")
        #expect(FlightSlotLinking.edition(ofFilename: "ILS 34L 2026B.pdf") == "2026B")
        #expect(FlightSlotLinking.edition(ofFilename: "ILS RWY 34L.pdf") == "unknown")
    }

    @Test("suggests the slot when the file name names the same approach and runway")
    func suggests() throws {
        let flight = try makeFlight(with: [(.approach, "ILS RWY 34L")])
        #expect(FlightSlotLinking.suggestedSlot(for: "ILS RWY 34L synthetic.pdf", in: flight) == approach34L)
        #expect(FlightSlotLinking.suggestedSlot(for: "ymml-ils-rwy-34l-2026-A.pdf", in: flight) == approach34L)
        #expect(
            FlightSlotLinking.suggestedSlot(for: "<img src=x onerror=alert(1)> ILS RWY 34L.pdf", in: flight)
                == approach34L)
    }

    @Test("does not suggest another airport, another runway or a name with no evidence")
    func refuses() throws {
        let flight = try makeFlight(with: [(.approach, "ILS RWY 34L")])
        #expect(FlightSlotLinking.suggestedSlot(for: "yssy-ils-rwy-34l-2026-A.pdf", in: flight) == nil)
        #expect(FlightSlotLinking.suggestedSlot(for: "ILS RWY 16R.pdf", in: flight) == nil)
        #expect(FlightSlotLinking.suggestedSlot(for: "chart.pdf", in: flight) == nil)
        #expect(FlightSlotLinking.suggestedSlot(for: "YMML.pdf", in: flight) == nil)
        #expect(FlightSlotLinking.suggestedSlot(for: "ILS RWY 34L.pdf", in: try makeFlight(with: [])) == nil)
    }

    @Test("does not pick between two matching slots and skips linked ones")
    func ambiguous() throws {
        let two = try makeFlight(with: [(.approach, "ILS RWY 34L"), (.arrivalProcedure, "STAR RIVET2")])
        #expect(FlightSlotLinking.suggestedSlot(for: "ILS RIVET2.pdf", in: two) == nil)
        let linked = two.linkingPin(PinRef(phase: "arrival", slotLabel: "STAR RIVET2"), to: "pdf_aaaaaa")
        #expect(FlightSlotLinking.openSlots(in: linked).count == 1)
    }

    @Test("marks a library row for a chosen slot")
    func marksRows() throws {
        let flight = try makeFlight(with: [(.approach, "ILS RWY 34L")])
        #expect(FlightSlotLinking.filename("ILS RWY 34L.pdf", suggests: approach34L, in: flight))
        #expect(!FlightSlotLinking.filename("RNAV RWY 16R.pdf", suggests: approach34L, in: flight))
        #expect(
            !FlightSlotLinking.filename(
                "ILS RWY 34L.pdf", suggests: PinRef(phase: "approach", slotLabel: "Missing"), in: flight))
    }

    private func makeFlight(with choices: [(ChoiceKey, String)]) throws -> Flight {
        try flightWith(choices)
    }
}

private func flightWith(_ choices: [(ChoiceKey, String)]) throws -> Flight {
    try makeFlight(with: choices)
}
