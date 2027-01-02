import Foundation
import Testing

@testable import SimPlateCore

private struct FlightFixture: Decodable {
    struct ChoiceVector: Decodable, CustomTestStringConvertible {
        struct Expected: Decodable {
            struct Rejected: Decodable, Equatable {
                let index: Int
                let error: String
            }

            let choice: RevisionedChoice?
            let changed: Bool
            let rejected: [Rejected]
        }

        let id: String
        let initial: RevisionedChoice?
        let edits: [ChoiceEdit]
        let expected: Expected

        var testDescription: String { id }
    }

    struct PhaseVector: Decodable, CustomTestStringConvertible {
        struct Expected: Decodable {
            let phase: String
            let slots: [ChartSlot]
        }

        let id: String
        let phase: FlightPhase
        let expected: Expected

        var testDescription: String { id }
    }

    struct PinVector: Decodable, CustomTestStringConvertible {
        struct Step: Decodable {
            let type: String
            let ref: PinRef
            let chartIds: [String]?
            let chartId: String?
        }

        let id: String
        let steps: [Step]
        let expectedSlots: [String: [ChartSlot]]

        var testDescription: String { id }
    }

    struct CycleVector: Decodable, CustomTestStringConvertible {
        struct Pair: Decodable, Equatable {
            let a: String
            let b: String
            let relation: String
        }

        struct Expected: Decodable {
            let pairs: [Pair]
            let mismatch: Bool
        }

        let id: String
        let cycles: FlightCycles
        let routeAiracCycle: String?
        let expected: Expected

        var testDescription: String { id }
    }

    struct AiracDateVector: Decodable, CustomTestStringConvertible {
        let date: String
        let cycle: String?

        var testDescription: String { date.isEmpty ? "(empty)" : date }
    }

    let flight: Flight
    let choiceVectors: [ChoiceVector]
    let phaseVectors: [PhaseVector]
    let pinVectors: [PinVector]
    let cycleVectors: [CycleVector]
    let airacDateVectors: [AiracDateVector]

    static let shared = DomainVectors.load(FlightFixture.self, "testdata/flight/flight-vectors.synthetic.json")
}

@Suite("Flight model (golden vectors)")
struct FlightVectorTests {
    private static let fixture = FlightFixture.shared

    @Test("the fixture flight satisfies the flight schema")
    func fixtureFlightIsValid() throws {
        #expect(try DomainVectors.validate(.flight, Self.fixture.flight) == .valid)
    }

    @Test("choice", arguments: FlightFixture.shared.choiceVectors)
    fileprivate func choice(_ vector: FlightFixture.ChoiceVector) throws {
        let result = FlightChoiceEdits.apply(vector.edits, to: vector.initial)
        #expect(result.choice == vector.expected.choice)
        #expect(result.changed == vector.expected.changed)
        let rejected = result.rejected.map {
            FlightFixture.ChoiceVector.Expected.Rejected(index: $0.index, error: $0.error.rawValue)
        }
        #expect(rejected == vector.expected.rejected)
        if let choice = result.choice {
            var document = Self.fixture.flight
            document.choices = FlightChoices(departureRunway: choice)
            #expect(try DomainVectors.validate(.flight, document) == .valid, "choice must satisfy the flight schema")
        }
    }

    @Test("phase", arguments: FlightFixture.shared.phaseVectors)
    fileprivate func phase(_ vector: FlightFixture.PhaseVector) {
        let flight = Self.fixture.flight
        let next = flight.settingPhase(vector.phase)
        #expect(next.phase.rawValue == vector.expected.phase)
        #expect(next.openPlate == flight.openPlate, "open plate is untouched")
        #expect(next.pins == flight.pins, "pins are untouched")
        #expect(next.chartSlots() == vector.expected.slots)
        #expect(flight == Self.fixture.flight)
    }

    @Test("pins", arguments: FlightFixture.shared.pinVectors)
    fileprivate func pins(_ vector: FlightFixture.PinVector) throws {
        var flight = Self.fixture.flight
        for step in vector.steps {
            switch step.type {
            case "suggest": flight = flight.suggestingPin(step.ref, chartIds: step.chartIds ?? [])
            case "link": flight = flight.linkingPin(step.ref, to: step.chartId ?? "")
            case "unlink": flight = flight.unlinkingPin(step.ref)
            default: Issue.record("unknown step \(step.type)")
            }
        }
        for (phase, slots) in vector.expectedSlots {
            #expect(flight.chartSlots(forPhase: phase) == slots, "phase \(phase)")
        }
        #expect(try DomainVectors.validate(.flight, flight) == .valid, "pins must satisfy the flight schema")
    }

    @Test("cycles", arguments: FlightFixture.shared.cycleVectors)
    fileprivate func cycles(_ vector: FlightFixture.CycleVector) {
        var flight = Self.fixture.flight
        flight.route.airacCycle = vector.routeAiracCycle
        flight.cycles = vector.cycles
        let comparison = flight.compareCycles()
        let pairs = comparison.pairs.map {
            FlightFixture.CycleVector.Pair(a: $0.a.rawValue, b: $0.b.rawValue, relation: $0.relation.rawValue)
        }
        #expect(pairs == vector.expected.pairs)
        #expect(comparison.mismatch == vector.expected.mismatch)
    }

    @Test("airac date", arguments: FlightFixture.shared.airacDateVectors)
    fileprivate func airacDate(_ vector: FlightFixture.AiracDateVector) {
        #expect(AiracCycles.cycle(ofDate: vector.date) == vector.cycle)
    }
}

@Suite("Flight model (unit)")
struct FlightModelTests {
    private let flight = FlightFixture.shared.flight

    @Test("matches every phase and choice key in the flight schema")
    func schemaNames() throws {
        let schema = try JSONValue.parse(DomainVectors.data("schemas/flight.schema.json"))
        guard case .object(let root) = schema, case .object(let properties)? = root["properties"],
            case .object(let phase)? = properties["phase"], case .array(let phases)? = phase["enum"],
            case .object(let choices)? = properties["choices"],
            case .object(let choiceProperties)? = choices["properties"]
        else {
            Issue.record("unexpected schema shape")
            return
        }
        #expect(FlightPhase.allCases.map { JSONValue.string($0.rawValue) } == phases)
        #expect(Set(ChoiceKey.allCases.map(\.rawValue)) == Set(choiceProperties.keys))
    }

    @Test("round-trips every golden flight and keeps it valid after a choice edit")
    func goldenFlights() throws {
        let directory = DomainVectors.contractsDirectory.appendingPathComponent("golden/flight/valid")
        let names = try FileManager.default.contentsOfDirectory(atPath: directory.path).filter { $0.hasSuffix(".json") }
        #expect(!names.isEmpty)
        for name in names.sorted() {
            let data = try Data(contentsOf: directory.appendingPathComponent(name))
            let golden = try JSONDecoder().decode(Flight.self, from: data)
            let edit = ChoiceEdit(value: "16R", at: "2026-12-30T01:00:00Z", deviceId: "dev_000001")
            let edited = golden.editingChoice(.arrivalRunway, edit).flight
            #expect(try DomainVectors.validate(.flight, edited) == .valid, "\(name)")
            #expect(try DomainVectors.validate(.flight, golden.settingPhase(.approach)) == .valid, "\(name)")
            // Decoding then encoding keeps every field the model knows.
            let again = try JSONDecoder().decode(Flight.self, from: JSONEncoder().encode(golden))
            #expect(again == golden, "\(name)")
        }
    }

    @Test("does not change the flight when an edit changes nothing")
    func unchangedEdit() {
        var start = flight
        let first = RevisionedChoice(value: "34L", rev: 1, at: "2026-12-30T00:05:00Z")
        start.choices = FlightChoices(departureRunway: first)
        let same = start.editingChoice(.departureRunway, ChoiceEdit(value: "34L", at: "2026-12-30T00:06:00Z"))
        #expect(same.flight == start)
        let changed = start.editingChoice(.departureRunway, ChoiceEdit(value: "16R", at: "2026-12-30T00:06:00Z"))
        #expect(changed.flight != start)
        #expect(changed.flight.choices?.departureRunway?.rev == 2)
        #expect(start.choices?.departureRunway?.rev == 1, "input is not mutated")
        #expect(start.choices?.departureRunway?.history.isEmpty == true)
    }

    @Test("keeps history ascending with unique revisions across many edits and restores")
    func manyEdits() throws {
        var choice: RevisionedChoice?
        for (index, value) in ["34L", "16R", "34R", "16L", "34L", "16R"].enumerated() {
            let edit = ChoiceEdit(value: value, at: "2026-12-30T00:\(10 + index):00Z", deviceId: "dev_000001")
            choice = try FlightChoiceEdits.apply(edit, to: choice).get().choice
        }
        let restore = ChoiceEdit(value: "", at: "2026-12-30T00:30:00Z", restoreFromRev: 3)
        let restored = try FlightChoiceEdits.apply(restore, to: choice).get().choice
        #expect(restored.value == "34R")
        #expect(restored.rev == 7)
        #expect(restored.history.last?.restoredFromRev == 3)
        let revisions = restored.history.map(\.rev)
        #expect(revisions == revisions.sorted())
        #expect(Set(revisions).count == revisions.count)
    }

    @Test("rejects an empty value, including a restore whose source has none")
    func emptyValue() {
        #expect(throws: ChoiceEditError.emptyValue) {
            _ = try FlightChoiceEdits.apply(ChoiceEdit(value: "", at: "2026-12-30T00:10:00Z"), to: nil).get()
        }
        #expect(throws: ChoiceEditError.unknownRevision) {
            let edit = ChoiceEdit(value: "34L", at: "2026-12-30T00:10:00Z", restoreFromRev: 1)
            _ = try FlightChoiceEdits.apply(edit, to: nil).get()
        }
    }

    @Test("reports a linked slot without a chart, and a suggestion without candidates, as unlinked")
    func unusableSlots() {
        var probe = flight
        probe.pins = [
            FlightPin(phase: "approach", slotLabel: "A", linkState: .linked),
            FlightPin(phase: "approach", slotLabel: "B", linkState: .suggested, suggestedChartIds: []),
            FlightPin(phase: "approach", slotLabel: "C", chartId: "chart_0001", linkState: .unlinked),
        ]
        let slots = probe.chartSlots(forPhase: "approach")
        #expect(slots.map(\.state) == [.unlinked, .unlinked, .unlinked])
        #expect(slots.map(\.chartId) == [nil, nil, nil])
        #expect(slots.allSatisfy { $0.actions == [.find, .import] })
    }

    @Test("matches the first pin with the same phase and slot label, and compares labels exactly")
    func pinMatching() {
        var probe = flight
        probe.pins = [
            FlightPin(phase: "approach", slotLabel: "ILS Caf\u{00E9}", linkState: .unlinked),
            FlightPin(phase: "approach", slotLabel: "ILS Caf\u{00E9}", linkState: .unlinked),
        ]
        let linked = probe.linkingPin(PinRef(phase: "approach", slotLabel: "ILS Caf\u{00E9}"), to: "chart_0001")
        #expect(linked.pins?.map(\.linkState) == [.linked, .unlinked])
        // The same text in decomposed form is a different label, as in the TypeScript port.
        let other = probe.linkingPin(PinRef(phase: "approach", slotLabel: "ILS Cafe\u{0301}"), to: "chart_0001")
        #expect(other == probe)
    }

    @Test("never links on a suggestion")
    func suggestionDoesNotLink() {
        let ref = PinRef(phase: "approach", slotLabel: "ILS RWY 16")
        let suggested = flight.suggestingPin(ref, chartIds: ["chart_0005"])
        #expect(suggested.chartSlots(forPhase: "approach").first?.state == .suggested)
        #expect(suggested.chartSlots(forPhase: "approach").first?.chartId == nil)
    }

    @Test("parses AIRAC identifiers")
    func parseAirac() {
        #expect(AiracCycles.parse("2613")?.year == 26)
        #expect(AiracCycles.parse("2613")?.number == 13)
        for text in ["2600", "2615", "261", "26130", "26a3", "", "2026-A", "+261", "２６１３"] {
            #expect(AiracCycles.parse(text) == nil, "\(text)")
        }
        #expect(AiracCycles.compare(nil, "2613") == .unknown)
    }
}
