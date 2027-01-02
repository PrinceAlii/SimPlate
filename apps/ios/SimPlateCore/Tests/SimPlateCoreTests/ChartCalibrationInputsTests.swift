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

    static let region = [
        CalibrationPagePoint(x: 0.05, y: 0.05), CalibrationPagePoint(x: 0.95, y: 0.05),
        CalibrationPagePoint(x: 0.95, y: 0.95), CalibrationPagePoint(x: 0.05, y: 0.95),
    ]

    static func inputs(
        edition: String = "synthetic-A",
        page: Int = 2,
        approved: Bool = true,
        limit: Double = 50,
        check: CalibrationControlPoint = control(0.5, 0.55)
    ) -> ChartCalibrationInputs {
        ChartCalibrationInputs(
            binding: CalibrationDocumentBinding(assetSHA256: sha, edition: edition, page: page),
            kind: .affine,
            chartClass: "synthetic class",
            policy: CalibrationAcceptancePolicy(maximumResidualMeters: limit, minimumReferencePageSpan: 0.3),
            referencePoints: [control(0.1, 0.1), control(0.9, 0.12), control(0.88, 0.9), control(0.12, 0.85)],
            checkPoints: [check],
            validRegion: region,
            regionApprovedAt: approved ? Date(timeIntervalSince1970: 1_000) : nil,
            savedAt: Date(timeIntervalSince1970: 2_000)
        )
    }
}

@Suite("Chart calibration inputs")
struct ChartCalibrationInputsTests {
    @Test("fits and maps inside the approved outline only for the exact binding")
    func fitsAndBinds() throws {
        let calibration = try Synthetic.inputs().validated()
        let binding = Synthetic.inputs().binding
        let inside = CalibrationPagePoint(x: 0.5, y: 0.5)
        let coordinate = try #require(calibration.coordinate(for: inside, matching: binding))
        #expect(abs(coordinate.latitude - Synthetic.geo(0.5, 0.5).latitude) < 1e-4)
        #expect(calibration.coordinate(for: CalibrationPagePoint(x: 0.01, y: 0.5), matching: binding) == nil)
        for other in [
            CalibrationDocumentBinding(
                assetSHA256: String(repeating: "cd", count: 32), edition: "synthetic-A", page: 2),
            CalibrationDocumentBinding(assetSHA256: Synthetic.sha, edition: "synthetic-B", page: 2),
            CalibrationDocumentBinding(assetSHA256: Synthetic.sha, edition: "synthetic-A", page: 3),
        ] {
            #expect(calibration.coordinate(for: inside, matching: other) == nil)
        }
    }

    @Test("round-trips through JSON and fits again")
    func roundTrip() throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(Synthetic.inputs())
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let decoded = try decoder.decode(ChartCalibrationInputs.self, from: data)
        #expect(decoded == Synthetic.inputs())
        #expect(throws: Never.self) { try decoded.validated() }
    }

    @Test("refuses an outline the pilot did not approve")
    func requiresApproval() {
        #expect(throws: ChartCalibrationInputsError.regionNotApproved) {
            try Synthetic.inputs(approved: false).validated()
        }
    }

    @Test("refuses a check point that does not agree with the reference points")
    func failedCheck() {
        let wrong = CalibrationControlPoint(
            page: CalibrationPagePoint(x: 0.5, y: 0.55),
            coordinate: CalibrationGeoPoint(latitude: -33.70 - 0.10 * 0.55 + 0.01, longitude: 151.06)
        )
        #expect(throws: CalibrationError.residualExceeded) {
            try Synthetic.inputs(check: wrong).validated()
        }
    }

    @Test("refuses fewer than four reference points and a missing check point")
    func counts() {
        let base = Synthetic.inputs()
        let three = ChartCalibrationInputs(
            binding: base.binding, kind: .affine, chartClass: base.chartClass, policy: base.policy,
            referencePoints: Array(base.referencePoints.prefix(3)), checkPoints: base.checkPoints,
            validRegion: base.validRegion, regionApprovedAt: base.regionApprovedAt, savedAt: base.savedAt
        )
        #expect(throws: CalibrationError.insufficientReferencePoints) { try three.validated() }
        let noCheck = ChartCalibrationInputs(
            binding: base.binding, kind: .affine, chartClass: base.chartClass, policy: base.policy,
            referencePoints: base.referencePoints, checkPoints: [],
            validRegion: base.validRegion, regionApprovedAt: base.regionApprovedAt, savedAt: base.savedAt
        )
        #expect(throws: CalibrationError.insufficientCheckPoints) { try noCheck.validated() }
    }

    @Test("a notched outline excludes an inset even when its bounding box contains it")
    func insetCutout() throws {
        let base = Synthetic.inputs()
        let notched = [
            CalibrationPagePoint(x: 0.05, y: 0.05), CalibrationPagePoint(x: 0.95, y: 0.05),
            CalibrationPagePoint(x: 0.95, y: 0.40), CalibrationPagePoint(x: 0.60, y: 0.40),
            CalibrationPagePoint(x: 0.60, y: 0.60), CalibrationPagePoint(x: 0.95, y: 0.60),
            CalibrationPagePoint(x: 0.95, y: 0.95), CalibrationPagePoint(x: 0.05, y: 0.95),
        ]
        let shaped = ChartCalibrationInputs(
            binding: base.binding, kind: .affine, chartClass: base.chartClass, policy: base.policy,
            referencePoints: base.referencePoints.map { $0 },
            checkPoints: [Synthetic.control(0.3, 0.5)], validRegion: notched,
            regionApprovedAt: base.regionApprovedAt, savedAt: base.savedAt
        )
        let calibration = try shaped.validated()
        #expect(calibration.coordinate(for: CalibrationPagePoint(x: 0.8, y: 0.5), matching: base.binding) == nil)
        #expect(calibration.coordinate(for: CalibrationPagePoint(x: 0.3, y: 0.5), matching: base.binding) != nil)
    }

    @Test("an unknown stored schema version is not trusted")
    func futureVersion() throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        var object = try #require(
            JSONSerialization.jsonObject(with: encoder.encode(Synthetic.inputs())) as? [String: Any]
        )
        object["schemaVersion"] = 2
        let data = try JSONSerialization.data(withJSONObject: object)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let decoded = try decoder.decode(ChartCalibrationInputs.self, from: data)
        #expect(throws: ChartCalibrationInputsError.unsupportedSchemaVersion) { try decoded.validated() }
    }

    @Test("scope key separates revision and page, and one page of one file keeps one calibration")
    func scopeKeys() {
        #expect(Synthetic.inputs().scopeKey != Synthetic.inputs(page: 3).scopeKey)
        #expect(Synthetic.inputs().scopeKey == Synthetic.inputs(edition: "synthetic-B").scopeKey)
        let other = ChartCalibrationInputs(
            binding: CalibrationDocumentBinding(
                assetSHA256: String(repeating: "cd", count: 32), edition: "synthetic-A", page: 2),
            kind: .affine, chartClass: "c", policy: Synthetic.inputs().policy,
            referencePoints: [], checkPoints: [], validRegion: [], regionApprovedAt: nil, savedAt: Date()
        )
        #expect(other.scopeKey != Synthetic.inputs().scopeKey)
    }
}

@Suite("Calibration page geometry and number parsing")
struct CalibrationPageGeometryTests {
    @Test("normalizes inside the crop rect and rejects points outside it")
    func normalizes() throws {
        let geometry = try CalibrationPageGeometry(cropWidth: 400, cropHeight: 200, intrinsicRotationDegrees: 0)
        #expect(geometry.normalizedPoint(surfaceX: 100, surfaceY: 50) == CalibrationPagePoint(x: 0.25, y: 0.25))
        #expect(geometry.normalizedPoint(surfaceX: 0, surfaceY: 200) == CalibrationPagePoint(x: 0, y: 1))
        #expect(geometry.normalizedPoint(surfaceX: -0.1, surfaceY: 10) == nil)
        #expect(geometry.normalizedPoint(surfaceX: 401, surfaceY: 10) == nil)
        #expect(geometry.normalizedPoint(surfaceX: .nan, surfaceY: 10) == nil)
        let surface = geometry.surfacePoint(for: CalibrationPagePoint(x: 0.5, y: 0.75))
        #expect(surface.x == 200 && surface.y == 150)
    }

    @Test("reduces any multiple of 90 degrees and swaps the surface for quarter turns")
    func rotations() throws {
        let expected: [(input: Int, reduced: Int, width: Double, height: Double)] = [
            (0, 0, 400, 200), (90, 90, 200, 400), (180, 180, 400, 200), (270, 270, 200, 400),
            (360, 0, 400, 200), (-90, 270, 200, 400), (450, 90, 200, 400), (-180, 180, 400, 200),
        ]
        for row in expected {
            let geometry = try CalibrationPageGeometry(
                cropWidth: 400, cropHeight: 200, intrinsicRotationDegrees: row.input)
            #expect(geometry.intrinsicRotationDegrees == row.reduced, "\(row.input)")
            #expect(geometry.surfaceWidth == row.width && geometry.surfaceHeight == row.height, "\(row.input)")
            #expect(geometry.cropWidth == 400 && geometry.cropHeight == 200)
        }
        let turned = try CalibrationPageGeometry(cropWidth: 400, cropHeight: 200, intrinsicRotationDegrees: 90)
        #expect(turned.normalizedPoint(surfaceX: 100, surfaceY: 300) == CalibrationPagePoint(x: 0.5, y: 0.75))
        #expect(turned.normalizedPoint(surfaceX: 300, surfaceY: 10) == nil)
        let surface = turned.surfacePoint(for: CalibrationPagePoint(x: 0.5, y: 0.75))
        #expect(surface.x == 100 && surface.y == 300)
    }

    @Test("rejects rotations that aren't multiples of 90 and unusable crop rects")
    func gates() {
        for rotation in [1, 45, 89, -30, 135] {
            #expect(throws: CalibrationPageGeometryError.invalidRotation, "\(rotation)") {
                try CalibrationPageGeometry(cropWidth: 10, cropHeight: 10, intrinsicRotationDegrees: rotation)
            }
        }
        for size in [(0.0, 10.0), (10.0, -1.0), (.nan, 10.0), (10.0, .infinity)] {
            #expect(throws: CalibrationPageGeometryError.invalidCropRect) {
                try CalibrationPageGeometry(cropWidth: size.0, cropHeight: size.1, intrinsicRotationDegrees: 0)
            }
        }
    }

    @Test("parses typed coordinates strictly")
    func parses() {
        #expect(CalibrationNumberParser.latitude("-33.9461") == -33.9461)
        #expect(CalibrationNumberParser.latitude("\u{2212}33,9461") == -33.9461)
        #expect(CalibrationNumberParser.longitude(" 151.1772 ") == 151.1772)
        #expect(CalibrationNumberParser.latitude("91") == nil)
        #expect(CalibrationNumberParser.longitude("-180.5") == nil)
        for bad in ["", "-", "1e3", "nan", "inf", "12 34", "1.2.3", "1,234.5", "3-4", "S33.9"] {
            #expect(CalibrationNumberParser.decimal(bad) == nil, "\(bad)")
        }
        #expect(CalibrationNumberParser.positive("0") == nil)
        #expect(CalibrationNumberParser.positive("25") == 25)
    }
}
