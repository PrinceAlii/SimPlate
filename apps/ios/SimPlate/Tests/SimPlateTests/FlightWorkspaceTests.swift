import Foundation
import SimPlateCore
import Testing

@testable import SimPlate

/// The flight workspace end to end on the model layer: saved flights and resume, manual airports and file
/// import, phase changes that keep the open plate, choices with history, missing-plate slots, linking by the pilot
/// only, and the annotation log with the earlier PencilKit ink left as it was.
@Suite("Flight workspace", .serialized)
@MainActor
struct FlightWorkspaceTests {
    @MainActor
    private struct Fixture {
        let sandbox: Sandbox
        let defaults: UserDefaults
        let suite: String
        let clock = Clock()

        final class Clock: @unchecked Sendable {
            var date = Date(timeIntervalSince1970: 1_800_000_000)
            func tick() -> Date {
                date = date.addingTimeInterval(60)
                return date
            }
        }

        init() throws {
            sandbox = try Sandbox()
            suite = "FlightWorkspaceTests-\(UUID().uuidString)"
            defaults = UserDefaults(suiteName: suite)!
        }

        func makeModel() -> FlightWorkspaceModel {
            let charts = WorkspaceModel(store: sandbox.makeStore())
            let clock = clock
            return FlightWorkspaceModel(
                charts: charts,
                store: FlightStore(rootDirectory: sandbox.root.appendingPathComponent("Flights", isDirectory: true)),
                defaults: defaults,
                now: { clock.tick() })
        }

        func cleanUp() {
            defaults.removePersistentDomain(forName: suite)
            sandbox.remove()
        }
    }

    private func fixture(_ name: String) -> String { RepoFiles.importerFixture(name) }

    @Test("creates a manual flight, saves it and resumes it in a new session")
    func manualAndResume() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        var model = f.makeModel()
        await model.load()
        #expect(model.flights.isEmpty)
        let problem = await model.createManual(departure: "yssy", destination: "ymml", alternates: "YMAV, yscb")
        #expect(problem == nil)
        let created = try #require(model.flight)
        #expect(created.route.source == .manual)
        #expect(created.route.alternates == ["YMAV", "YSCB"])
        model.setPhase(.approach)
        await model.flush()

        // A new session reopens the flight that was open, at the phase it was left in.
        model = f.makeModel()
        await model.load()
        #expect(model.flights.count == 1)
        #expect(model.flight?.flightId == created.flightId)
        #expect(model.flight?.phase == .approach)

        // Going back to the list forgets the open flight for the next launch.
        model.close()
        model = f.makeModel()
        await model.load()
        #expect(model.flight == nil)
        #expect(model.flights.count == 1)
    }

    @Test("refuses bad airports with authored text and creates nothing")
    func manualValidation() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        #expect(
            await model.createManual(departure: "SYD", destination: "YMML", alternates: "") == FlightText.airportInvalid
        )
        #expect(
            await model.createManual(departure: "YSSY", destination: "YMML", alternates: "YM")
                == FlightText.alternatesInvalid)
        #expect(model.flights.isEmpty)
    }

    @Test("imports a SimBrief OFP and an MSFS flight plan from the synthetic fixtures")
    func importsFiles() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.importFlight(text: fixture("simbrief-ofp.synthetic.json"))
        let simbrief = try #require(model.flight)
        #expect(simbrief.route.source == .simbrief)
        #expect(simbrief.route.airacCycle == "2613")
        #expect(simbrief.choices?.departureRunway?.value == "34L")
        #expect(model.banner == nil)

        model.close()
        await model.importFlight(text: fixture("route-ymml-yscb.synthetic.pln"))
        let pln = try #require(model.flight)
        #expect(pln.route.source == .pln)
        #expect(pln.route.departure == "YMML")
        // A PLN carries no cycle. The pilot sets one in the details.
        #expect(pln.cycles == nil)
        #expect(model.banner == nil)
        #expect(model.flights.count == 2)
    }

    @Test("a refused file leaves a banner with authored text and no flight")
    func refusedFile() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.importFlight(text: "<!DOCTYPE a [<!ENTITY x \"y\">]><OFP/>")
        #expect(model.flight == nil)
        #expect(model.banner?.message == FlightText.importBlocked)
        await model.importFlight(text: "not a flight plan")
        #expect(model.banner?.message == FlightText.importUnreadable)
        #expect(model.flights.isEmpty)
    }

    @Test("a phase change keeps the open plate and changes the strip")
    func phaseKeepsPlate() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        model.setChoice(.approach, to: "ILS RWY 34L")
        let chart = try await importPlate(f, model, name: "Some plate")
        await model.openPlate(chart)
        let plate = try #require(model.flight?.openPlate)
        #expect(plate.chartId == chart.flightChartID)
        #expect(plate.assetSha256 == chart.sha256)

        model.setPhase(.approach)
        #expect(model.flight?.chartSlots().map(\.slotLabel) == ["ILS RWY 34L"])
        model.setPhase(.parking)
        #expect(model.flight?.chartSlots().isEmpty == true)
        #expect(model.flight?.openPlate == plate)
        #expect(model.charts.selectedChartID == chart.id)
    }

    @Test("runway and procedure choices keep a history the pilot can restore")
    func choices() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.importFlight(text: fixture("simbrief-ofp.synthetic.json"))
        #expect(model.setChoice(.departureRunway, to: "16r") == nil)
        #expect(model.setChoice(.departureRunway, to: "34L") == nil)
        let choice = try #require(model.flight?.choices?.departureRunway)
        #expect(choice.value == "34L")
        // The imported value (revision 0) and the edit in between are both history.
        #expect(choice.history.map(\.value) == ["34L", "16R"])
        model.restoreChoice(.departureRunway, fromRev: 1)
        #expect(model.flight?.choices?.departureRunway?.value == "16R")
        #expect(model.setChoice(.departureRunway, to: "40") == .runwayInvalid)
        #expect(model.setChoice(.approach, to: "  ") == .valueEmpty)
        #expect(model.flight?.choices?.departureRunway?.value == "16R")
    }

    @Test("a cycle mismatch shows, and only a real AIRAC cycle is accepted")
    func cycles() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.importFlight(text: fixture("simbrief-ofp.synthetic.json"))
        #expect(model.flight?.compareCycles().mismatch == false)
        #expect(model.setCycle(.chart, to: "2612") == nil)
        #expect(model.flight?.compareCycles().mismatch == true)
        #expect(model.setCycle(.chart, to: "2699") == .cycleInvalid)
        #expect(model.flight?.cycles?.chart == "2612")
        #expect(model.setCycle(.chart, to: "") == nil)
        #expect(model.flight?.cycles?.chart == nil)
    }

    @Test("a missing plate stays in the strip, and only the pilot's choice links one")
    func missingPlateSlot() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        model.setChoice(.approach, to: "ILS RWY 34L")
        model.setPhase(.approach)
        var slot = try #require(model.flight?.chartSlots().first)
        #expect(slot.state == .unlinked)
        #expect(slot.actions == [.find, .import])

        // A file whose name names the same approach at the same airport is suggested, and nothing is linked.
        let chart = try await importPlate(f, model, name: "ymml-ils-rwy-34l-2026-A")
        await model.adoptImported(chart, for: nil)
        slot = try #require(model.flight?.chartSlots().first)
        #expect(slot.state == .suggested)
        #expect(slot.chartId == nil)
        #expect(model.suggestedChart(slot)?.id == chart.id)
        #expect(slot.slotLabel == "ILS RWY 34L")

        await model.confirmSuggestion(for: PinRef(phase: "approach", slotLabel: "ILS RWY 34L"))
        slot = try #require(model.flight?.chartSlots().first)
        #expect(slot.state == .linked)
        #expect(model.slotChart(slot)?.id == chart.id)
    }

    @Test("a plate imported for a slot is suggested for that slot, and a name with no evidence is not")
    func importForSlot() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        model.setChoice(.approach, to: "ILS RWY 34L")
        model.setChoice(.arrivalProcedure, to: "STAR RIVET2")
        let unnamed = try await importPlate(f, model, name: "chart")
        await model.adoptImported(unnamed, for: nil)
        #expect(model.flight?.pins?.allSatisfy { $0.linkState == .unlinked } == true)

        let ref = PinRef(phase: "arrival", slotLabel: "STAR RIVET2")
        await model.adoptImported(unnamed, for: ref)
        model.setPhase(.arrival)
        #expect(model.flight?.chartSlots().first?.state == .suggested)
        model.setPhase(.approach)
        #expect(model.flight?.chartSlots().first?.state == .unlinked)
    }

    @Test("locating the original PDF accepts the same file and refuses another")
    func locate() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        let original = try await importPlate(f, model, name: "Original")
        await model.openPlate(original)
        let sha = try #require(original.sha256)

        // The flight points at a file this device no longer has.
        let emptied = FlightWorkspaceModel(
            charts: WorkspaceModel(store: f.sandbox.makeStore(folder: "Empty")),
            store: FlightStore(rootDirectory: f.sandbox.root.appendingPathComponent("Flights", isDirectory: true)),
            defaults: f.defaults)
        await emptied.load()
        #expect(emptied.flight?.openPlate?.assetSha256 == sha)
        #expect(emptied.openPlateIsMissing)

        let different = try f.sandbox.file(named: "Different.pdf", ReviewPlate.pdf(rotate: 0, title: "Different"))
        let refusal = await emptied.locateOpenPlate(from: different)
        #expect(refusal == AuthoredMessages.message(for: .assetHashMismatch))
        #expect(emptied.openPlateIsMissing)

        let same = try f.sandbox.file(named: "Original-again.pdf", ReviewPlate.pdf(rotate: 0, title: "Original"))
        #expect(try sha256Hex(Data(contentsOf: same)) == sha)
        #expect(await emptied.locateOpenPlate(from: same) == nil)
        #expect(!emptied.openPlateIsMissing)
    }

    @Test("notes are saved with the flight")
    func notes() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        var model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        model.setNotes("Hold short of 16R")
        await model.flush()
        model = f.makeModel()
        await model.load()
        #expect(model.flight?.notes == "Hold short of 16R")
        model.setNotes("")
        #expect(model.flight?.notes == nil)
    }

    @Test("deleting a flight removes its file and its annotation log, and leaves the PDFs")
    func deleting() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        let chart = try await importPlate(f, model, name: "Plate")
        await model.openPlate(chart)
        let annotations = try #require(model.annotations)
        let scope = annotations.scope(assetSHA256: try #require(chart.sha256), page: 1)
        annotations.add(
            AnnotationElement(kind: .pin, points: [NormalizedPoint(x: 0.5, y: 0.5)], color: "#d62828"), to: scope)
        await model.flush()
        let id = try #require(model.flight?.flightId)
        let folder = f.sandbox.root.appendingPathComponent("Flights/\(id)")
        #expect(FileManager.default.fileExists(atPath: folder.appendingPathComponent("annotations.jsonl").path))

        model.delete(id)
        await model.flush()
        #expect(model.flights.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(model.charts.charts.count == 1)
    }

    @Test("a damaged flight file is counted and left on disk")
    func unreadable() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        await model.flush()
        let broken = f.sandbox.root.appendingPathComponent("Flights/flt_broken0001", isDirectory: true)
        try FileManager.default.createDirectory(at: broken, withIntermediateDirectories: true)
        try Data("{".utf8).write(to: broken.appendingPathComponent("flight.json"))

        let next = f.makeModel()
        await next.load()
        #expect(next.flights.count == 1)
        #expect(next.unreadableCount == 1)
        #expect(FileManager.default.fileExists(atPath: broken.appendingPathComponent("flight.json").path))
    }

    @Test("the store refuses an id that is not a plain folder name")
    func pathSafety() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let store = FlightStore(rootDirectory: f.sandbox.root.appendingPathComponent("Flights"))
        let flight = Flight(
            flightId: "../escape1", route: FlightRoute(source: .manual, departure: "YSSY", destination: "YMML"),
            phase: .preflight)
        await #expect(throws: FlightStoreError.invalidFlightID) {
            try await store.save(StoredFlight(flight: flight, updatedAt: Date()))
        }
        await #expect(throws: FlightStoreError.invalidFlightID) { try await store.delete(flightId: "../../x") }
    }

    // MARK: Annotations

    @Test("marks replay after a restart, with undo, redo, sets and visibility")
    func annotationLog() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        var model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        let chart = try await importPlate(f, model, name: "Plate")
        await model.openPlate(chart)
        var annotations = try #require(model.annotations)
        let sha = try #require(chart.sha256)
        let scope = annotations.scope(assetSHA256: sha, page: 1)

        let stroke = AnnotationElement(
            kind: .pen, points: [NormalizedPoint(x: 0.1, y: 0.1), NormalizedPoint(x: 0.4, y: 0.3)], color: "#1d4ed8",
            width: 3)
        #expect(annotations.add(stroke, to: scope))
        #expect(
            annotations.add(
                AnnotationElement(
                    kind: .label, points: [NormalizedPoint(x: 0.5, y: 0.5)], text: "Hold", color: "#d62828"), to: scope)
        )
        #expect(
            !annotations.add(
                AnnotationElement(kind: .label, points: [NormalizedPoint(x: 0.5, y: 0.5)], text: "  "), to: scope))
        #expect(annotations.count(in: scope) == 2)
        annotations.undo(in: scope)
        #expect(annotations.count(in: scope) == 1)
        annotations.redo(in: scope)
        #expect(annotations.count(in: scope) == 2)
        let second = annotations.newSet(named: "Approach")
        annotations.add(
            AnnotationElement(kind: .pin, points: [NormalizedPoint(x: 0.2, y: 0.8)], color: "#15803d"), to: scope)
        annotations.setVisible(second, false)
        #expect(annotations.visibleRecords(in: scope).count == 2)
        let before = annotations.state.elements(in: scope).map(\.element)
        await model.flush()

        model = f.makeModel()
        await model.load()
        annotations = try #require(model.annotations)
        #expect(annotations.state.elements(in: scope).map(\.element) == before)
        #expect(annotations.visibleRecords(in: scope).count == 2)
        #expect(annotations.canUndo(in: scope))
        annotations.setAllVisible(false)
        #expect(annotations.visibleRecords(in: scope).isEmpty)
        #expect(annotations.count(assetSHA256: sha) == 3)
    }

    @Test("every operation the app writes satisfies the annotation schema")
    func annotationSchema() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        let annotations = try #require(model.annotations)
        let scope = annotations.scope(assetSHA256: String(repeating: "c", count: 64), page: 2)
        annotations.add(
            AnnotationElement(
                kind: .rect, points: [NormalizedPoint(x: 0.1, y: 0.1), NormalizedPoint(x: 0.3, y: 0.3)],
                color: "#111111", width: 6), to: scope)
        let record = try #require(annotations.state.elements(in: scope).first)
        annotations.remove(record)
        await model.flush()
        let store = FlightStore(rootDirectory: f.sandbox.root.appendingPathComponent("Flights", isDirectory: true))
        let steps = await store.annotationSteps(flightId: annotations.flightID)
        let operations: [AnnotationOp] = steps.compactMap { if case .op(let op) = $0 { op } else { nil } }
        #expect(operations.count == 2)
        for op in operations { #expect(try RepoFiles.validate(.annotation, op) == .valid) }
    }

    @Test("ink saved with PencilKit before the shared format stays on disk, unchanged, and still loads")
    func earlierInkIsPreserved() async throws {
        let f = try Fixture()
        defer { f.cleanUp() }
        let charts = f.sandbox.makeStore()
        let chart = try await charts.importPDF(
            from: try f.sandbox.file(named: "Plate.pdf", ReviewPlate.pdf(rotate: 0, title: "Plate")))
        let ink = Data((0..<64).map { UInt8($0) })
        try await charts.savePageInk(ink, for: chart.id, pageIndex: 0)

        let model = f.makeModel()
        await model.load()
        await model.createManual(departure: "YSSY", destination: "YMML", alternates: "")
        let library = model.charts
        #expect(library.charts.first?.id == chart.id)
        await model.openPlate(try #require(library.charts.first))
        // The bytes are handed to the reader as they were saved.
        #expect(library.legacyInk(for: 0, chartID: chart.id) == ink)

        // New marks go to the flight's own log. The earlier file is not touched.
        let annotations = try #require(model.annotations)
        let scope = annotations.scope(assetSHA256: try #require(chart.sha256), page: 1)
        annotations.add(
            AnnotationElement(kind: .pin, points: [NormalizedPoint(x: 0.5, y: 0.5)], color: "#d62828"), to: scope)
        await model.flush()
        #expect(try await charts.pageInk(for: chart.id, pageIndex: 0) == ink)
    }

    // MARK: Helpers

    private func importPlate(_ f: Fixture, _ model: FlightWorkspaceModel, name: String) async throws -> LocalChart {
        let url = try f.sandbox.file(named: "\(name).pdf", ReviewPlate.pdf(rotate: 0, title: name))
        return try #require(await model.charts.importedChart(from: url, opening: false))
    }
}
