import Foundation

/// A saved calibration that fits again against the verified PDF bytes. Only validated inputs are
/// candidates, so an unapproved outline, a failed fit or a replaced revision never appears.
public struct CoordinatePreviewCandidate: Identifiable, Equatable, Sendable {
    public let id: String
    public let inputs: ChartCalibrationInputs
    public let calibration: ValidatedChartCalibration

    public var page: Int { inputs.binding.page }
    public var edition: String { inputs.binding.edition }
    public var frame: String? { inputs.binding.frame }
}

public enum CoordinatePreviewEntryIssue: Equatable, Sendable {
    case latitude
    case longitude
}

public enum CoordinatePreviewOutcome: Equatable, Sendable {
    /// The page point lies inside the approved outline and inside the crop rect.
    case located(CalibrationPagePoint, CalibrationGeoPoint)
    case invalidEntry(CoordinatePreviewEntryIssue)
    /// The typed position falls outside the approved plan-view outline or the page.
    case outsideCalibratedArea
    /// The calibration was saved for a different revision or page than the one being shown.
    case documentMismatch
}

/// Turns a typed latitude and longitude into a page point for a preview marker. The preview has no
/// aircraft feed and applies no release tolerance: a point is either inside the validated outline or it
/// is not shown.
public enum CoordinatePreview {
    /// Validated calibrations saved for exactly the verified revision, optionally for one page.
    /// When a page has several, the caller must ask the pilot to choose.
    public static func candidates(
        from records: [ChartCalibrationInputs],
        verifiedSHA256: String,
        page: Int? = nil
    ) -> [CoordinatePreviewCandidate] {
        let sha = verifiedSHA256.lowercased()
        var latest: [String: ChartCalibrationInputs] = [:]
        for inputs in records where inputs.binding.assetSHA256 == sha && (page == nil || inputs.binding.page == page) {
            if let existing = latest[inputs.scopeKey], existing.savedAt >= inputs.savedAt { continue }
            latest[inputs.scopeKey] = inputs
        }
        return latest.values
            .compactMap { inputs -> CoordinatePreviewCandidate? in
                guard let calibration = try? inputs.validated() else { return nil }
                return CoordinatePreviewCandidate(id: inputs.scopeKey, inputs: inputs, calibration: calibration)
            }
            .sorted { ($0.page, $0.edition, $0.frame ?? "") < ($1.page, $1.edition, $1.frame ?? "") }
    }

    /// `document` is the revision and page the reader is showing now. The stored edition and frame come
    /// from the selected calibration because the reader cannot read them from the PDF.
    public static func locate(
        latitudeText: String,
        longitudeText: String,
        calibration: ValidatedChartCalibration,
        document: CalibrationDocumentBinding,
        geometry: CalibrationPageGeometry
    ) -> CoordinatePreviewOutcome {
        guard let latitude = CalibrationNumberParser.latitude(latitudeText) else { return .invalidEntry(.latitude) }
        guard let longitude = CalibrationNumberParser.longitude(longitudeText) else { return .invalidEntry(.longitude) }
        guard document == calibration.binding else { return .documentMismatch }
        let coordinate = CalibrationGeoPoint(latitude: latitude, longitude: longitude)
        guard let point = calibration.pagePoint(for: coordinate, matching: document) else {
            return .outsideCalibratedArea
        }
        let surface = geometry.surfacePoint(for: point)
        guard geometry.normalizedPoint(surfaceX: surface.x, surfaceY: surface.y) != nil else {
            return .outsideCalibratedArea
        }
        return .located(point, coordinate)
    }
}
