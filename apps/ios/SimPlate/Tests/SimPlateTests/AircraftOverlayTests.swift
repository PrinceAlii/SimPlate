import Foundation
import SimPlateCore
import Testing

@testable import SimPlate

/// The aircraft overlay on synthetic plates: it plots only a current position inside a calibration that fits the verified
/// file, and says why it does not plot in every other case.
@Suite("Aircraft overlay")
@MainActor
struct AircraftOverlayTests {
    private final class Clock: @unchecked Sendable {
        private let start = ContinuousClock.now
        private let lock = NSLock()
        private var elapsed = Duration.zero
        func now() -> ContinuousClock.Instant { lock.withLock { start.advanced(by: elapsed) } }
        func advance(_ amount: Duration) { lock.withLock { elapsed += amount } }
    }

    @MainActor private struct Fixture {
        let sandbox: Sandbox
        let workspace: WorkspaceModel
        let store: ChartLibraryStore
        let chart: LocalChart
        let clock = Clock()
        let tracker: BridgeTelemetryTracker

        init(frame: ReviewPlate.Frame?) async throws {
            sandbox = try Sandbox()
            store = sandbox.makeStore()
            workspace = WorkspaceModel(store: store)
            let url = try sandbox.file(
                named: "plate.pdf", ReviewPlate.pdf(rotate: 0, title: "Plate", frame: frame ?? .ocean))
            chart = try await store.importPDF(from: url)
            if let frame {
                _ = try await store.saveCalibration(
                    ReviewCalibration.inputs(sha: try #require(chart.sha256), frame: frame), for: chart.id)
            }
            await workspace.load()
            let clock = clock
            tracker = BridgeTelemetryTracker(now: { clock.now() })
        }

        func receive(_ seq: Int64, state: String = "live", spot: ReviewPlate.Spot, frame: ReviewPlate.Frame) {
            let coordinate = ReviewPlate.coordinate(spot, frame: frame)
            let live = """
                ,"simTime":"2026-12-30T01:00:00Z","position":{"lat":\(coordinate.latitude),"lon":\(coordinate.longitude),\
                "headingDegTrue":90}
                """
            let json = """
                {"schemaVersion":"1.0","sessionId":"sess_0001","seq":\(seq),"bridgeTime":"2026-12-30T10:00:00Z",\
                "simulator":"msfs2024","state":"\(state)","full":true\(state == "disconnected" ? "" : live)}
                """
            tracker.ingest(try! BridgeTelemetrySnapshot.decode(Data(json.utf8)))
        }
    }

    @Test("a live position inside the outline is plotted, with the heading as a direction")
    func plotted() async throws {
        let f = try await Fixture(frame: .sydney)
        defer { f.sandbox.remove() }
        let overlay = AircraftOverlayModel()
        await overlay.load(chart: f.chart, workspace: f.workspace, isPaired: true)
        #expect(overlay.snapshot?.sha256 == f.chart.sha256)
        f.receive(1, spot: ReviewPlate.previewSpot, frame: .sydney)
        overlay.apply(f.tracker.view())
        #expect(overlay.plate == .plotted)
        let marker = try #require(overlay.marker)
        #expect(abs(marker.point.x - ReviewPlate.previewSpot.x) < 1e-6)
        #expect(abs(marker.point.y - ReviewPlate.previewSpot.y) < 1e-6)
        #expect(marker.pageIndex == 0)
        // East on this plate points right.
        #expect(abs(try #require(marker.angleRadians) - .pi / 2) < 1e-3)
    }

    @Test("the marker goes when the position is stale, and stays away when the data has expired or the link is lost")
    func notCurrent() async throws {
        let f = try await Fixture(frame: .sydney)
        defer { f.sandbox.remove() }
        let overlay = AircraftOverlayModel()
        await overlay.load(chart: f.chart, workspace: f.workspace, isPaired: true)
        f.receive(1, spot: ReviewPlate.previewSpot, frame: .sydney)
        overlay.apply(f.tracker.view())
        #expect(overlay.marker != nil)

        f.clock.advance(.seconds(2))
        overlay.apply(f.tracker.view())
        #expect(overlay.marker == nil)
        #expect(overlay.plate == .waitingForPosition)

        f.receive(2, spot: ReviewPlate.previewSpot, frame: .sydney)
        overlay.apply(f.tracker.view())
        #expect(overlay.marker != nil, "a new snapshot plots again")

        f.tracker.transportLost()
        overlay.apply(f.tracker.view())
        #expect(overlay.marker == nil)

        f.tracker.transportRestored()
        f.receive(3, state: "disconnected", spot: ReviewPlate.previewSpot, frame: .sydney)
        overlay.apply(f.tracker.view())
        #expect(overlay.marker == nil)
        #expect(overlay.plate == .waitingForPosition)
    }

    @Test("a position outside the outline is not drawn and the plate says so")
    func outside() async throws {
        let f = try await Fixture(frame: .sydney)
        defer { f.sandbox.remove() }
        let overlay = AircraftOverlayModel()
        await overlay.load(chart: f.chart, workspace: f.workspace, isPaired: true)
        f.receive(1, spot: ReviewPlate.insetSpot, frame: .sydney)
        overlay.apply(f.tracker.view())
        #expect(overlay.marker == nil)
        #expect(overlay.plate == .outsideCalibratedArea)
    }

    @Test("a plate calibrated somewhere else does not plot a position near Sydney")
    func elsewhere() async throws {
        let f = try await Fixture(frame: .ocean)
        defer { f.sandbox.remove() }
        let overlay = AircraftOverlayModel()
        await overlay.load(chart: f.chart, workspace: f.workspace, isPaired: true)
        f.receive(1, spot: ReviewPlate.previewSpot, frame: .sydney)
        overlay.apply(f.tracker.view())
        #expect(overlay.marker == nil)
        #expect(overlay.plate == .outsideCalibratedArea)
    }

    @Test("an uncalibrated plate, an unpaired app and a closed plate plot nothing and read no file")
    func nothingToPlot() async throws {
        let f = try await Fixture(frame: nil)
        defer { f.sandbox.remove() }
        let overlay = AircraftOverlayModel()
        await overlay.load(chart: f.chart, workspace: f.workspace, isPaired: true)
        #expect(overlay.plate == .notCalibrated)
        #expect(overlay.snapshot == nil, "the file is not read when no calibration could apply")
        f.receive(1, spot: ReviewPlate.previewSpot, frame: .sydney)
        overlay.apply(f.tracker.view())
        #expect(overlay.marker == nil)

        let calibrated = try await Fixture(frame: .sydney)
        defer { calibrated.sandbox.remove() }
        await overlay.load(chart: calibrated.chart, workspace: calibrated.workspace, isPaired: false)
        #expect(overlay.plate == .none && overlay.snapshot == nil && overlay.marker == nil)
        await overlay.load(chart: nil, workspace: calibrated.workspace, isPaired: true)
        #expect(overlay.plate == .none && overlay.snapshot == nil)
    }

    @Test("a plate whose file changed after calibration is not plotted")
    func changedFile() async throws {
        let f = try await Fixture(frame: .sydney)
        defer { f.sandbox.remove() }
        let overlay = AircraftOverlayModel()
        await overlay.load(chart: f.chart, workspace: f.workspace, isPaired: true)
        #expect(overlay.snapshot != nil)
        // Replace the stored bytes. The next check fails the SHA-256.
        let stored = try await f.store.pdfURL(for: f.chart.id)
        try Data("%PDF-1.4\n%%EOF\n".utf8).write(to: stored)
        await overlay.reverify()
        #expect(overlay.plate == .fileChanged)
        #expect(overlay.snapshot == nil && overlay.marker == nil)
    }
}
