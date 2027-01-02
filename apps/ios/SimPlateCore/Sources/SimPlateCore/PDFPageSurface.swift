#if canImport(CoreGraphics)
    import CoreGraphics

    /// The one place that decides how a PDF page is laid out on the reader's page surface. The reader, the
    /// calibration picker and the tests all go through it, so a point a pilot taps and a point drawn for a
    /// preview refer to the same upright page.
    public enum PDFPageSurface {
        /// Used when a page reports no usable size. Calibration refuses such a page.
        public static let fallbackSize = CGSize(width: 612, height: 792)

        /// The upright surface for a page. Throws for an unusable crop rect or a rotation that isn't a multiple of 90.
        public static func geometry(for page: CGPDFPage) throws -> CalibrationPageGeometry {
            let crop = page.getBoxRect(.cropBox)
            return try CalibrationPageGeometry(
                cropWidth: Double(crop.width),
                cropHeight: Double(crop.height),
                intrinsicRotationDegrees: Int(page.rotationAngle)
            )
        }

        /// The surface size in points. Falls back to `fallbackSize` for a page that has no usable geometry.
        public static func size(for page: CGPDFPage) -> CGSize {
            guard let geometry = try? geometry(for: page) else { return fallbackSize }
            return CGSize(width: geometry.surfaceWidth, height: geometry.surfaceHeight)
        }

        /// Draws the page upright into `surface`. The context must use a top-left origin with y pointing
        /// down, as UIKit contexts do, and `surface` must be the rect returned by `size(for:)`. Core Graphics
        /// applies the page's own `/Rotate` when it maps the crop box to `surface`, so the caller passes no
        /// extra rotation.
        public static func draw(_ page: CGPDFPage, in context: CGContext, surface: CGRect) {
            context.saveGState()
            context.clip(to: surface)
            context.translateBy(x: 0, y: surface.height)
            context.scaleBy(x: 1, y: -1)
            context.concatenate(page.getDrawingTransform(.cropBox, rect: surface, rotate: 0, preserveAspectRatio: true))
            context.drawPDFPage(page)
            context.restoreGState()
        }
    }
#endif
