import PDFKit
import SimPlateCore
import Testing
import UIKit

@testable import SimPlate

/// Intrinsic page rotation (`/Rotate` of 0, 90, 180 and 270) through the reader's own view, the page gate,
/// the calibration editor model and the coordinate preview model.
@Suite("Intrinsic page rotation")
@MainActor
struct PageRotationTests {
    static let rotations = [0, 90, 180, 270]

    /// Centers of the red and green squares on a 200 x 100 marker page, by `/Rotate`. Hand-derived.
    static let expected: [Int: (size: CGSize, red: CGPoint, green: CGPoint)] = [
        0: (CGSize(width: 200, height: 100), CGPoint(x: 30, y: 70), CGPoint(x: 170, y: 70)),
        90: (CGSize(width: 100, height: 200), CGPoint(x: 30, y: 30), CGPoint(x: 30, y: 170)),
        180: (CGSize(width: 200, height: 100), CGPoint(x: 170, y: 30), CGPoint(x: 30, y: 30)),
        270: (CGSize(width: 100, height: 200), CGPoint(x: 70, y: 170), CGPoint(x: 70, y: 30)),
    ]

    @Test("the page gate accepts every rotation and reports the upright surface", arguments: rotations)
    func gateAcceptsRotation(rotate: Int) throws {
        let document = try #require(PDFDocument(data: SyntheticPDF.markerPage(rotate: rotate)))
        let geometry = try ChartCalibrationPageGate.geometry(for: document, pageNumber: 1)
        let row = try #require(Self.expected[rotate])
        #expect(geometry.intrinsicRotationDegrees == rotate)
        #expect(CGSize(width: geometry.surfaceWidth, height: geometry.surfaceHeight) == row.size)
        #expect(geometry.cropWidth == 200 && geometry.cropHeight == 100)
    }

    @Test("the reader's page view draws the page upright", arguments: rotations)
    func readerViewDrawsUpright(rotate: Int) throws {
        let document = try #require(PDFDocument(data: SyntheticPDF.markerPage(rotate: rotate)))
        let page = try #require(document.page(at: 0))
        let pageRef = try #require(page.pageRef)
        let size = PDFPageSurface.size(for: pageRef)
        let row = try #require(Self.expected[rotate])
        #expect(size == row.size)

        // The view is sized like the reader sizes it. UIKit draws with the origin at the top left.
        let view = ChartPDFPageView(frame: CGRect(origin: .zero, size: size))
        view.page = page
        let scale: CGFloat = 4
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            view.draw(view.bounds)
        }

        let centers = try squareCenters(in: image, scale: scale)
        #expect(abs(centers.red.x - row.red.x) < 0.5 && abs(centers.red.y - row.red.y) < 0.5, "red \(centers.red)")
        #expect(
            abs(centers.green.x - row.green.x) < 0.5 && abs(centers.green.y - row.green.y) < 0.5,
            "green \(centers.green)")
    }

    @Test("a rotated page can be calibrated and saved in the editor model", arguments: rotations)
    func editorCalibratesRotatedPage(rotate: Int) async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let store = sandbox.makeStore()
        let workspace = WorkspaceModel(store: store)
        let chart = try await store.importPDF(
            from: try sandbox.file(named: "plate.pdf", ReviewPlate.pdf(rotate: rotate, title: "Plate")))

        let editor = ChartCalibrationEditorModel(chart: chart, pageNumber: 1, workspace: workspace)
        await editor.load()
        #expect(editor.phase == .ready, "\(editor.phase)")
        let geometry = try #require(editor.geometry)
        #expect(geometry.intrinsicRotationDegrees == rotate)
        // The plate is drawn upright, so every rotation shows a 842 x 595 landscape page.
        #expect(geometry.surfaceWidth == ReviewPlate.displayWidth)
        #expect(geometry.surfaceHeight == ReviewPlate.displayHeight)

        // A pilot taps the drawn crosses on the upright surface. Use the surface, not stored page coordinates.
        var points = editor.draft.points
        let spots = ReviewPlate.references + [ReviewPlate.check]
        for (index, spot) in spots.enumerated() {
            let tap = try #require(
                geometry.normalizedPoint(
                    surfaceX: spot.x * geometry.surfaceWidth, surfaceY: spot.y * geometry.surfaceHeight))
            points[index].page = tap
            let coordinate = ReviewPlate.coordinate(spot)
            points[index].latitude = ReviewPlate.decimal(coordinate.latitude)
            points[index].longitude = ReviewPlate.decimal(coordinate.longitude)
        }
        editor.draft.points = points
        editor.draft.edition = "SYN-1"
        editor.draft.chartClass = "synthetic plate"
        editor.draft.maximumErrorText = "50"
        editor.draft.minimumSpreadText = "30"
        for corner in ReviewPlate.outline {
            editor.selection = .outline
            editor.place(CalibrationPagePoint(x: corner.x, y: corner.y))
        }
        editor.setOutlineApproved(true)

        guard case .ready(let worst, _) = editor.evaluation else {
            Issue.record("expected a passing fit, got \(editor.evaluation)")
            return
        }
        #expect(worst < 5)
        #expect(await editor.save())
        let summaries = workspace.calibrationSummaries[chart.id]
        #expect(summaries?.count == 1)
        if case .valid? = summaries?.first?.state {} else { Issue.record("saved calibration must fit again") }
    }

    @Test("the preview model places a typed position on the upright page", arguments: rotations)
    func previewPlacesMarker(rotate: Int) async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let store = sandbox.makeStore()
        let workspace = WorkspaceModel(store: store)
        let chart = try await store.importPDF(
            from: try sandbox.file(named: "plate.pdf", ReviewPlate.pdf(rotate: rotate, title: "Plate")))
        _ = try await store.saveCalibration(
            ReviewCalibration.inputs(sha: try #require(chart.sha256)), for: chart.id)

        let preview = ChartCoordinatePreviewModel()
        await preview.open(chart: chart, pageNumber: 1, workspace: workspace)
        #expect(preview.phase == .ready)

        let inside = ReviewPlate.coordinate(ReviewPlate.previewSpot)
        preview.latitudeText = ReviewPlate.decimal(inside.latitude)
        preview.longitudeText = ReviewPlate.decimal(inside.longitude)
        await preview.show()
        let marker = try #require(preview.marker, "feedback: \(String(describing: preview.feedback))")
        #expect(abs(marker.point.x - ReviewPlate.previewSpot.x) < 1e-3)
        #expect(abs(marker.point.y - ReviewPlate.previewSpot.y) < 1e-3)
        #expect(marker.geometry.intrinsicRotationDegrees == rotate)
        let reader = try #require(preview.readerMarker)
        #expect(reader.geometry.surfaceWidth == ReviewPlate.displayWidth)

        // Over the inset box the marker goes away and the reason is shown.
        let outside = ReviewPlate.coordinate(ReviewPlate.insetSpot)
        preview.latitudeText = ReviewPlate.decimal(outside.latitude)
        preview.longitudeText = ReviewPlate.decimal(outside.longitude)
        #expect(preview.marker == nil)
        await preview.show()
        #expect(preview.marker == nil)
        #expect(preview.feedback == .outsideCalibratedArea)
    }

    // MARK: Pixels

    private func squareCenters(in image: UIImage, scale: CGFloat) throws -> (red: CGPoint, green: CGPoint) {
        let cgImage = try #require(image.cgImage)
        let width = cgImage.width
        let height = cgImage.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let context = try #require(
            CGContext(
                data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        // Row 0 of the buffer is the top row of the image.
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        var red = (x: 0.0, y: 0.0, n: 0.0)
        var green = (x: 0.0, y: 0.0, n: 0.0)
        for row in 0..<height {
            for column in 0..<width {
                let base = (row * width + column) * 4
                let r = Int(pixels[base])
                let g = Int(pixels[base + 1])
                let b = Int(pixels[base + 2])
                if r > 200 && g < 60 && b < 60 {
                    red = (red.x + Double(column) + 0.5, red.y + Double(row) + 0.5, red.n + 1)
                } else if g > 120 && r < 60 && b < 60 {
                    green = (green.x + Double(column) + 0.5, green.y + Double(row) + 0.5, green.n + 1)
                }
            }
        }
        try #require(red.n > 0 && green.n > 0, "both squares must be visible")
        let unit = Double(scale)
        return (
            CGPoint(x: red.x / red.n / unit, y: red.y / red.n / unit),
            CGPoint(x: green.x / green.n / unit, y: green.y / green.n / unit)
        )
    }
}
