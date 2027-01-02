#if canImport(CoreGraphics)
    import CoreGraphics
    import Foundation
    import Testing

    @testable import SimPlateCore

    /// A one-page PDF with a red and a green square and a chosen `/Rotate`, written as text so no PDF
    /// library can change the rotation. The media box is 200 x 100 points. The squares are 20 points wide
    /// with their centers at (30, 30) and (170, 30) from the media box's lower-left corner.
    private enum RotatedPDF {
        static func make(rotate: Int, cropBox: [Int]? = nil) -> Data {
            let crop = cropBox.map { "/CropBox [\($0.map(String.init).joined(separator: " "))]" } ?? ""
            let content = "1 0 0 rg 20 20 20 20 re f 0 0.7 0 rg 160 20 20 20 re f"
            let objects = [
                "<< /Type /Catalog /Pages 2 0 R >>",
                "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] \(crop) /Rotate \(rotate) "
                    + "/Contents 4 0 R /Resources << >> >>",
                "<< /Length \(content.utf8.count) >>\nstream\n\(content)\nendstream",
            ]
            var text = "%PDF-1.4\n"
            var offsets: [Int] = []
            for (index, object) in objects.enumerated() {
                offsets.append(text.utf8.count)
                text += "\(index + 1) 0 obj\n\(object)\nendobj\n"
            }
            let xref = text.utf8.count
            text += "xref\n0 \(objects.count + 1)\n0000000000 65535 f \n"
            for offset in offsets { text += String(format: "%010d 00000 n \n", offset) }
            text += "trailer\n<< /Size \(objects.count + 1) /Root 1 0 R >>\nstartxref\n\(xref)\n%%EOF\n"
            return Data(text.utf8)
        }

        static func page(rotate: Int, cropBox: [Int]? = nil) throws -> CGPDFPage {
            let data = make(rotate: rotate, cropBox: cropBox)
            let provider = try #require(CGDataProvider(data: data as CFData))
            let document = try #require(CGPDFDocument(provider))
            return try #require(document.page(at: 1))
        }
    }

    /// Where a colored square's center lands on the rendered surface, in points from the top left.
    private struct Centers {
        var red: CGPoint
        var green: CGPoint
        var size: CGSize
    }

    private enum Render {
        static let scale = 4

        /// Renders through `PDFPageSurface.draw` into a top-left-origin context, as the reader's view does.
        static func centers(of page: CGPDFPage) throws -> Centers {
            let surface = PDFPageSurface.size(for: page)
            let width = Int(surface.width) * scale
            let height = Int(surface.height) * scale
            let space = CGColorSpaceCreateDeviceRGB()
            let context = try #require(
                CGContext(
                    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                    space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.setFillColor(gray: 1, alpha: 1)
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            // UIKit contexts put the origin at the top left with y down. Row 0 of the bitmap is the top.
            context.translateBy(x: 0, y: CGFloat(height))
            context.scaleBy(x: 1, y: -1)
            context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            PDFPageSurface.draw(page, in: context, surface: CGRect(origin: .zero, size: surface))

            let bytes = try #require(context.data).assumingMemoryBound(to: UInt8.self)
            var red = (x: 0.0, y: 0.0, count: 0.0)
            var green = (x: 0.0, y: 0.0, count: 0.0)
            for row in 0..<height {
                for column in 0..<width {
                    let base = row * width * 4 + column * 4
                    let r = Int(bytes[base])
                    let g = Int(bytes[base + 1])
                    let b = Int(bytes[base + 2])
                    if r > 200 && g < 60 && b < 60 {
                        red = (red.x + Double(column) + 0.5, red.y + Double(row) + 0.5, red.count + 1)
                    } else if g > 120 && r < 60 && b < 60 {
                        green = (green.x + Double(column) + 0.5, green.y + Double(row) + 0.5, green.count + 1)
                    }
                }
            }
            try #require(red.count > 0 && green.count > 0, "both squares must be visible")
            let unit = Double(scale)
            return Centers(
                red: CGPoint(x: red.x / red.count / unit, y: red.y / red.count / unit),
                green: CGPoint(x: green.x / green.count / unit, y: green.y / green.count / unit),
                size: surface
            )
        }
    }

    @Suite("PDF page surface with intrinsic rotation")
    struct PDFPageSurfaceTests {
        /// Hand-derived positions for the 200 x 100 media box: the page turns clockwise by `/Rotate`.
        /// Red starts lower left and green starts lower right, each 30 points up from the bottom edge.
        private static let expected: [(rotate: Int, size: CGSize, red: CGPoint, green: CGPoint)] = [
            (0, CGSize(width: 200, height: 100), CGPoint(x: 30, y: 70), CGPoint(x: 170, y: 70)),
            (90, CGSize(width: 100, height: 200), CGPoint(x: 30, y: 30), CGPoint(x: 30, y: 170)),
            (180, CGSize(width: 200, height: 100), CGPoint(x: 170, y: 30), CGPoint(x: 30, y: 30)),
            (270, CGSize(width: 100, height: 200), CGPoint(x: 70, y: 170), CGPoint(x: 70, y: 30)),
        ]

        @Test("draws the page upright for 0, 90, 180 and 270 degrees", arguments: expected)
        func drawsUpright(row: (rotate: Int, size: CGSize, red: CGPoint, green: CGPoint)) throws {
            let page = try RotatedPDF.page(rotate: row.rotate)
            let geometry = try PDFPageSurface.geometry(for: page)
            #expect(geometry.intrinsicRotationDegrees == row.rotate)
            #expect(geometry.cropWidth == 200 && geometry.cropHeight == 100)
            #expect(CGSize(width: geometry.surfaceWidth, height: geometry.surfaceHeight) == row.size)

            let centers = try Render.centers(of: page)
            #expect(centers.size == row.size)
            #expect(abs(centers.red.x - row.red.x) < 0.5 && abs(centers.red.y - row.red.y) < 0.5, "red \(centers.red)")
            #expect(
                abs(centers.green.x - row.green.x) < 0.5 && abs(centers.green.y - row.green.y) < 0.5,
                "green \(centers.green)")
        }

        @Test("honors a crop box that doesn't start at the origin", arguments: [0, 90, 180, 270])
        func cropBoxOffset(rotate: Int) throws {
            // Crop box 180 x 80 starting at (10, 10). Red's center is 20 right of and 20 above the crop corner.
            let page = try RotatedPDF.page(rotate: rotate, cropBox: [10, 10, 190, 90])
            let geometry = try PDFPageSurface.geometry(for: page)
            #expect(geometry.cropWidth == 180 && geometry.cropHeight == 80)
            let centers = try Render.centers(of: page)
            #expect(centers.size == CGSize(width: geometry.surfaceWidth, height: geometry.surfaceHeight))

            // Unrotated, y down, in crop-box points: red (20, 60), green (160, 60).
            let w = 180.0
            let h = 80.0
            func turn(_ u: Double, _ v: Double) -> CGPoint {
                switch rotate {
                case 90: CGPoint(x: h - v, y: u)
                case 180: CGPoint(x: w - u, y: h - v)
                case 270: CGPoint(x: v, y: w - u)
                default: CGPoint(x: u, y: v)
                }
            }
            let red = turn(20, 60)
            let green = turn(160, 60)
            #expect(abs(centers.red.x - red.x) < 0.5 && abs(centers.red.y - red.y) < 0.5, "red \(centers.red)")
            #expect(
                abs(centers.green.x - green.x) < 0.5 && abs(centers.green.y - green.y) < 0.5, "green \(centers.green)")
        }

        @Test(
            "reads unnormalized /Rotate values the way they display",
            arguments: [(-90, 270), (450, 90), (360, 0), (-180, 180)])
        func unnormalizedRotate(row: (raw: Int, reduced: Int)) throws {
            let page = try RotatedPDF.page(rotate: row.raw)
            let geometry = try PDFPageSurface.geometry(for: page)
            #expect(geometry.intrinsicRotationDegrees == row.reduced)
            let reference = try Render.centers(of: RotatedPDF.page(rotate: row.reduced))
            let centers = try Render.centers(of: page)
            #expect(centers.size == reference.size)
            #expect(abs(centers.red.x - reference.red.x) < 0.5 && abs(centers.red.y - reference.red.y) < 0.5)
            #expect(abs(centers.green.x - reference.green.x) < 0.5 && abs(centers.green.y - reference.green.y) < 0.5)
        }

        /// A calibration saved against the upright surface, then a typed coordinate: the located point must
        /// land on the square that was drawn there, whatever the page's own rotation.
        @Test("places a coordinate on the rendered feature for every rotation", arguments: [0, 90, 180, 270])
        func previewLandsOnFeature(rotate: Int) throws {
            let page = try RotatedPDF.page(rotate: rotate)
            let geometry = try PDFPageSurface.geometry(for: page)
            let centers = try Render.centers(of: page)
            let sha = String(repeating: "ab", count: 32)

            func geo(_ x: Double, _ y: Double) -> CalibrationGeoPoint {
                CalibrationGeoPoint(latitude: -33.70 - 0.10 * y, longitude: 151.00 + 0.12 * x)
            }
            func control(_ x: Double, _ y: Double) -> CalibrationControlPoint {
                CalibrationControlPoint(page: CalibrationPagePoint(x: x, y: y), coordinate: geo(x, y))
            }
            let inputs = ChartCalibrationInputs(
                binding: CalibrationDocumentBinding(assetSHA256: sha, edition: "synthetic-A", page: 1),
                kind: .affine,
                chartClass: "synthetic class",
                policy: CalibrationAcceptancePolicy(maximumResidualMeters: 50, minimumReferencePageSpan: 0.3),
                referencePoints: [control(0.1, 0.1), control(0.9, 0.12), control(0.88, 0.9), control(0.12, 0.85)],
                checkPoints: [control(0.5, 0.55)],
                validRegion: [
                    CalibrationPagePoint(x: 0.02, y: 0.02), CalibrationPagePoint(x: 0.98, y: 0.02),
                    CalibrationPagePoint(x: 0.98, y: 0.98), CalibrationPagePoint(x: 0.02, y: 0.98),
                ],
                regionApprovedAt: Date(timeIntervalSince1970: 1_000),
                savedAt: Date(timeIntervalSince1970: 2_000)
            )
            let calibration = try inputs.validated()

            for target in [centers.red, centers.green] {
                // The pilot taps the square on the upright surface. The tap becomes a normalized point.
                let tapped = try #require(geometry.normalizedPoint(surfaceX: target.x, surfaceY: target.y))
                let coordinate = geo(tapped.x, tapped.y)
                let outcome = CoordinatePreview.locate(
                    latitudeText: "\(coordinate.latitude)",
                    longitudeText: "\(coordinate.longitude)",
                    calibration: calibration,
                    document: inputs.binding,
                    geometry: geometry
                )
                guard case .located(let point, _) = outcome else {
                    Issue.record("expected a located point, got \(outcome)")
                    continue
                }
                let drawn = geometry.surfacePoint(for: point)
                #expect(abs(drawn.x - target.x) < 0.5 && abs(drawn.y - target.y) < 0.5, "\(drawn) vs \(target)")
            }
        }
    }
#endif
