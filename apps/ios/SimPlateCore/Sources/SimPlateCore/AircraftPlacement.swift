import Foundation

/// Where the aircraft is on one page of a calibrated plate.
public struct AircraftPlacement: Equatable, Sendable {
    /// Normalized point on the upright page surface.
    public let point: CalibrationPagePoint
    /// The calibration that covers the position (`CoordinatePreviewCandidate.id`).
    public let calibrationID: String
    /// Clockwise angle in radians from straight up on the page surface for the heading, or the track when there is no
    /// heading. `nil` when neither is known or the page cannot show a direction there.
    public let angleRadians: Double?
}

public enum AircraftPlacementOutcome: Equatable, Sendable {
    case plotted(AircraftPlacement)
    /// The page has a calibration and the position is outside the approved plan-view outline, or off the page.
    case outsideCalibratedArea
    /// No saved calibration applies to this page of this file.
    case notCalibrated
}

/// Places the aircraft on a plate. It only maps a position through a calibration that was fitted again against the
/// verified file bytes, and only inside that calibration's approved outline. It does not judge whether the position is
/// current: the caller plots only a position that `BridgeTelemetryView.canPlotPosition` allows.
public enum AircraftPlacer {
    public static func place(
        _ position: BridgeTelemetrySnapshot.Position,
        candidates: [CoordinatePreviewCandidate],
        verifiedSHA256: String,
        pageNumber: Int,
        geometry: CalibrationPageGeometry
    ) -> AircraftPlacementOutcome {
        let forPage = candidates.filter { $0.page == pageNumber }
        guard !forPage.isEmpty else { return .notCalibrated }
        let coordinate = CalibrationGeoPoint(latitude: position.lat, longitude: position.lon)
        for candidate in forPage {
            let document = CalibrationDocumentBinding(
                assetSHA256: verifiedSHA256, edition: candidate.edition, page: pageNumber, frame: candidate.frame)
            guard document == candidate.calibration.binding,
                let point = candidate.calibration.pagePoint(for: coordinate, matching: document)
            else { continue }
            let surface = geometry.surfacePoint(for: point)
            guard geometry.normalizedPoint(surfaceX: surface.x, surfaceY: surface.y) != nil else { continue }
            let bearing = position.headingDegTrue ?? position.trackDegTrue
            let angle = bearing.flatMap {
                candidate.calibration.surfaceAngle(
                    forTrueBearing: $0, at: coordinate, matching: document, geometry: geometry)
            }
            return .plotted(AircraftPlacement(point: point, calibrationID: candidate.id, angleRadians: angle))
        }
        return .outsideCalibratedArea
    }
}
