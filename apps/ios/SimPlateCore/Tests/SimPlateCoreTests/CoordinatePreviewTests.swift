import Foundation
import Testing

@testable import SimPlateCore

/// Synthetic values only. Limits here are test settings, not product thresholds.
private enum Synthetic {
    static let sha = String(repeating: "ab", count: 32)

    static func geo(_ x: Double, _ y: Double) -> CalibrationGeoPoint {
        CalibrationGeoPoint(latitude: -33.70 - 0.10 * y, longitude: 151.00 + 0.12 * x)
    }

    static func control(_ x: Double, _ y: Double) -> CalibrationControlPoint {
        CalibrationControlPoint(page: CalibrationPagePoint(x: x, y: y), coordinate: geo(x, y))
    }

    /// A notched outline: the lower-right inset is excluded.
    static let region = [
        CalibrationPagePoint(x: 0.05, y: 0.05), CalibrationPagePoint(x: 0.95, y: 0.05),
        CalibrationPagePoint(x: 0.95, y: 0.60), CalibrationPagePoint(x: 0.60, y: 0.60),
        CalibrationPagePoint(x: 0.60, y: 0.95), CalibrationPagePoint(x: 0.05, y: 0.95),
    ]

    static func inputs(
        sha: String = Synthetic.sha,
        edition: String = "synthetic-A",
        page: Int = 2,
        frame: String? = nil,
        approved: Bool = true,
        savedAt: TimeInterval = 2_000,
        check: CalibrationControlPoint = control(0.5, 0.55)
    ) -> ChartCalibrationInputs {
        ChartCalibrationInputs(
            binding: CalibrationDocumentBinding(assetSHA256: sha, edition: edition, page: page, frame: frame),
            kind: .affine,
            chartClass: "synthetic class",
            policy: CalibrationAcceptancePolicy(maximumResidualMeters: 50, minimumReferencePageSpan: 0.3),
            referencePoints: [control(0.1, 0.1), control(0.9, 0.12), control(0.55, 0.55), control(0.12, 0.85)],
            checkPoints: [check],
            validRegion: region,
            regionApprovedAt: approved ? Date(timeIntervalSince1970: 1_000) : nil,
            savedAt: Date(timeIntervalSince1970: savedAt)
        )
    }

    static let geometry = try! CalibrationPageGeometry(cropWidth: 612, cropHeight: 792, intrinsicRotationDegrees: 0)
}

@Suite("Coordinate preview")
struct CoordinatePreviewTests {
    private func locate(
        _ latitude: String,
        _ longitude: String,
        inputs: ChartCalibrationInputs = Synthetic.inputs(),
        document: CalibrationDocumentBinding? = nil
    ) throws -> CoordinatePreviewOutcome {
        CoordinatePreview.locate(
            latitudeText: latitude,
            longitudeText: longitude,
            calibration: try inputs.validated(),
            document: document ?? inputs.binding,
            geometry: Synthetic.geometry
        )
    }

    @Test("places a typed coordinate at the page point that the calibration maps back")
    func locatesInsideOutline() throws {
        let target = Synthetic.geo(0.30, 0.40)
        guard case .located(let point, let coordinate) = try locate("\(target.latitude)", "\(target.longitude)") else {
            Issue.record("expected a located point")
            return
        }
        #expect(abs(point.x - 0.30) < 1e-6)
        #expect(abs(point.y - 0.40) < 1e-6)
        #expect(coordinate == target)
        let surface = Synthetic.geometry.surfacePoint(for: point)
        #expect(abs(surface.x - 0.30 * 612) < 1e-3)
        #expect(abs(surface.y - 0.40 * 792) < 1e-3)
    }

    @Test("accepts a decimal comma and a true minus sign")
    func acceptsTypedForms() throws {
        let target = Synthetic.geo(0.30, 0.40)
        let latitude = "\(target.latitude)".replacingOccurrences(of: "-", with: "\u{2212}").replacingOccurrences(
            of: ".", with: ",")
        guard case .located = try locate(latitude, "\(target.longitude)") else {
            Issue.record("expected a located point")
            return
        }
    }

    @Test("shows nothing outside the outline, in a notched inset, or off the page")
    func refusesOutsideRegion() throws {
        // Inside the page but in the excluded inset.
        let inset = Synthetic.geo(0.80, 0.80)
        #expect(try locate("\(inset.latitude)", "\(inset.longitude)") == .outsideCalibratedArea)
        // Inside the bounding box of the outline margin but outside the outline.
        let margin = Synthetic.geo(0.02, 0.50)
        #expect(try locate("\(margin.latitude)", "\(margin.longitude)") == .outsideCalibratedArea)
        // Far from the chart.
        #expect(try locate("10", "10") == .outsideCalibratedArea)
        // Mapped beyond the page edge.
        let beyond = Synthetic.geo(1.4, 0.5)
        #expect(try locate("\(beyond.latitude)", "\(beyond.longitude)") == .outsideCalibratedArea)
    }

    @Test("reports which entry is unusable and never guesses")
    func rejectsBadEntry() throws {
        #expect(try locate("", "151") == .invalidEntry(.latitude))
        #expect(try locate("91", "151") == .invalidEntry(.latitude))
        #expect(try locate("-33.75", "") == .invalidEntry(.longitude))
        #expect(try locate("-33.75", "181") == .invalidEntry(.longitude))
        #expect(try locate("-33.75", "15x") == .invalidEntry(.longitude))
        #expect(try locate("nan", "151") == .invalidEntry(.latitude))
    }

    @Test("refuses a page or revision other than the one the calibration was saved for")
    func refusesOtherDocument() throws {
        let target = Synthetic.geo(0.30, 0.40)
        let inputs = Synthetic.inputs()
        for other in [
            CalibrationDocumentBinding(
                assetSHA256: String(repeating: "cd", count: 32), edition: "synthetic-A", page: 2),
            CalibrationDocumentBinding(assetSHA256: Synthetic.sha, edition: "synthetic-A", page: 3),
            CalibrationDocumentBinding(assetSHA256: Synthetic.sha, edition: "synthetic-B", page: 2),
            CalibrationDocumentBinding(assetSHA256: Synthetic.sha, edition: "synthetic-A", page: 2, frame: "inset"),
        ] {
            #expect(try locate("\(target.latitude)", "\(target.longitude)", document: other) == .documentMismatch)
        }
    }

    @Test("candidates keep only validated inputs for the verified revision and page")
    func candidateFiltering() {
        let other = String(repeating: "cd", count: 32)
        let records = [
            Synthetic.inputs(page: 2),
            Synthetic.inputs(page: 3),
            Synthetic.inputs(sha: other, page: 2),
            Synthetic.inputs(edition: "unapproved", page: 2, frame: "b", approved: false),
            // Check point too far from the fit: the fit fails and it is not offered.
            Synthetic.inputs(
                edition: "bad fit", page: 2, frame: "c", check: Synthetic.control(0.5, 0.55).moved(latitudeBy: 0.5)),
        ]
        let page2 = CoordinatePreview.candidates(from: records, verifiedSHA256: Synthetic.sha.uppercased(), page: 2)
        #expect(page2.map(\.edition) == ["synthetic-A"])
        #expect(CoordinatePreview.candidates(from: records, verifiedSHA256: Synthetic.sha).map(\.page) == [2, 3])
        #expect(CoordinatePreview.candidates(from: records, verifiedSHA256: String(repeating: "ee", count: 32)).isEmpty)
    }

    @Test("several valid calibrations for one page stay separate so the pilot must choose")
    func ambiguousCandidates() {
        let records = [
            Synthetic.inputs(edition: "synthetic-A", page: 2),
            Synthetic.inputs(edition: "synthetic-A", page: 2, frame: "north"),
        ]
        let candidates = CoordinatePreview.candidates(from: records, verifiedSHA256: Synthetic.sha, page: 2)
        #expect(candidates.count == 2)
        #expect(Set(candidates.map(\.id)).count == 2)
    }

    @Test("a repeated scope keeps only the newest save")
    func newestWins() {
        let records = [
            Synthetic.inputs(edition: "old", savedAt: 1_500),
            Synthetic.inputs(edition: "new", savedAt: 2_500),
            Synthetic.inputs(edition: "older", savedAt: 1_000),
        ]
        let candidates = CoordinatePreview.candidates(from: records, verifiedSHA256: Synthetic.sha, page: 2)
        #expect(candidates.map(\.edition) == ["new"])
    }
}

extension CalibrationControlPoint {
    fileprivate func moved(latitudeBy delta: Double) -> CalibrationControlPoint {
        CalibrationControlPoint(
            page: page,
            coordinate: CalibrationGeoPoint(latitude: coordinate.latitude + delta, longitude: coordinate.longitude)
        )
    }
}
