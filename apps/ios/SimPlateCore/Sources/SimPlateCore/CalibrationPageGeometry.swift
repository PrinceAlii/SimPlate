import Foundation

public enum CalibrationPageGeometryError: Error, Equatable, Sendable {
    case invalidCropRect
    /// A PDF page rotation is a multiple of 90 degrees. Anything else can't be shown upright.
    case invalidRotation
}

/// Maps points between the reader's page surface and normalized calibration coordinates.
///
/// The surface is the page as a pilot sees it: the crop rect with the page's own `/Rotate` applied, its
/// origin at the top left and y pointing down. A page rotated by 90 or 270 degrees therefore has a surface
/// as wide as the crop rect is tall. Normalized coordinates run 0 to 1 across that surface, so a saved
/// calibration and a saved drawing describe the same upright page whatever its `/Rotate` value. The
/// rotation is part of the PDF bytes, so it cannot change for a calibration bound to a SHA-256.
///
/// Reader zoom and the pilot's view rotation are transforms above this surface, so callers must convert
/// touches into surface coordinates (for example `UIGestureRecognizer.location(in:)` on the page surface)
/// before calling `normalizedPoint`.
public struct CalibrationPageGeometry: Equatable, Sendable {
    /// The crop rect size in PDF points, before the page's own rotation.
    public let cropWidth: Double
    public let cropHeight: Double
    /// The page's own rotation, one of 0, 90, 180 or 270 degrees clockwise.
    public let intrinsicRotationDegrees: Int

    /// Throws for an unusable crop rect or a rotation that is not a multiple of 90 degrees. Negative and
    /// larger values are reduced to 0, 90, 180 or 270.
    public init(cropWidth: Double, cropHeight: Double, intrinsicRotationDegrees: Int) throws {
        guard cropWidth.isFinite, cropHeight.isFinite, cropWidth > 0, cropHeight > 0 else {
            throw CalibrationPageGeometryError.invalidCropRect
        }
        let rotation = ((intrinsicRotationDegrees % 360) + 360) % 360
        guard rotation % 90 == 0 else {
            throw CalibrationPageGeometryError.invalidRotation
        }
        self.cropWidth = cropWidth
        self.cropHeight = cropHeight
        self.intrinsicRotationDegrees = rotation
    }

    private var isQuarterTurn: Bool { intrinsicRotationDegrees == 90 || intrinsicRotationDegrees == 270 }

    /// Width of the upright page surface in PDF points.
    public var surfaceWidth: Double { isQuarterTurn ? cropHeight : cropWidth }

    /// Height of the upright page surface in PDF points.
    public var surfaceHeight: Double { isQuarterTurn ? cropWidth : cropHeight }

    /// Returns nil when the surface point is outside the page or not finite.
    public func normalizedPoint(surfaceX x: Double, surfaceY y: Double) -> CalibrationPagePoint? {
        guard x.isFinite, y.isFinite, x >= 0, y >= 0, x <= surfaceWidth, y <= surfaceHeight else { return nil }
        return CalibrationPagePoint(x: x / surfaceWidth, y: y / surfaceHeight)
    }

    public func surfacePoint(for point: CalibrationPagePoint) -> (x: Double, y: Double) {
        (point.x * surfaceWidth, point.y * surfaceHeight)
    }
}
