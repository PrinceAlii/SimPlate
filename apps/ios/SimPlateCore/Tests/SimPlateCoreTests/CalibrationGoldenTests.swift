import Foundation
import Testing

@testable import SimPlateCore

private struct CalibrationVectorFixture: Decodable {
    struct Binding: Decodable {
        let assetSHA256: String
        let edition: String
        let page: Int
        let frame: String

        var value: CalibrationDocumentBinding {
            CalibrationDocumentBinding(assetSHA256: assetSHA256, edition: edition, page: page, frame: frame)
        }
    }

    struct Policy: Decodable {
        let maximumResidualMeters: Double
        let minimumReferencePageSpan: Double

        var value: CalibrationAcceptancePolicy {
            CalibrationAcceptancePolicy(
                maximumResidualMeters: maximumResidualMeters,
                minimumReferencePageSpan: minimumReferencePageSpan
            )
        }
    }

    struct ControlPoint: Decodable {
        let page: [Double]
        let coordinate: [Double]

        var value: CalibrationControlPoint {
            CalibrationControlPoint(
                page: CalibrationPagePoint(x: page[0], y: page[1]),
                coordinate: CalibrationGeoPoint(latitude: coordinate[0], longitude: coordinate[1])
            )
        }
    }

    struct Vector: Decodable {
        let id: String
        let kind: CalibrationTransformKind
        let binding: Binding
        let chartClass: String
        let policy: Policy
        let expectedMatrix: [Double]?
        let referencePoints: [ControlPoint]?
        let checkPoints: [CheckPoint]
        let validRegion: [[Double]]?
        let referenceVector: String?
        let expectedOutcome: String?

        struct CheckPoint: Decodable {
            let page: [Double]
            let coordinate: [Double]
            let expectedResidualMeters: Double

            var value: CalibrationControlPoint {
                CalibrationControlPoint(
                    page: CalibrationPagePoint(x: page[0], y: page[1]),
                    coordinate: CalibrationGeoPoint(latitude: coordinate[0], longitude: coordinate[1])
                )
            }
        }
    }

    struct RegionVectors: Decodable {
        struct MultiInset: Decodable {
            let page: Int
            let validRegion: [[Double]]
            let inside: [[Double]]
            let outside: [[Double]]
        }

        struct Concave: Decodable {
            let validRegion: [[Double]]
            let inside: [[Double]]
            let outsideInBoundingBoxNotch: [Double]
        }

        let multiInsetPlanPageOne: MultiInset
        let concavePlan: Concave
    }

    struct BindingMismatch: Decodable {
        let change: String
        let stringValue: String?
        let integerValue: Int?
    }

    let vectors: [Vector]
    let regionVectors: RegionVectors
    let bindingMismatchVectors: [BindingMismatch]

    static func load() throws -> Self {
        let url = Contracts.dir.appendingPathComponent("testdata/calibration/calibration-vectors.synthetic.json")
        return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
    }

    func point(_ raw: [Double]) -> CalibrationPagePoint {
        CalibrationPagePoint(x: raw[0], y: raw[1])
    }

    func region(_ raw: [[Double]]) -> [CalibrationPagePoint] {
        raw.map(point)
    }
}

@Suite("Synthetic calibration vectors")
struct CalibrationGoldenTests {
    private func fixture() throws -> CalibrationVectorFixture { try CalibrationVectorFixture.load() }

    private func vector(_ id: String, in fixture: CalibrationVectorFixture) throws -> CalibrationVectorFixture.Vector {
        try #require(fixture.vectors.first { $0.id == id })
    }

    private func request(
        _ vector: CalibrationVectorFixture.Vector,
        fixture: CalibrationVectorFixture,
        checkPoints: [CalibrationVectorFixture.Vector.CheckPoint]? = nil,
        region: [[Double]]? = nil
    ) throws -> CalibrationFitRequest {
        let refs: [CalibrationVectorFixture.ControlPoint]
        let reference: CalibrationVectorFixture.Vector?
        if let points = vector.referencePoints {
            refs = points
            reference = nil
        } else if let referenceID = vector.referenceVector {
            let referencedVector = try self.vector(referenceID, in: fixture)
            refs = referencedVector.referencePoints ?? []
            reference = referencedVector
        } else {
            refs = []
            reference = nil
        }
        let validRegion = region ?? vector.validRegion ?? reference?.validRegion ?? []
        return CalibrationFitRequest(
            binding: vector.binding.value,
            kind: vector.kind,
            referencePoints: refs.map(\.value),
            checkPoints: (checkPoints ?? vector.checkPoints).map(\.value),
            validRegion: fixture.region(validRegion),
            chartClass: vector.chartClass,
            policy: vector.policy.value
        )
    }

    @Test("fits the shared affine and projective goldens and checks residuals in meters")
    func fitsGoldens() throws {
        let fixture = try fixture()
        for id in ["affine-independent-check", "projective-independent-check"] {
            let vector = try vector(id, in: fixture)
            let result = try ManualChartCalibration.fit(request: request(vector, fixture: fixture))
            let expectedMatrix = try #require(vector.expectedMatrix)
            let actualMatrix: [Double]
            let normalizedExpectedMatrix: [Double]
            if vector.kind == .projective {
                let actualScale = try #require(result.transform.matrix.last)
                let expectedScale = try #require(expectedMatrix.last)
                actualMatrix = result.transform.matrix.map { $0 / actualScale }
                normalizedExpectedMatrix = expectedMatrix.map { $0 / expectedScale }
            } else {
                actualMatrix = result.transform.matrix
                normalizedExpectedMatrix = expectedMatrix
            }

            #expect(result.transform.kind == vector.kind, Comment(rawValue: id))
            #expect(actualMatrix.count == normalizedExpectedMatrix.count, Comment(rawValue: id))
            for (actual, expected) in zip(actualMatrix, normalizedExpectedMatrix) {
                #expect(abs(actual - expected) < 1e-6, Comment(rawValue: "\(id): \(actual) != \(expected)"))
            }
            #expect(
                result.referenceResidualMeters.count == (vector.referencePoints?.count ?? -1), Comment(rawValue: id))
            #expect(result.checkResidualMeters.count == vector.checkPoints.count, Comment(rawValue: id))
            for residual in result.referenceResidualMeters {
                #expect(residual < 0.01, Comment(rawValue: "\(id) reference residual should be near zero meters"))
            }
            for (actual, check) in zip(result.checkResidualMeters, vector.checkPoints) {
                #expect(
                    abs(actual - check.expectedResidualMeters) < 0.01,
                    Comment(rawValue: "\(id) independent check in meters"))
            }
            let worstCheckResidual = try #require(result.checkResidualMeters.max())
            #expect(
                abs(result.worstResidualMeters - max(worstCheckResidual, result.referenceResidualMeters.max() ?? 0))
                    < 0.01, Comment(rawValue: id))
            for raw in [[0.15, 0.2], [0.85, 0.2], [0.85, 0.35], [0.15, 0.35]] {
                let page = fixture.point(raw)
                let coordinate = try #require(result.coordinate(for: page, matching: vector.binding.value))
                let roundTrip = try #require(result.pagePoint(for: coordinate, matching: vector.binding.value))
                #expect(abs(roundTrip.x - page.x) < 1e-7, "\(id) inverse x at \(raw)")
                #expect(abs(roundTrip.y - page.y) < 1e-7, "\(id) inverse y at \(raw)")
            }
        }
    }

    @Test("gates forward and inverse coordinates by exact asset, edition, page, frame, and concave region")
    func bindingAndRegionGates() throws {
        let fixture = try fixture()
        let affine = try vector("affine-independent-check", in: fixture)
        let region = fixture.regionVectors.concavePlan
        let result = try ManualChartCalibration.fit(
            request: request(affine, fixture: fixture, region: region.validRegion))
        let matching = affine.binding.value

        for raw in region.inside {
            let page = fixture.point(raw)
            let coordinate = try #require(result.coordinate(for: page, matching: matching))
            let roundTrip = try #require(result.pagePoint(for: coordinate, matching: matching))
            #expect(abs(roundTrip.x - page.x) < 1e-8)
            #expect(abs(roundTrip.y - page.y) < 1e-8)
        }

        let notch = fixture.point(region.outsideInBoundingBoxNotch)
        #expect(result.coordinate(for: notch, matching: matching) == nil)

        let outsidePage = fixture.point(region.outsideInBoundingBoxNotch)
        let outsideCoordinate = applyAffine(try #require(affine.expectedMatrix), outsidePage)
        #expect(result.pagePoint(for: outsideCoordinate, matching: matching) == nil)

        let page = fixture.point(region.inside[0])
        let coordinate = try #require(result.coordinate(for: page, matching: matching))
        let changedBindings = fixture.bindingMismatchVectors.map { mismatch -> CalibrationDocumentBinding in
            switch mismatch.change {
            case "assetSHA256":
                return CalibrationDocumentBinding(
                    assetSHA256: mismatch.stringValue ?? "", edition: matching.edition, page: matching.page,
                    frame: matching.frame)
            case "edition":
                return CalibrationDocumentBinding(
                    assetSHA256: matching.assetSHA256, edition: mismatch.stringValue ?? "", page: matching.page,
                    frame: matching.frame)
            case "page":
                return CalibrationDocumentBinding(
                    assetSHA256: matching.assetSHA256, edition: matching.edition, page: mismatch.integerValue ?? 0,
                    frame: matching.frame)
            case "frame":
                return CalibrationDocumentBinding(
                    assetSHA256: matching.assetSHA256, edition: matching.edition, page: matching.page,
                    frame: mismatch.stringValue ?? "")
            default:
                Issue.record("unknown binding mismatch \(mismatch.change)")
                return matching
            }
        }
        for changed in changedBindings {
            #expect(result.coordinate(for: page, matching: changed) == nil)
            #expect(result.pagePoint(for: coordinate, matching: changed) == nil)
        }
    }

    @Test("uses the synthetic multi-inset region to keep inset, profile, and edge exterior points uncalibrated")
    func multiInsetRegion() throws {
        let fixture = try fixture()
        let affine = try vector("affine-independent-check", in: fixture)
        let region = fixture.regionVectors.multiInsetPlanPageOne
        #expect(affine.binding.page == region.page)
        let result = try ManualChartCalibration.fit(
            request: request(affine, fixture: fixture, region: region.validRegion))
        let matching = affine.binding.value

        for raw in region.inside {
            #expect(result.coordinate(for: fixture.point(raw), matching: matching) != nil)
        }
        for raw in region.outside {
            #expect(result.coordinate(for: fixture.point(raw), matching: matching) == nil, "outside page point \(raw)")
        }
    }

    @Test("rejects a calibration checkpoint inside the page but outside the approved plan polygon")
    func rejectsCheckpointOutsidePlan() throws {
        let fixture = try fixture()
        let affine = try vector("affine-independent-check", in: fixture)
        let region = fixture.regionVectors.concavePlan
        let baseRequest = try request(affine, fixture: fixture, region: region.validRegion)
        let outsidePage = fixture.point(region.outsideInBoundingBoxNotch)
        let outsideCheck = CalibrationControlPoint(
            page: outsidePage,
            coordinate: applyAffine(try #require(affine.expectedMatrix), outsidePage)
        )
        let outsideRequest = CalibrationFitRequest(
            binding: baseRequest.binding,
            kind: baseRequest.kind,
            referencePoints: baseRequest.referencePoints,
            checkPoints: [outsideCheck],
            validRegion: baseRequest.validRegion,
            chartClass: baseRequest.chartClass,
            policy: baseRequest.policy
        )

        #expect(throws: CalibrationError.controlOutsideValidRegion) {
            try ManualChartCalibration.fit(request: outsideRequest)
        }
    }

    @Test("rejects a projective horizon that crosses the approved region even when controls fit")
    func rejectsInternalProjectiveHorizon() throws {
        let fixture = try fixture()
        let horizon = try vector("projective-horizon-crosses-region", in: fixture)
        #expect(throws: CalibrationError.transformInvalid) {
            try ManualChartCalibration.fit(request: request(horizon, fixture: fixture))
        }
    }

    @Test("rejects a bad independent checkpoint rather than hiding its outlier residual")
    func rejectsCheckpointOutlier() throws {
        let fixture = try fixture()
        let outlier = try vector("independent-check-outlier", in: fixture)
        #expect(throws: CalibrationError.residualExceeded) {
            try ManualChartCalibration.fit(request: request(outlier, fixture: fixture))
        }
    }

    @Test("rejects degenerate and invalid calibration inputs")
    func rejectsInvalidInputs() throws {
        let fixture = try fixture()
        let base = try vector("affine-independent-check", in: fixture)
        let refs = try #require(base.referencePoints).map(\.value)
        let checks = base.checkPoints.map(\.value)
        let region = fixture.region(base.validRegion ?? [])

        func fit(
            binding: CalibrationDocumentBinding? = nil,
            references: [CalibrationControlPoint]? = nil,
            checkPoints: [CalibrationControlPoint]? = nil,
            validRegion: [CalibrationPagePoint]? = nil,
            policy: CalibrationAcceptancePolicy? = nil
        ) throws -> ValidatedChartCalibration {
            try ManualChartCalibration.fit(
                request: CalibrationFitRequest(
                    binding: binding ?? base.binding.value,
                    kind: base.kind,
                    referencePoints: references ?? refs,
                    checkPoints: checkPoints ?? checks,
                    validRegion: validRegion ?? region,
                    chartClass: base.chartClass,
                    policy: policy ?? base.policy.value
                ))
        }

        #expect(throws: CalibrationError.weakGeometry) {
            let linePoints = (0..<5).map { index -> CalibrationControlPoint in
                let x = 0.1 + Double(index) * 0.18
                let wiggle = index.isMultiple(of: 2) ? -1e-6 : 1e-6
                let y = 0.1 + Double(index) * 0.1 + wiggle
                let latitude = -50.2 + 0.015 * x - 0.045 * y
                let longitude = 121 + 0.06 * x + 0.01 * y
                return CalibrationControlPoint(
                    page: CalibrationPagePoint(x: x, y: y),
                    coordinate: CalibrationGeoPoint(latitude: latitude, longitude: longitude)
                )
            }
            _ = try fit(references: linePoints)
        }
        #expect(throws: CalibrationError.insufficientReferencePoints) { _ = try fit(references: Array(refs.prefix(3))) }
        #expect(throws: CalibrationError.insufficientCheckPoints) { _ = try fit(checkPoints: []) }
        #expect(throws: CalibrationError.duplicateControlPoint) {
            _ = try fit(references: Array(refs.prefix(4)) + [refs[0]])
        }
        #expect(throws: CalibrationError.invalidCoordinate) {
            let bad = CalibrationControlPoint(
                page: CalibrationPagePoint(x: 1.01, y: 0.4), coordinate: refs[0].coordinate)
            _ = try fit(references: [bad] + Array(refs.dropFirst()))
        }
        #expect(throws: CalibrationError.invalidCoordinate) {
            let bad = CalibrationControlPoint(
                page: CalibrationPagePoint(x: 0.3, y: .nan), coordinate: refs[0].coordinate)
            _ = try fit(references: [bad] + Array(refs.dropFirst()))
        }
        #expect(throws: CalibrationError.invalidPolicy) {
            try fit(policy: CalibrationAcceptancePolicy(maximumResidualMeters: 0, minimumReferencePageSpan: 0.2))
        }
        #expect(throws: CalibrationError.invalidRegion) { try fit(validRegion: Array(region.prefix(3))) }
        #expect(throws: CalibrationError.invalidBinding) {
            try fit(
                binding: CalibrationDocumentBinding(
                    assetSHA256: "bad", edition: "SYNTHETIC-A", page: 1, frame: "synthetic-plan"))
        }
        #expect(throws: CalibrationError.invalidBinding) {
            try fit(
                binding: CalibrationDocumentBinding(
                    assetSHA256: base.binding.assetSHA256, edition: "SYNTHETIC-A", page: 0, frame: "synthetic-plan"))
        }
    }

    private func applyAffine(_ matrix: [Double], _ point: CalibrationPagePoint) -> CalibrationGeoPoint {
        CalibrationGeoPoint(
            latitude: matrix[0] * point.x + matrix[1] * point.y + matrix[2],
            longitude: matrix[3] * point.x + matrix[4] * point.y + matrix[5]
        )
    }
}
