import Foundation
import SimPlateCore
import Testing

@testable import SimPlate

/// Fills the app's own library, in the simulator that runs this test, with synthetic plates for the
/// rendered review. It replaces that library, so it is off unless `SIMPLATE_SEED_REVIEW=1` is set
/// (`TEST_RUNNER_SIMPLATE_SEED_REVIEW=1` with `xcodebuild`). Run it only on a simulator made for the review.
/// The plates go through the normal import path, so the review sees the same storage the app uses.
@Suite("Review fixtures")
@MainActor
struct ReviewFixtureSeeding {
    nonisolated static let seedRequested = ProcessInfo.processInfo.environment["SIMPLATE_SEED_REVIEW"] == "1"

    /// The chart the app opens at launch.
    static let openingChart = "Synthetic plate"

    @Test("seeds the app library with synthetic plates", .enabled(if: seedRequested))
    func seed() async throws {
        #if !targetEnvironment(simulator)
            Issue.record("Seeding replaces the app library and runs only on a simulator.")
            return
        #else
            let library = try FileManager.default
                .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                .appendingPathComponent("SimPlate", isDirectory: true)
            try? FileManager.default.removeItem(at: library)
            let flightsFolder = library.deletingLastPathComponent().appendingPathComponent("Flights", isDirectory: true)
            try? FileManager.default.removeItem(at: flightsFolder)
            UserDefaults.standard.removeObject(forKey: FlightWorkspaceModel.activeFlightKey)
            UserDefaults.standard.removeObject(forKey: "workspace.activeChartID")

            let sandbox = try Sandbox()
            defer { sandbox.remove() }
            let store = ChartLibraryStore()

            struct Plate {
                let name: String
                let rotate: Int
                let calibrated: Bool
                var frame = ReviewPlate.Frame.ocean
            }
            let plates = [
                Plate(name: "Synthetic plate rot 270", rotate: 270, calibrated: true),
                Plate(name: "Synthetic plate rot 180", rotate: 180, calibrated: true),
                Plate(name: "Synthetic plate rot 90", rotate: 90, calibrated: true),
                Plate(name: "Synthetic plate calibrated", rotate: 0, calibrated: true),
                Plate(
                    name: "Synthetic plate with a long file name for ILS Z RWY 34L circling and missed approach",
                    rotate: 0, calibrated: false),
                Plate(name: Self.openingChart, rotate: 0, calibrated: false),
                // Named so the matcher supports it for the approach slot of the seeded flight.
                Plate(name: "ymml-ils-rwy-34l-2026-A", rotate: 0, calibrated: false),
                // Calibrated around the fake simulator's start, for the live aircraft check against a real host.
                Plate(name: "Synthetic plate Sydney", rotate: 0, calibrated: true, frame: .sydney),
            ]
            var charted: [String: LocalChart] = [:]
            var openingID: UUID?
            for plate in plates {
                let url = try sandbox.file(
                    named: "\(plate.name).pdf",
                    ReviewPlate.pdf(rotate: plate.rotate, title: plate.name, frame: plate.frame))
                let chart = try await store.importPDF(from: url)
                if plate.calibrated {
                    _ = try await store.saveCalibration(
                        ReviewCalibration.inputs(sha: try #require(chart.sha256), frame: plate.frame), for: chart.id)
                }
                charted[plate.name] = chart
                if plate.name == Self.openingChart { openingID = chart.id }
                // Keep the import times apart so the library order is the order above.
                try await Task.sleep(for: .milliseconds(20))
            }
            UserDefaults.standard.set(try #require(openingID).uuidString, forKey: "workspace.activeChartID")
            if ProcessInfo.processInfo.environment["SIMPLATE_SEED_FLIGHTS"] != "0" {
                try await seedFlights(charted)
            }
            UserDefaults.standard.synchronize()
            try await Task.sleep(for: .milliseconds(500))
            #expect(try await store.charts().count == plates.count)
        #endif
    }

    /// Three flights: a SimBrief import in the arrival phase with a linked plate open, slots with no plate, a
    /// suggestion and a cycle mismatch; a manual flight whose open plate is not on this device but has saved
    /// notes; and an MSFS flight plan. All routes come from the synthetic importer fixtures.
    private func seedFlights(_ charts: [String: LocalChart]) async throws {
        let store = FlightStore()
        let opened = try #require(charts[Self.openingChart])
        let openedID = opened.flightChartID
        let at = "2027-01-01T00:00:00.000Z"
        let context = ImportContext(flightId: "flt_review_sbrf01", importedAt: at)

        // A: SimBrief
        var a = try #require(
            SimbriefImporter.importOFP(RepoFiles.importerFixture("simbrief-ofp.synthetic.json"), context: context)
                .flight)
        let meta = { (minute: Int) in
            ChoiceEditMeta(at: "2027-01-01T00:0\(minute):00.000Z", deviceId: "ios_review_device")
        }
        a = try a.settingChoice(.departureRunway, to: "16R", meta: meta(1)).get().flight
        a = try a.settingChoice(.departureRunway, to: "34L", meta: meta(2)).get().flight
        a = try a.settingChoice(.departureProcedure, to: "SID OLSEN1", meta: meta(3)).get().flight
        a = try a.settingChoice(.arrivalProcedure, to: "STAR RIVET2", meta: meta(3)).get().flight
        a = try a.settingChoice(.approach, to: "ILS RWY 34L", meta: meta(4)).get().flight
        a = a.settingCycle(.chart, to: "2612")
        a = a.settingNotes("Hold short of 16R. Expect vectors for the ILS.")
        a = a.linkingPin(PinRef(phase: "arrival", slotLabel: "STAR RIVET2"), to: openedID)
        a = a.suggestingPin(PinRef(phase: "departure", slotLabel: "SID OLSEN1"), chartIds: [openedID])
        a = a.openingPlate(OpenPlate(chartId: openedID, assetSha256: opened.sha256, page: 1))
        a = a.settingPhase(.arrival)
        try await store.save(StoredFlight(flight: a, updatedAt: Date()))

        // B: manual, with a plate that is not here
        let missingSHA = String(repeating: "e", count: 64)
        var b = try #require(
            ManualRouteImporter.importRoute(
                ManualRouteInput(departure: "YPAD", destination: "YPPH", alternates: ["YPJT"]),
                context: ImportContext(flightId: "flt_review_manl01", importedAt: at)
            ).flight)
        b = b.openingPlate(OpenPlate(chartId: "pdf_\(missingSHA.prefix(24))", assetSha256: missingSHA, page: 1))
        b = b.settingPhase(.approach)
        try await store.save(StoredFlight(flight: b, updatedAt: Date().addingTimeInterval(-3_600)))
        let scope = AnnotationScope(flightId: b.flightId, assetSha256: missingSHA, edition: privateEdition, page: 1)
        let pin = AnnotationOp(
            scope: scope, deviceId: "ios_review_device", setId: AnnotationController.defaultSetID,
            opId: "op_review_pin01",
            clientOpId: "cl_review_pin01", at: at, op: .add,
            element: AnnotationElement(kind: .pin, points: [NormalizedPoint(x: 0.4, y: 0.4)], color: "#d62828"))
        try await store.appendAnnotationStep(.op(pin), flightId: b.flightId)

        // C: MSFS flight plan
        let c = try #require(
            PLNImporter.importPLN(
                RepoFiles.importerFixture("route-ymml-yscb.synthetic.pln"),
                context: ImportContext(flightId: "flt_review_plnf01", importedAt: at)
            ).flight)
        try await store.save(StoredFlight(flight: c, updatedAt: Date().addingTimeInterval(-86_400)))
        UserDefaults.standard.set(a.flightId, forKey: FlightWorkspaceModel.activeFlightKey)
    }
}
