import Foundation

public enum CalibrationPageGeometryError: Error, Equatable, Sendable {
    case invalidCropRect
    /// The reader draws pages without applying `/Rotate`, so normalized points on a rotated page
    /// could not be tied to the geometry that existing annotations use.
    case intrinsicRotationUnsupported
}

/// Maps points between the reader's unrotated page surface and normalized calibration coordinates.
///
/// The surface is the page crop rect in PDF points with its origin at the top left and y pointing down.
/// Reader zoom and view rotation are transforms above this surface, so callers must convert touches
/// into surface coordinates (for example `UIGestureRecognizer.location(in:)` on the page surface)
/// before calling `normalizedPoint`.
public struct CalibrationPageGeometry: Equatable, Sendable {
    public let cropWidth: Double
    public let cropHeight: Double

    /// Throws for an unusable crop rect or any intrinsic page rotation other than 0.
    public init(cropWidth: Double, cropHeight: Double, intrinsicRotationDegrees: Int) throws {
        guard cropWidth.isFinite, cropHeight.isFinite, cropWidth > 0, cropHeight > 0 else {
            throw CalibrationPageGeometryError.invalidCropRect
        }
        guard ((intrinsicRotationDegrees % 360) + 360) % 360 == 0 else {
            throw CalibrationPageGeometryError.intrinsicRotationUnsupported
        }
        self.cropWidth = cropWidth
        self.cropHeight = cropHeight
    }

    /// Returns nil when the surface point is outside the crop rect or not finite.
    public func normalizedPoint(surfaceX x: Double, surfaceY y: Double) -> CalibrationPagePoint? {
        guard x.isFinite, y.isFinite, x >= 0, y >= 0, x <= cropWidth, y <= cropHeight else { return nil }
        return CalibrationPagePoint(x: x / cropWidth, y: y / cropHeight)
    }

    public func surfacePoint(for point: CalibrationPagePoint) -> (x: Double, y: Double) {
        (point.x * cropWidth, point.y * cropHeight)
    }
}
