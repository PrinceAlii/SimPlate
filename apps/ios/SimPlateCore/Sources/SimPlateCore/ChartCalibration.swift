import Foundation

public struct CalibrationDocumentBinding: Codable, Equatable, Hashable, Sendable {
    /// SHA-256 of the exact document revision, normalized to lowercase hexadecimal.
    public let assetSHA256: String
    public let edition: String
    /// Contract page numbering is one-based.
    public let page: Int
    public let frame: String?

    public init(assetSHA256: String, edition: String, page: Int, frame: String? = nil) {
        self.assetSHA256 = assetSHA256.lowercased()
        self.edition = edition
        self.page = page
        self.frame = frame
    }
}

/// Normalized, unrotated document coordinates. Origin is top-left, x points right, y points down.
public struct CalibrationPagePoint: Codable, Equatable, Hashable, Sendable {
    public let x: Double
    public let y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public struct CalibrationGeoPoint: Codable, Equatable, Hashable, Sendable {
    public let latitude: Double
    public let longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct CalibrationControlPoint: Codable, Equatable, Sendable {
    public let page: CalibrationPagePoint
    public let coordinate: CalibrationGeoPoint

    public init(page: CalibrationPagePoint, coordinate: CalibrationGeoPoint) {
        self.page = page
        self.coordinate = coordinate
    }
}

public enum CalibrationTransformKind: String, Codable, Equatable, Sendable {
    case affine
    case projective
}

/// All acceptance thresholds are supplied by the caller after chart-class evaluation.
/// `minimumReferencePageSpan` is required on both page axes and in every direction
/// (minimum width of the reference-point hull), in normalized page units.
public struct CalibrationAcceptancePolicy: Codable, Equatable, Sendable {
    public let maximumResidualMeters: Double
    public let minimumReferencePageSpan: Double

    public init(maximumResidualMeters: Double, minimumReferencePageSpan: Double) {
        self.maximumResidualMeters = maximumResidualMeters
        self.minimumReferencePageSpan = minimumReferencePageSpan
    }
}

public struct CalibrationFitRequest: Sendable {
    public let binding: CalibrationDocumentBinding
    public let kind: CalibrationTransformKind
    public let referencePoints: [CalibrationControlPoint]
    public let checkPoints: [CalibrationControlPoint]
    public let validRegion: [CalibrationPagePoint]
    public let chartClass: String
    public let policy: CalibrationAcceptancePolicy

    public init(
        binding: CalibrationDocumentBinding,
        kind: CalibrationTransformKind,
        referencePoints: [CalibrationControlPoint],
        checkPoints: [CalibrationControlPoint],
        validRegion: [CalibrationPagePoint],
        chartClass: String,
        policy: CalibrationAcceptancePolicy
    ) {
        self.binding = binding
        self.kind = kind
        self.referencePoints = referencePoints
        self.checkPoints = checkPoints
        self.validRegion = validRegion
        self.chartClass = chartClass
        self.policy = policy
    }
}

public enum CalibrationError: Error, Equatable, Sendable {
    case invalidBinding
    case invalidCoordinate
    case invalidPolicy
    case invalidRegion
    case insufficientReferencePoints
    case insufficientCheckPoints
    case duplicateControlPoint
    case controlOutsideValidRegion
    case weakGeometry
    case unsupportedAntimeridian
    case unsupportedLatitude
    case transformInvalid
    case residualExceeded
}

/// Row-major page-to-latitude/longitude matrix. Affine matrices have 6 values;
/// projective matrices have 9. The coefficients follow the fixture convention.
public struct CalibrationTransform: Equatable, Sendable {
    public let kind: CalibrationTransformKind
    public let matrix: [Double]
    private let inverseMatrix: [Double]

    fileprivate init(kind: CalibrationTransformKind, matrix: [Double], inverseMatrix: [Double]) {
        self.kind = kind
        self.matrix = matrix
        self.inverseMatrix = inverseMatrix
    }

    fileprivate func coordinate(for page: CalibrationPagePoint) -> CalibrationGeoPoint? {
        let h = homogeneousMatrix
        let denominator = h[6] * page.x + h[7] * page.y + h[8]
        guard denominator.isFinite,
            abs(denominator) > Self.denominatorMargin(h, x: page.x, y: page.y)
        else { return nil }
        let latitude = (h[0] * page.x + h[1] * page.y + h[2]) / denominator
        let longitude = (h[3] * page.x + h[4] * page.y + h[5]) / denominator
        guard Self.isValidCoordinate(latitude: latitude, longitude: longitude) else { return nil }
        return CalibrationGeoPoint(latitude: latitude, longitude: longitude)
    }

    fileprivate func pagePoint(for coordinate: CalibrationGeoPoint) -> CalibrationPagePoint? {
        guard Self.isValidCoordinate(latitude: coordinate.latitude, longitude: coordinate.longitude) else { return nil }
        let inverse = inverseMatrix
        let denominator = inverse[6] * coordinate.latitude + inverse[7] * coordinate.longitude + inverse[8]
        guard denominator.isFinite,
            abs(denominator) > Self.denominatorMargin(inverse, x: coordinate.latitude, y: coordinate.longitude)
        else { return nil }
        let x = (inverse[0] * coordinate.latitude + inverse[1] * coordinate.longitude + inverse[2]) / denominator
        let y = (inverse[3] * coordinate.latitude + inverse[4] * coordinate.longitude + inverse[5]) / denominator
        guard x.isFinite, y.isFinite else { return nil }
        return CalibrationPagePoint(x: x, y: y)
    }

    fileprivate var homogeneousMatrix: [Double] {
        if kind == .affine {
            return [matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5], 0, 0, 1]
        }
        return matrix
    }

    fileprivate static func denominatorMargin(_ matrix: [Double], x: Double, y: Double) -> Double {
        let scale = abs(matrix[6] * x) + abs(matrix[7] * y) + abs(matrix[8])
        return 64 * Double.ulpOfOne * max(scale, Double.leastNormalMagnitude)
    }

    fileprivate static func isValidCoordinate(latitude: Double, longitude: Double) -> Bool {
        latitude.isFinite && longitude.isFinite && (-90...90).contains(latitude) && (-180...180).contains(longitude)
    }

    fileprivate static func inverse(_ matrix: [Double]) -> [Double]? {
        guard matrix.count == 9, matrix.allSatisfy(\.isFinite) else { return nil }
        let scale = matrix.map(abs).max() ?? 0
        guard scale > 0, scale.isFinite else { return nil }
        let m = matrix.map { $0 / scale }
        let cofactors = [
            m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
            m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
            m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3],
        ]
        let determinant = m[0] * cofactors[0] + m[1] * cofactors[3] + m[2] * cofactors[6]
        guard determinant.isFinite, abs(determinant) > 64 * Double.ulpOfOne else { return nil }
        let inverse = cofactors.map { $0 / determinant }
        return inverse.allSatisfy(\.isFinite) ? inverse : nil
    }
}

/// A calibration can only be created by a successful fit. Its safe mapping methods
/// require the exact document binding and keep all points inside the validated region.
public struct ValidatedChartCalibration: Equatable, Sendable {
    public let binding: CalibrationDocumentBinding
    public let transform: CalibrationTransform
    public let validRegion: [CalibrationPagePoint]
    public let chartClass: String
    public let referenceResidualMeters: [Double]
    public let checkResidualMeters: [Double]
    public let worstResidualMeters: Double
    public let maximumResidualMeters: Double

    fileprivate init(
        binding: CalibrationDocumentBinding,
        transform: CalibrationTransform,
        validRegion: [CalibrationPagePoint],
        chartClass: String,
        referenceResidualMeters: [Double],
        checkResidualMeters: [Double],
        maximumResidualMeters: Double
    ) {
        self.binding = binding
        self.transform = transform
        self.validRegion = validRegion
        self.chartClass = chartClass
        self.referenceResidualMeters = referenceResidualMeters
        self.checkResidualMeters = checkResidualMeters
        self.worstResidualMeters = (referenceResidualMeters + checkResidualMeters).max() ?? 0
        self.maximumResidualMeters = maximumResidualMeters
    }

    public func coordinate(for pagePoint: CalibrationPagePoint, matching document: CalibrationDocumentBinding)
        -> CalibrationGeoPoint?
    {
        guard document == binding,
            ManualChartCalibration.isNormalized(pagePoint),
            ManualChartCalibration.contains(pagePoint, in: validRegion),
            let coordinate = transform.coordinate(for: pagePoint)
        else { return nil }
        return coordinate
    }

    public func pagePoint(for coordinate: CalibrationGeoPoint, matching document: CalibrationDocumentBinding)
        -> CalibrationPagePoint?
    {
        guard document == binding,
            let pagePoint = transform.pagePoint(for: coordinate),
            ManualChartCalibration.isNormalized(pagePoint),
            ManualChartCalibration.contains(pagePoint, in: validRegion)
        else { return nil }
        return pagePoint
    }
}

public enum ManualChartCalibration {
    private struct MetricPoint {
        let x: Double
        let y: Double
    }

    private struct Normalization {
        let forward: [Double]
        let inverse: [Double]
    }

    private static let earthRadiusMeters = 6_371_008.8
    private static let degreesToRadians = Double.pi / 180
    private static let radiansToDegrees = 180 / Double.pi
    private static let duplicateCoordinateEpsilon = 32 * Double.ulpOfOne
    private static let maximumConditionNumber = 1 / sqrt(Double.ulpOfOne)

    public static func fit(request: CalibrationFitRequest) throws -> ValidatedChartCalibration {
        try validateBinding(request.binding)
        try validatePolicy(request.policy)
        guard request.referencePoints.count >= 4 else { throw CalibrationError.insufficientReferencePoints }
        guard !request.checkPoints.isEmpty else { throw CalibrationError.insufficientCheckPoints }
        guard !request.chartClass.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CalibrationError.invalidPolicy
        }

        try validateRegion(request.validRegion)
        let allControls = request.referencePoints + request.checkPoints
        guard allControls.allSatisfy({ isNormalized($0.page) && isValidCoordinate($0.coordinate) }) else {
            throw CalibrationError.invalidCoordinate
        }
        guard allControls.allSatisfy({ contains($0.page, in: request.validRegion) }) else {
            throw CalibrationError.controlOutsideValidRegion
        }
        try validateIndependentPoints(allControls)
        try validatePageSpread(
            request.referencePoints.map(\.page), minimumSpan: request.policy.minimumReferencePageSpan)

        let referenceGeographicSpan = maximumGroundSpan(request.referencePoints.map(\.coordinate))
        guard referenceGeographicSpan.isFinite,
            request.policy.maximumResidualMeters < referenceGeographicSpan
        else {
            throw CalibrationError.invalidPolicy
        }

        let origin = try localOrigin(for: request.referencePoints.map(\.coordinate))
        let referenceMetricPoints = try request.referencePoints.map { try project($0.coordinate, around: origin) }
        for control in allControls { _ = try project(control.coordinate, around: origin) }
        let pageReferencePoints = request.referencePoints.map { MetricPoint(x: $0.page.x, y: $0.page.y) }
        let pageNormalization = try normalization(for: pageReferencePoints)
        let metricNormalization = try normalization(for: referenceMetricPoints)

        let referencePagesNormalized = pageReferencePoints.map { applying(pageNormalization.forward, to: $0) }
        let referenceGroundNormalized = referenceMetricPoints.map { applying(metricNormalization.forward, to: $0) }

        let metricHomography: [Double]
        switch request.kind {
        case .affine:
            metricHomography = try fitAffine(page: referencePagesNormalized, ground: referenceGroundNormalized)
        case .projective:
            metricHomography = try fitProjective(page: referencePagesNormalized, ground: referenceGroundNormalized)
        }

        let denormalized = multiply3x3(
            metricNormalization.inverse,
            multiply3x3(metricHomography, pageNormalization.forward)
        )
        guard denormalized.allSatisfy(\.isFinite) else { throw CalibrationError.transformInvalid }

        let geodeticMatrix = try makeGeodeticMatrix(from: denormalized, kind: request.kind, origin: origin)
        let inverseMetricHomography = try inverseHomography(metricHomography)
        let metricToPage = multiply3x3(
            pageNormalization.inverse,
            multiply3x3(inverseMetricHomography, metricNormalization.forward)
        )
        let cosineLatitude = cos(origin.x * degreesToRadians)
        guard abs(cosineLatitude) > sqrt(Double.ulpOfOne) else { throw CalibrationError.unsupportedLatitude }
        let latitudePerMeter = radiansToDegrees / earthRadiusMeters
        let longitudePerMeter = radiansToDegrees / (earthRadiusMeters * cosineLatitude)
        let geoToMetric = [
            0, 1 / longitudePerMeter, -origin.y / longitudePerMeter,
            1 / latitudePerMeter, 0, -origin.x / latitudePerMeter,
            0, 0, 1,
        ]
        let inverseGeodetic = try canonicalHomography(multiply3x3(metricToPage, geoToMetric))
        let transform = try makeTransform(kind: request.kind, matrix: geodeticMatrix, inverseMatrix: inverseGeodetic)
        try validateProjectiveDenominator(
            transform: transform, region: request.validRegion, controls: allControls.map(\.page))

        var referenceResiduals: [Double] = []
        for control in request.referencePoints {
            guard let predicted = transform.coordinate(for: control.page) else {
                throw CalibrationError.transformInvalid
            }
            let residual = distanceMeters(predicted, control.coordinate)
            guard residual.isFinite else { throw CalibrationError.transformInvalid }
            referenceResiduals.append(residual)
        }

        var checkResiduals: [Double] = []
        for control in request.checkPoints {
            guard let predicted = transform.coordinate(for: control.page) else {
                throw CalibrationError.transformInvalid
            }
            let residual = distanceMeters(predicted, control.coordinate)
            guard residual.isFinite else { throw CalibrationError.transformInvalid }
            checkResiduals.append(residual)
        }

        guard (referenceResiduals + checkResiduals).allSatisfy({ $0 <= request.policy.maximumResidualMeters }) else {
            throw CalibrationError.residualExceeded
        }

        return ValidatedChartCalibration(
            binding: request.binding,
            transform: transform,
            validRegion: request.validRegion,
            chartClass: request.chartClass,
            referenceResidualMeters: referenceResiduals,
            checkResidualMeters: checkResiduals,
            maximumResidualMeters: request.policy.maximumResidualMeters
        )
    }

    fileprivate static func isNormalized(_ point: CalibrationPagePoint) -> Bool {
        point.x.isFinite && point.y.isFinite && (0...1).contains(point.x) && (0...1).contains(point.y)
    }

    fileprivate static func contains(_ point: CalibrationPagePoint, in polygon: [CalibrationPagePoint]) -> Bool {
        guard polygon.count >= 3 else { return false }
        var inside = false
        for index in polygon.indices {
            let a = polygon[index]
            let b = polygon[(index + 1) % polygon.count]
            if isOnSegment(point, a, b) { return true }
            let crosses = (a.y > point.y) != (b.y > point.y)
            if crosses {
                let xAtY = a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)
                if point.x < xAtY { inside.toggle() }
            }
        }
        return inside
    }

    private static func validateBinding(_ binding: CalibrationDocumentBinding) throws {
        let hash = binding.assetSHA256
        guard hash.utf8.count == 64,
            hash.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
            !binding.edition.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            binding.page >= 1,
            binding.frame?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != true
        else {
            throw CalibrationError.invalidBinding
        }
    }

    private static func validatePolicy(_ policy: CalibrationAcceptancePolicy) throws {
        guard policy.maximumResidualMeters.isFinite,
            policy.maximumResidualMeters > 0,
            policy.maximumResidualMeters < Double.pi * earthRadiusMeters,
            policy.minimumReferencePageSpan.isFinite,
            policy.minimumReferencePageSpan > 0,
            policy.minimumReferencePageSpan <= 1
        else {
            throw CalibrationError.invalidPolicy
        }
    }

    private static func isValidCoordinate(_ coordinate: CalibrationGeoPoint) -> Bool {
        coordinate.latitude.isFinite && coordinate.longitude.isFinite && (-90...90).contains(coordinate.latitude)
            && (-180...180).contains(coordinate.longitude)
    }

    private static func validatePageSpread(_ points: [CalibrationPagePoint], minimumSpan: Double) throws {
        let xSpan = (points.map(\.x).max() ?? 0) - (points.map(\.x).min() ?? 0)
        let ySpan = (points.map(\.y).max() ?? 0) - (points.map(\.y).min() ?? 0)
        guard xSpan >= minimumSpan, ySpan >= minimumSpan else { throw CalibrationError.weakGeometry }

        let hull = convexHull(points)
        guard hull.count >= 3 else { throw CalibrationError.weakGeometry }
        var minimumWidth = Double.infinity
        for index in hull.indices {
            let a = hull[index]
            let b = hull[(index + 1) % hull.count]
            let dx = b.x - a.x
            let dy = b.y - a.y
            let edgeLength = hypot(dx, dy)
            guard edgeLength.isFinite, edgeLength > Double.leastNormalMagnitude else {
                throw CalibrationError.weakGeometry
            }
            let normalX = -dy / edgeLength
            let normalY = dx / edgeLength
            let projections = hull.map { $0.x * normalX + $0.y * normalY }
            let width = (projections.max() ?? 0) - (projections.min() ?? 0)
            minimumWidth = min(minimumWidth, width)
        }
        guard minimumWidth.isFinite, minimumWidth >= minimumSpan else { throw CalibrationError.weakGeometry }
    }

    private static func convexHull(_ points: [CalibrationPagePoint]) -> [CalibrationPagePoint] {
        let sorted = points.sorted { $0.x == $1.x ? $0.y < $1.y : $0.x < $1.x }
        guard sorted.count >= 3 else { return sorted }
        var lower: [CalibrationPagePoint] = []
        for point in sorted {
            while lower.count >= 2 && orientation(lower[lower.count - 2], lower[lower.count - 1], point) <= 0 {
                lower.removeLast()
            }
            lower.append(point)
        }
        var upper: [CalibrationPagePoint] = []
        for point in sorted.reversed() {
            while upper.count >= 2 && orientation(upper[upper.count - 2], upper[upper.count - 1], point) <= 0 {
                upper.removeLast()
            }
            upper.append(point)
        }
        lower.removeLast()
        upper.removeLast()
        return lower + upper
    }

    private static func validateIndependentPoints(_ controls: [CalibrationControlPoint]) throws {
        for left in controls.indices {
            for right in controls.index(after: left)..<controls.endIndex {
                let a = controls[left]
                let b = controls[right]
                if samePagePoint(a.page, b.page) || sameGeoPoint(a.coordinate, b.coordinate) {
                    throw CalibrationError.duplicateControlPoint
                }
            }
        }
    }

    private static func samePagePoint(_ a: CalibrationPagePoint, _ b: CalibrationPagePoint) -> Bool {
        abs(a.x - b.x) <= duplicateCoordinateEpsilon && abs(a.y - b.y) <= duplicateCoordinateEpsilon
    }

    private static func sameGeoPoint(_ a: CalibrationGeoPoint, _ b: CalibrationGeoPoint) -> Bool {
        distanceMeters(a, b) <= duplicateCoordinateEpsilon * earthRadiusMeters
    }

    private static func validateRegion(_ polygon: [CalibrationPagePoint]) throws {
        guard polygon.count >= 4, polygon.allSatisfy(isNormalized) else { throw CalibrationError.invalidRegion }
        for left in polygon.indices {
            for right in polygon.index(after: left)..<polygon.endIndex
            where samePagePoint(polygon[left], polygon[right]) {
                throw CalibrationError.invalidRegion
            }
        }

        let twiceArea = polygon.indices.reduce(0.0) { partial, index in
            let next = polygon[(index + 1) % polygon.count]
            let term = polygon[index].x * next.y - next.x * polygon[index].y
            return partial + term
        }
        guard twiceArea.isFinite, abs(twiceArea) > 64 * Double.ulpOfOne else { throw CalibrationError.invalidRegion }

        for first in polygon.indices {
            let firstNext = (first + 1) % polygon.count
            for second in polygon.indices where second > first {
                let secondNext = (second + 1) % polygon.count
                if first == second || firstNext == second || secondNext == first { continue }
                if segmentsIntersect(polygon[first], polygon[firstNext], polygon[second], polygon[secondNext]) {
                    throw CalibrationError.invalidRegion
                }
            }
        }
    }

    private static func segmentsIntersect(
        _ a: CalibrationPagePoint,
        _ b: CalibrationPagePoint,
        _ c: CalibrationPagePoint,
        _ d: CalibrationPagePoint
    ) -> Bool {
        let o1 = orientation(a, b, c)
        let o2 = orientation(a, b, d)
        let o3 = orientation(c, d, a)
        let o4 = orientation(c, d, b)
        if ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)) { return true }
        return isOnSegment(c, a, b) || isOnSegment(d, a, b) || isOnSegment(a, c, d) || isOnSegment(b, c, d)
    }

    private static func orientation(_ a: CalibrationPagePoint, _ b: CalibrationPagePoint, _ c: CalibrationPagePoint)
        -> Double
    {
        (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    }

    private static func isOnSegment(_ point: CalibrationPagePoint, _ a: CalibrationPagePoint, _ b: CalibrationPagePoint)
        -> Bool
    {
        let cross = orientation(a, b, point)
        let scale = max(abs(b.x - a.x), abs(b.y - a.y), 1)
        let epsilon = 64 * Double.ulpOfOne * scale
        return abs(cross) <= epsilon && point.x >= min(a.x, b.x) - epsilon && point.x <= max(a.x, b.x) + epsilon
            && point.y >= min(a.y, b.y) - epsilon && point.y <= max(a.y, b.y) + epsilon
    }

    private static func localOrigin(for coordinates: [CalibrationGeoPoint]) throws -> MetricPoint {
        let averageLatitude = coordinates.reduce(0.0) { $0 + $1.latitude } / Double(coordinates.count)
        let sinLongitude = coordinates.reduce(0.0) { $0 + sin($1.longitude * degreesToRadians) }
        let cosLongitude = coordinates.reduce(0.0) { $0 + cos($1.longitude * degreesToRadians) }
        let resultant = hypot(sinLongitude, cosLongitude)
        guard resultant > 64 * Double.ulpOfOne * Double(coordinates.count) else {
            throw CalibrationError.unsupportedAntimeridian
        }
        let longitude = atan2(sinLongitude, cosLongitude) * radiansToDegrees
        let cosineLatitude = cos(averageLatitude * degreesToRadians)
        guard abs(cosineLatitude) > sqrt(Double.ulpOfOne) else { throw CalibrationError.unsupportedLatitude }
        let origin = MetricPoint(x: averageLatitude, y: longitude)
        for coordinate in coordinates {
            _ = try project(coordinate, around: origin)
        }
        return origin
    }

    private static func project(_ coordinate: CalibrationGeoPoint, around origin: MetricPoint) throws -> MetricPoint {
        guard isValidCoordinate(coordinate) else { throw CalibrationError.invalidCoordinate }
        let latitudeDelta = coordinate.latitude - origin.x
        var longitudeDelta = coordinate.longitude - origin.y
        if longitudeDelta > 180 { longitudeDelta -= 360 }
        if longitudeDelta < -180 { longitudeDelta += 360 }
        let unwrappedLongitude = origin.y + longitudeDelta
        guard (-180...180).contains(unwrappedLongitude) else { throw CalibrationError.unsupportedAntimeridian }
        let cosineLatitude = cos(origin.x * degreesToRadians)
        guard abs(cosineLatitude) > sqrt(Double.ulpOfOne) else { throw CalibrationError.unsupportedLatitude }
        let east = earthRadiusMeters * cosineLatitude * longitudeDelta * degreesToRadians
        let north = earthRadiusMeters * latitudeDelta * degreesToRadians
        guard east.isFinite, north.isFinite else { throw CalibrationError.invalidCoordinate }
        return MetricPoint(x: east, y: north)
    }

    private static func maximumGroundSpan(_ coordinates: [CalibrationGeoPoint]) -> Double {
        var maximum = 0.0
        for left in coordinates.indices {
            for right in coordinates.index(after: left)..<coordinates.endIndex {
                maximum = max(maximum, distanceMeters(coordinates[left], coordinates[right]))
            }
        }
        return maximum
    }

    private static func distanceMeters(_ a: CalibrationGeoPoint, _ b: CalibrationGeoPoint) -> Double {
        let latitude1 = a.latitude * degreesToRadians
        let latitude2 = b.latitude * degreesToRadians
        let deltaLatitude = (b.latitude - a.latitude) * degreesToRadians
        var deltaLongitude = (b.longitude - a.longitude) * degreesToRadians
        if deltaLongitude > Double.pi { deltaLongitude -= 2 * Double.pi }
        if deltaLongitude < -Double.pi { deltaLongitude += 2 * Double.pi }
        let latitudeTerm = sin(deltaLatitude / 2)
        let longitudeTerm = sin(deltaLongitude / 2)
        let haversine = latitudeTerm * latitudeTerm + cos(latitude1) * cos(latitude2) * longitudeTerm * longitudeTerm
        return 2 * earthRadiusMeters * asin(sqrt(min(1, max(0, haversine))))
    }

    private static func normalization(for points: [MetricPoint]) throws -> Normalization {
        guard !points.isEmpty else { throw CalibrationError.weakGeometry }
        let meanX = points.reduce(0.0) { $0 + $1.x } / Double(points.count)
        let meanY = points.reduce(0.0) { $0 + $1.y } / Double(points.count)
        let meanDistance = points.reduce(0.0) { $0 + hypot($1.x - meanX, $1.y - meanY) } / Double(points.count)
        guard meanDistance.isFinite, meanDistance > Double.leastNormalMagnitude else {
            throw CalibrationError.weakGeometry
        }
        let scale = sqrt(2) / meanDistance
        guard scale.isFinite else { throw CalibrationError.weakGeometry }
        return Normalization(
            forward: [scale, 0, -scale * meanX, 0, scale, -scale * meanY, 0, 0, 1],
            inverse: [1 / scale, 0, meanX, 0, 1 / scale, meanY, 0, 0, 1]
        )
    }

    private static func applying(_ matrix: [Double], to point: MetricPoint) -> MetricPoint {
        MetricPoint(
            x: matrix[0] * point.x + matrix[1] * point.y + matrix[2],
            y: matrix[3] * point.x + matrix[4] * point.y + matrix[5]
        )
    }

    private static func fitAffine(page: [MetricPoint], ground: [MetricPoint]) throws -> [Double] {
        let design = page.map { [$0.x, $0.y, 1] }
        let east = try solveLeastSquares(design, rightHandSide: ground.map(\.x), columnCount: 3)
        let north = try solveLeastSquares(design, rightHandSide: ground.map(\.y), columnCount: 3)
        return [east[0], east[1], east[2], north[0], north[1], north[2], 0, 0, 1]
    }

    private static func fitProjective(page: [MetricPoint], ground: [MetricPoint]) throws -> [Double] {
        var design: [[Double]] = []
        var rightHandSide: [Double] = []
        for index in page.indices {
            let source = page[index]
            let target = ground[index]
            design.append([source.x, source.y, 1, 0, 0, 0, -target.x * source.x, -target.x * source.y])
            rightHandSide.append(target.x)
            design.append([0, 0, 0, source.x, source.y, 1, -target.y * source.x, -target.y * source.y])
            rightHandSide.append(target.y)
        }
        let h = try solveLeastSquares(design, rightHandSide: rightHandSide, columnCount: 8)
        return h + [1]
    }

    private static func solveLeastSquares(_ matrix: [[Double]], rightHandSide: [Double], columnCount: Int) throws
        -> [Double]
    {
        guard matrix.count == rightHandSide.count,
            matrix.count >= columnCount,
            matrix.allSatisfy({ $0.count == columnCount && $0.allSatisfy(\.isFinite) }),
            rightHandSide.allSatisfy(\.isFinite)
        else { throw CalibrationError.weakGeometry }

        var a = matrix
        var b = rightHandSide
        var diagonal: [Double] = []
        for column in 0..<columnCount {
            let norm = sqrt((column..<a.count).reduce(0.0) { $0 + a[$1][column] * a[$1][column] })
            guard norm.isFinite, norm > Double.leastNormalMagnitude else { throw CalibrationError.weakGeometry }
            let alpha = a[column][column] >= 0 ? -norm : norm
            var reflector = Array(repeating: 0.0, count: a.count - column)
            reflector[0] = a[column][column] - alpha
            if reflector.count > 1 {
                for row in (column + 1)..<a.count { reflector[row - column] = a[row][column] }
            }
            let reflectorNorm = reflector.reduce(0.0) { $0 + $1 * $1 }
            guard reflectorNorm.isFinite, reflectorNorm > Double.leastNormalMagnitude else {
                throw CalibrationError.weakGeometry
            }
            let beta = 2 / reflectorNorm

            for targetColumn in column..<columnCount {
                let projection =
                    beta * (column..<a.count).reduce(0.0) { $0 + reflector[$1 - column] * a[$1][targetColumn] }
                for row in column..<a.count { a[row][targetColumn] -= projection * reflector[row - column] }
            }
            let rightProjection = beta * (column..<b.count).reduce(0.0) { $0 + reflector[$1 - column] * b[$1] }
            for row in column..<b.count { b[row] -= rightProjection * reflector[row - column] }
            a[column][column] = alpha
            if column + 1 < a.count {
                for row in (column + 1)..<a.count { a[row][column] = 0 }
            }
            diagonal.append(abs(alpha))
        }

        let minimumDiagonal = diagonal.min() ?? 0
        let maximumDiagonal = diagonal.max() ?? 0
        guard minimumDiagonal > 0,
            maximumDiagonal / minimumDiagonal <= maximumConditionNumber
        else { throw CalibrationError.weakGeometry }

        var solution = Array(repeating: 0.0, count: columnCount)
        for row in (0..<columnCount).reversed() {
            let remainder = ((row + 1)..<columnCount).reduce(0.0) { $0 + a[row][$1] * solution[$1] }
            let pivot = a[row][row]
            guard pivot.isFinite, abs(pivot) > Double.leastNormalMagnitude else { throw CalibrationError.weakGeometry }
            solution[row] = (b[row] - remainder) / pivot
        }
        guard solution.allSatisfy(\.isFinite) else { throw CalibrationError.weakGeometry }
        return solution
    }

    private static func makeGeodeticMatrix(from metric: [Double], kind: CalibrationTransformKind, origin: MetricPoint)
        throws -> [Double]
    {
        guard metric.count == 9 else { throw CalibrationError.transformInvalid }
        let cosineLatitude = cos(origin.x * degreesToRadians)
        guard abs(cosineLatitude) > sqrt(Double.ulpOfOne) else { throw CalibrationError.unsupportedLatitude }
        let latitudePerMeter = radiansToDegrees / earthRadiusMeters
        let longitudePerMeter = radiansToDegrees / (earthRadiusMeters * cosineLatitude)
        var geodetic = [Double](repeating: 0, count: 9)
        for column in 0..<3 {
            geodetic[column] = origin.x * metric[6 + column] + latitudePerMeter * metric[3 + column]
            geodetic[3 + column] = origin.y * metric[6 + column] + longitudePerMeter * metric[column]
            geodetic[6 + column] = metric[6 + column]
        }
        guard geodetic.allSatisfy(\.isFinite) else { throw CalibrationError.transformInvalid }
        if kind == .affine {
            return [geodetic[0], geodetic[1], geodetic[2], geodetic[3], geodetic[4], geodetic[5]]
        }
        return try canonicalHomography(geodetic)
    }

    private static func makeTransform(
        kind: CalibrationTransformKind,
        matrix: [Double],
        inverseMatrix: [Double]
    ) throws -> CalibrationTransform {
        let expectedCount = kind == .affine ? 6 : 9
        guard matrix.count == expectedCount,
            matrix.allSatisfy(\.isFinite),
            inverseMatrix.count == 9,
            inverseMatrix.allSatisfy(\.isFinite)
        else { throw CalibrationError.transformInvalid }
        return CalibrationTransform(kind: kind, matrix: matrix, inverseMatrix: inverseMatrix)
    }

    private static func inverseHomography(_ matrix: [Double]) throws -> [Double] {
        guard let inverse = CalibrationTransform.inverse(matrix) else { throw CalibrationError.weakGeometry }
        return inverse
    }

    private static func canonicalHomography(_ matrix: [Double]) throws -> [Double] {
        guard matrix.count == 9, matrix.allSatisfy(\.isFinite),
            let largestIndex = matrix.indices.max(by: { abs(matrix[$0]) < abs(matrix[$1]) })
        else {
            throw CalibrationError.transformInvalid
        }
        let maximum = abs(matrix[largestIndex])
        guard maximum.isFinite, maximum > 0 else { throw CalibrationError.transformInvalid }
        let divisor = abs(matrix[8]) > 64 * Double.ulpOfOne * maximum ? matrix[8] : matrix[largestIndex]
        let canonical = matrix.map { $0 / divisor }
        guard canonical.allSatisfy(\.isFinite) else { throw CalibrationError.transformInvalid }
        return canonical
    }

    private static func validateProjectiveDenominator(
        transform: CalibrationTransform,
        region: [CalibrationPagePoint],
        controls: [CalibrationPagePoint]
    ) throws {
        let h = transform.homogeneousMatrix
        let points = region + controls
        let denominators = points.map { h[6] * $0.x + h[7] * $0.y + h[8] }
        guard denominators.allSatisfy(\.isFinite),
            zip(denominators, points).allSatisfy({
                abs($0.0) > CalibrationTransform.denominatorMargin(h, x: $0.1.x, y: $0.1.y)
            }),
            let firstSign = denominators.first.map({ $0.sign }),
            denominators.allSatisfy({ $0.sign == firstSign })
        else {
            throw CalibrationError.transformInvalid
        }

        guard region.allSatisfy({ transform.coordinate(for: $0) != nil }) else {
            throw CalibrationError.transformInvalid
        }
    }

    private static func multiply3x3(_ a: [Double], _ b: [Double]) -> [Double] {
        var result = [Double](repeating: 0, count: 9)
        for row in 0..<3 {
            for column in 0..<3 {
                result[row * 3 + column] = (0..<3).reduce(0.0) { partial, index in
                    partial + a[row * 3 + index] * b[index * 3 + column]
                }
            }
        }
        return result
    }
}

extension ValidatedChartCalibration {
    /// The direction a true bearing points on the upright page surface, as a clockwise angle in radians from straight up.
    /// It follows the calibration, so a chart whose north is not up gives the angle on the page and not the bearing.
    /// `nil` when the calibration is for another document, the bearing is not finite, or the page cannot be mapped at
    /// `coordinate` or half a kilometre ahead of it.
    public func surfaceAngle(
        forTrueBearing bearing: Double, at coordinate: CalibrationGeoPoint,
        matching document: CalibrationDocumentBinding,
        geometry: CalibrationPageGeometry
    ) -> Double? {
        guard document == binding, bearing.isFinite else { return nil }
        let metres = 500.0
        let metresPerDegree = 111_320.0
        let theta = bearing * .pi / 180
        let cosLatitude = max(cos(coordinate.latitude * .pi / 180), 1e-6)
        let ahead = CalibrationGeoPoint(
            latitude: coordinate.latitude + metres * cos(theta) / metresPerDegree,
            longitude: coordinate.longitude + metres * sin(theta) / (metresPerDegree * cosLatitude))
        guard let from = transform.pagePoint(for: coordinate), let to = transform.pagePoint(for: ahead) else {
            return nil
        }
        let start = geometry.surfacePoint(for: from)
        let end = geometry.surfacePoint(for: to)
        let dx = end.x - start.x
        let dy = end.y - start.y
        guard dx.isFinite, dy.isFinite, hypot(dx, dy) > 1e-9 else { return nil }
        return atan2(dx, -dy)
    }
}
