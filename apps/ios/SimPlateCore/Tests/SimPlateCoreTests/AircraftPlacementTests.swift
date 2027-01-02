import Foundation
import Testing

@testable import SimPlateCore

/// Synthetic values only. The plate is the one in `CoordinatePreviewTests`: north is up and east is right.
@Suite("Aircraft placement")
struct AircraftPlacementTests {
    private static let sha = String(repeating: "ab", count: 32)

    private static func geo(_ x: Double, _ y: Double) -> CalibrationGeoPoint {
        CalibrationGeoPoint(latitude: -33.70 - 0.10 * y, longitude: 151.00 + 0.12 * x)
    }

    private static func control(_ x: Double, _ y: Double) -> CalibrationControlPoint {
        CalibrationControlPoint(page: CalibrationPagePoint(x: x, y: y), coordinate: geo(x, y))
    }

    private static let region = [
        CalibrationPagePoint(x: 0.05, y: 0.05), CalibrationPagePoint(x: 0.95, y: 0.05),
        CalibrationPagePoint(x: 0.95, y: 0.60), CalibrationPagePoint(x: 0.60, y: 0.60),
        CalibrationPagePoint(x: 0.60, y: 0.95), CalibrationPagePoint(x: 0.05, y: 0.95),
    ]

    private static func candidates(page: Int = 1, edition: String = "synthetic-A") -> [CoordinatePreviewCandidate] {
        let inputs = ChartCalibrationInputs(
            binding: CalibrationDocumentBinding(assetSHA256: sha, edition: edition, page: page),
            kind: .affine,
            chartClass: "synthetic class",
            policy: CalibrationAcceptancePolicy(maximumResidualMeters: 50, minimumReferencePageSpan: 0.3),
            referencePoints: [control(0.1, 0.1), control(0.9, 0.12), control(0.55, 0.55), control(0.12, 0.85)],
            checkPoints: [control(0.5, 0.55)],
            validRegion: region,
            regionApprovedAt: Date(timeIntervalSince1970: 1_000),
            savedAt: Date(timeIntervalSince1970: 2_000))
        return CoordinatePreview.candidates(from: [inputs], verifiedSHA256: sha)
    }

    private static let geometry = try! CalibrationPageGeometry(
        cropWidth: 612, cropHeight: 792, intrinsicRotationDegrees: 0)

    private static func position(_ x: Double, _ y: Double, heading: Double? = nil, track: Double? = nil)
        -> BridgeTelemetrySnapshot.Position
    {
        let coordinate = geo(x, y)
        return BridgeTelemetrySnapshot.Position(
            lat: coordinate.latitude, lon: coordinate.longitude, headingDegTrue: heading, trackDegTrue: track)
    }

    private func place(_ position: BridgeTelemetrySnapshot.Position, page: Int = 1) -> AircraftPlacementOutcome {
        AircraftPlacer.place(
            position, candidates: Self.candidates(), verifiedSHA256: Self.sha, pageNumber: page,
            geometry: Self.geometry)
    }

    @Test("a position inside the outline lands on the page point the calibration maps back")
    func inside() throws {
        guard case .plotted(let placement) = place(Self.position(0.30, 0.40, heading: 0)) else {
            Issue.record("expected a placement")
            return
        }
        #expect(abs(placement.point.x - 0.30) < 1e-6)
        #expect(abs(placement.point.y - 0.40) < 1e-6)
    }

    @Test("a position over the excluded inset is outside the calibrated area")
    func insideTheNotch() {
        #expect(place(Self.position(0.80, 0.80)) == .outsideCalibratedArea)
    }

    @Test("a position off the plate entirely is outside the calibrated area")
    func offThePlate() {
        #expect(place(Self.position(2.0, 0.40)) == .outsideCalibratedArea)
        #expect(place(BridgeTelemetrySnapshot.Position(lat: 10, lon: 10)) == .outsideCalibratedArea)
    }

    @Test("a page with no calibration is not calibrated")
    func otherPage() {
        #expect(place(Self.position(0.30, 0.40), page: 2) == .notCalibrated)
        #expect(
            AircraftPlacer.place(
                Self.position(0.30, 0.40), candidates: [], verifiedSHA256: Self.sha, pageNumber: 1,
                geometry: Self.geometry) == .notCalibrated)
    }

    @Test("the angle follows the page: north is up and east is right on this plate")
    func angles() throws {
        func angle(_ heading: Double?, track: Double? = nil) throws -> Double? {
            guard case .plotted(let placement) = place(Self.position(0.30, 0.40, heading: heading, track: track)) else {
                Issue.record("expected a placement")
                return nil
            }
            return placement.angleRadians
        }
        #expect(try #require(try angle(0)).magnitude < 1e-3)
        #expect(abs(try #require(try angle(90)) - .pi / 2) < 1e-3)
        #expect(abs(try #require(try angle(180)).magnitude - .pi) < 1e-3)
        #expect(abs(try #require(try angle(270)) + .pi / 2) < 1e-3)
        #expect(try angle(nil) == nil, "no heading and no track: no direction")
        #expect(
            abs(try #require(try angle(nil, track: 90)) - .pi / 2) < 1e-3, "the track stands in for a missing heading")
    }

    @Test("a calibration made for another file never plots")
    func otherFile() {
        let other = String(repeating: "cd", count: 32)
        #expect(
            AircraftPlacer.place(
                Self.position(0.30, 0.40), candidates: Self.candidates(), verifiedSHA256: other, pageNumber: 1,
                geometry: Self.geometry) == .outsideCalibratedArea)
    }
}

@Suite("Aircraft plotting follows freshness")
struct CanPlotPositionTests {
    private func view(_ build: (BridgeTelemetryTracker, BridgeTestClock) -> Void) -> BridgeTelemetryView {
        let (tracker, clock) = BridgeTelemetryTrackerTests.make()
        build(tracker, clock)
        return tracker.view()
    }

    @Test("live and paused plot, while fresh")
    func freshStates() {
        #expect(view { t, _ in t.ingest(BridgeTelemetryTrackerTests.snapshot(seq: 1)) }.canPlotPosition)
        #expect(
            view { t, _ in t.ingest(BridgeTelemetryTrackerTests.snapshot(seq: 1, state: .paused)) }.canPlotPosition)
    }

    @Test("stale, expired, a disconnected simulator, an unreachable bridge and a link awaiting data never plot")
    func otherStates() {
        #expect(
            !view { t, c in
                t.ingest(BridgeTelemetryTrackerTests.snapshot(seq: 1))
                c.advance(.seconds(3))
            }.canPlotPosition)
        #expect(
            !view { t, c in
                t.ingest(BridgeTelemetryTrackerTests.snapshot(seq: 1))
                c.advance(.seconds(11))
            }.canPlotPosition)
        #expect(
            !view { t, _ in t.ingest(BridgeTelemetryTrackerTests.snapshot(seq: 1, state: .disconnected)) }
                .canPlotPosition)
        #expect(
            !view { t, _ in
                t.ingest(BridgeTelemetryTrackerTests.snapshot(seq: 1))
                t.transportLost()
            }.canPlotPosition)
        #expect(!view { t, _ in t.transportRestored() }.canPlotPosition)
        #expect(!view { _, _ in }.canPlotPosition)
    }
}
