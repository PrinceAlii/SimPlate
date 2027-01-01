import PDFKit
import PencilKit
import SimPlateCore
import SwiftUI

enum ChartInkTool {
    case pen
    case highlighter
    case eraser

    var ink: PKInk {
        switch self {
        case .pen, .eraser:
            PKInk(.pen, color: UIColor(red: 0.05, green: 0.35, blue: 0.82, alpha: 1))
        case .highlighter:
            PKInk(.marker, color: UIColor(red: 1, green: 0.79, blue: 0.04, alpha: 0.55))
        }
    }

    var width: CGFloat { self == .highlighter ? 13 : 3 }
}

struct ChartPageRepresentable: UIViewRepresentable {
    let page: PDFPage
    let pageIndex: Int
    let initialPosition: ChartReaderPosition?
    let fitRequest: Int
    let rotateRequest: Int
    let markup: Bool
    let notesVisible: Bool
    let previewMarker: ChartReaderPreviewMarker?
    let tool: ChartInkTool
    let undoRequest: Int
    let redoRequest: Int
    let annotationForPage: (Int) -> Data?
    let onAnnotationChange: (Int, Data) -> Void
    let onPositionChange: (ChartReaderPosition) -> Void
    let onHistoryChange: (Bool, Bool) -> Void

    func makeUIView(context: Context) -> ChartPageScrollView {
        ChartPageScrollView()
    }

    func updateUIView(_ view: ChartPageScrollView, context: Context) {
        view.update(from: self)
    }

    static func dismantleUIView(_ view: ChartPageScrollView, coordinator: ()) {
        view.savePosition()
    }
}

final class ChartPageScrollView: UIScrollView, UIScrollViewDelegate {
    private let paper = UIView()
    private let pageSurface = UIView()
    private let image = ChartPDFPageView()
    private let canvas = ChartCanvas()
    private let inkPreview = UIImageView()
    private let previewMarkerView = ChartPreviewMarkerView()
    private var configuration: ChartPageRepresentable?
    private var loadedPageIndex: Int?
    private var pendingPosition: ChartReaderPosition?
    private var previousSize: CGSize = .zero
    private var fitScale: CGFloat = 1
    private var rotation = 0
    private var isLayingOutPage = false

    init() {
        super.init(frame: .zero)
        backgroundColor = .secondarySystemBackground
        contentInsetAdjustmentBehavior = .never
        alwaysBounceHorizontal = false
        alwaysBounceVertical = false
        panGestureRecognizer.allowedTouchTypes = [
            NSNumber(value: UITouch.TouchType.direct.rawValue),
            NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)
        ]
        delegate = self

        paper.addSubview(pageSurface)
        pageSurface.addSubview(image)
        pageSurface.addSubview(inkPreview)
        pageSurface.addSubview(canvas)
        pageSurface.addSubview(previewMarkerView)
        previewMarkerView.isHidden = true
        inkPreview.isUserInteractionEnabled = false
        inkPreview.accessibilityElementsHidden = true
        addSubview(paper)
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.onDrawingChange = { [weak self] drawing in
            self?.saveDrawing(drawing)
        }
        canvas.isAccessibilityElement = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func update(from newConfiguration: ChartPageRepresentable) {
        let previous = configuration
        configuration = newConfiguration

        if image.page !== newConfiguration.page || loadedPageIndex != newConfiguration.pageIndex {
            // PencilKit strokes and the PDF share the same unscaled page coordinate space.
            let position = newConfiguration.initialPosition
            pendingPosition = position?.pageIndex == newConfiguration.pageIndex ? position : nil
            loadPage(newConfiguration)
        } else if previous?.rotateRequest != newConfiguration.rotateRequest {
            rotatePage()
        } else if previous?.fitRequest != newConfiguration.fitRequest {
            applyPosition(nil)
            savePosition()
        }

        panGestureRecognizer.minimumNumberOfTouches = newConfiguration.markup ? 2 : 1
        inkPreview.isHidden = !newConfiguration.notesVisible
        canvas.isHidden = !newConfiguration.notesVisible || !newConfiguration.markup
        canvas.isUserInteractionEnabled = newConfiguration.markup
        if previous?.tool != newConfiguration.tool || previous == nil {
            canvas.tool = newConfiguration.tool
        }

        if let previous, previous.undoRequest != newConfiguration.undoRequest {
            canvas.undoManager?.undo()
        }
        if let previous, previous.redoRequest != newConfiguration.redoRequest {
            canvas.undoManager?.redo()
        }
        refreshPreviewMarker()
        reportHistory()
    }

    /// Shows the marker only on its own page and only when the page surface has the size the
    /// calibration geometry was built from. Otherwise nothing is drawn.
    private func refreshPreviewMarker() {
        guard let marker = configuration?.previewMarker,
              marker.pageIndex == loadedPageIndex,
              abs(pageSurface.bounds.width - marker.geometry.cropWidth) < 0.01,
              abs(pageSurface.bounds.height - marker.geometry.cropHeight) < 0.01,
              marker.geometry.normalizedPoint(
                surfaceX: marker.geometry.surfacePoint(for: marker.point).x,
                surfaceY: marker.geometry.surfacePoint(for: marker.point).y
              ) != nil else {
            previewMarkerView.isHidden = true
            return
        }
        let surface = marker.geometry.surfacePoint(for: marker.point)
        previewMarkerView.center = CGPoint(x: surface.x, y: surface.y)
        previewMarkerView.accessibilityLabel = marker.accessibilityLabel
        previewMarkerView.isHidden = false
        updatePreviewMarkerTransform()
    }

    /// The marker lives on the page surface, so the surface rotation and the scroll view zoom would turn
    /// and scale it. Undo both to keep it upright and at a constant size.
    private func updatePreviewMarkerTransform() {
        guard zoomScale > 0 else { return }
        previewMarkerView.transform = CGAffineTransform(rotationAngle: -CGFloat(rotation) * .pi / 2)
            .scaledBy(x: 1 / zoomScale, y: 1 / zoomScale)
    }

    private func loadPage(_ newConfiguration: ChartPageRepresentable) {
        isLayingOutPage = true
        defer { isLayingOutPage = false }
        loadedPageIndex = newConfiguration.pageIndex
        let pageBounds = newConfiguration.page.bounds(for: .cropBox)
        let validSize = pageBounds.width.isFinite && pageBounds.height.isFinite
            && pageBounds.width > 0 && pageBounds.height > 0
        let pageSize = validSize ? pageBounds.size : CGSize(width: 612, height: 792)
        let frame = CGRect(origin: .zero, size: pageSize)
        pageSurface.bounds = frame
        image.frame = frame
        image.page = newConfiguration.page
        image.accessibilityLabel = "Page \(newConfiguration.pageIndex + 1)"
        image.layer.setNeedsDisplay()
        rotation = (pendingPosition?.rotation ?? 0) % 4
        updatePaperGeometry()

        let restoredDrawing = newConfiguration.annotationForPage(newConfiguration.pageIndex)
            .flatMap { try? PKDrawing(data: $0) } ?? PKDrawing()
        canvas.frame = frame
        canvas.load(restoredDrawing)
        updateInkPreview(for: restoredDrawing)

        previousSize = .zero
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !isLayingOutPage, loadedPageIndex != nil,
              bounds.width > 0, bounds.height > 0 else { return }

        if previousSize != bounds.size {
            let position = previousSize == .zero ? pendingPosition : currentPosition(viewSize: previousSize)
            pendingPosition = nil
            previousSize = bounds.size
            applyPosition(position)
            savePosition()
        } else {
            centerPaper()
        }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        scrollView === self ? paper : nil
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        guard scrollView === self else { return }
        updatePreviewMarkerTransform()
        if !isLayingOutPage { centerPaper() }
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        if scrollView === self { savePosition() }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if scrollView === self { savePosition() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        if scrollView === self { savePosition() }
    }

    private func saveDrawing(_ drawing: PKDrawing) {
        guard let configuration, let loadedPageIndex else { return }
        updateInkPreview(for: drawing)
        configuration.onAnnotationChange(loadedPageIndex, drawing.dataRepresentation())
        reportHistory()
    }

    private func rotatePage() {
        guard var position = currentPosition(viewSize: bounds.size) else { return }
        isLayingOutPage = true
        rotation = (rotation + 1) % 4
        let previousX = position.x
        position.x = 1 - position.y
        position.y = previousX
        updatePaperGeometry()
        applyPosition(position)
        savePosition()
    }

    private func updatePaperGeometry() {
        minimumZoomScale = min(minimumZoomScale, 1)
        maximumZoomScale = max(maximumZoomScale, 1)
        zoomScale = 1

        let size = pageSurface.bounds.size
        let rotatedSize = rotation.isMultiple(of: 2) ? size : CGSize(width: size.height, height: size.width)
        paper.frame = CGRect(origin: .zero, size: rotatedSize)
        pageSurface.center = CGPoint(x: rotatedSize.width / 2, y: rotatedSize.height / 2)
        pageSurface.transform = CGAffineTransform(rotationAngle: CGFloat(rotation) * .pi / 2)
        contentSize = rotatedSize
        updatePreviewMarkerTransform()
    }

    private func updateInkPreview(for drawing: PKDrawing) {
        let visibleInk = drawing.bounds.intersection(pageSurface.bounds)
        guard !visibleInk.isNull, !visibleInk.isEmpty else {
            inkPreview.image = nil
            return
        }
        // Render only the marked area and cap its raster size for oversized PDFs.
        let longestSide = max(visibleInk.width, visibleInk.height)
        inkPreview.frame = visibleInk
        inkPreview.image = drawing.image(from: visibleInk, scale: min(3, 2_048 / longestSide))
    }

    private func centerPaper() {
        let horizontal = max(0, (bounds.width - contentSize.width) / 2)
        let vertical = max(0, (bounds.height - contentSize.height) / 2)
        let inset = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
        if contentInset != inset { contentInset = inset }
    }

    private func applyPosition(_ position: ChartReaderPosition?) {
        guard bounds.width > 0, bounds.height > 0 else { return }
        isLayingOutPage = true
        defer { isLayingOutPage = false }
        fitScale = min(bounds.width / paper.bounds.width, bounds.height / paper.bounds.height)
        // Update both ends in an order that keeps the range valid during resizes.
        maximumZoomScale = max(minimumZoomScale, fitScale * 8)
        minimumZoomScale = fitScale
        maximumZoomScale = fitScale * 8
        let relativeScale = position?.scale ?? 1
        zoomScale = fitScale * (relativeScale.isFinite ? min(max(relativeScale, 1), 8) : 1)
        centerPaper()

        let x = normalized(position?.x ?? 0.5)
        let y = normalized(position?.y ?? 0.5)
        let targetX = x * contentSize.width - bounds.width / 2
        let targetY = y * contentSize.height - bounds.height / 2
        contentOffset = CGPoint(
            x: min(max(targetX, -contentInset.left), contentSize.width + contentInset.right - bounds.width),
            y: min(max(targetY, -contentInset.top), contentSize.height + contentInset.bottom - bounds.height)
        )
        updatePreviewMarkerTransform()
    }

    private func currentPosition(viewSize: CGSize) -> ChartReaderPosition? {
        guard let loadedPageIndex, contentSize.width > 0, contentSize.height > 0, fitScale > 0 else { return nil }
        return ChartReaderPosition(
            pageIndex: loadedPageIndex,
            scale: zoomScale / fitScale,
            x: normalized((contentOffset.x + viewSize.width / 2) / contentSize.width),
            y: normalized((contentOffset.y + viewSize.height / 2) / contentSize.height),
            rotation: rotation == 0 ? nil : rotation
        )
    }

    private func normalized(_ value: CGFloat) -> CGFloat {
        value.isFinite ? min(max(value, 0), 1) : 0.5
    }

    func savePosition() {
        guard !isLayingOutPage, previousSize != .zero, let configuration,
              let position = currentPosition(viewSize: bounds.size),
              configuration.initialPosition != position else { return }
        DispatchQueue.main.async {
            configuration.onPositionChange(position)
        }
    }

    private func reportHistory() {
        guard let configuration else { return }
        DispatchQueue.main.async { [weak self] in
            configuration.onHistoryChange(
                self?.canvas.undoManager?.canUndo == true,
                self?.canvas.undoManager?.canRedo == true
            )
        }
    }
}

/// A diamond with crosshair ticks and a text tag. The shape and tag, not only the color, separate a
/// preview from the chart's own symbols and from any future aircraft symbol.
private final class ChartPreviewMarkerView: UIView {
    private let halo = CAShapeLayer()
    private let ink = CAShapeLayer()
    private let badge = UILabel()

    private static let color = UIColor(red: 0.78, green: 0.0, blue: 0.55, alpha: 1)

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        isUserInteractionEnabled = false
        isAccessibilityElement = true
        accessibilityTraits = .staticText

        let c: CGFloat = 22
        let path = UIBezierPath()
        path.move(to: CGPoint(x: c, y: c - 10))
        path.addLine(to: CGPoint(x: c + 10, y: c))
        path.addLine(to: CGPoint(x: c, y: c + 10))
        path.addLine(to: CGPoint(x: c - 10, y: c))
        path.close()
        for (from, to) in [
            (CGPoint(x: c, y: c - 18), CGPoint(x: c, y: c - 10)),
            (CGPoint(x: c, y: c + 10), CGPoint(x: c, y: c + 18)),
            (CGPoint(x: c - 18, y: c), CGPoint(x: c - 10, y: c)),
            (CGPoint(x: c + 10, y: c), CGPoint(x: c + 18, y: c)),
        ] {
            path.move(to: from)
            path.addLine(to: to)
        }
        for layer in [halo, ink] {
            layer.path = path.cgPath
            layer.fillColor = nil
            layer.lineJoin = .round
            layer.lineCap = .round
            self.layer.addSublayer(layer)
        }
        halo.strokeColor = UIColor.white.cgColor
        halo.lineWidth = 5
        ink.strokeColor = Self.color.cgColor
        ink.lineWidth = 2

        badge.text = "Preview"
        badge.font = .systemFont(ofSize: 12, weight: .bold)
        badge.textColor = .white
        badge.backgroundColor = Self.color
        badge.textAlignment = .center
        badge.layer.cornerRadius = 4
        badge.layer.masksToBounds = true
        badge.isAccessibilityElement = false
        badge.sizeToFit()
        badge.frame = CGRect(x: c + 16, y: c - 24, width: badge.bounds.width + 10, height: 18)
        addSubview(badge)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

private final class ChartCanvas: UIView {
    private let pageUndoManager = UndoManager()
    private let strokePreview = CAShapeLayer()
    private var drawing = PKDrawing()
    private var activeTouch: UITouch?
    private var points: [PKStrokePoint] = []
    private var startTime: TimeInterval = 0
    private var strokeTool = ChartInkTool.pen
    var tool = ChartInkTool.pen
    var onDrawingChange: ((PKDrawing) -> Void)?

    override var undoManager: UndoManager? { pageUndoManager }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
        strokePreview.lineCap = .round
        strokePreview.lineJoin = .round
        strokePreview.fillColor = nil
        layer.addSublayer(strokePreview)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func load(_ newDrawing: PKDrawing) {
        clearStroke()
        drawing = newDrawing
        pageUndoManager.removeAllActions()
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if activeTouch != nil || touches.count != 1 {
            clearStroke()
            return
        }
        guard let touch = touches.first, touch.type == .pencil || touch.type == .direct else { return }
        activeTouch = touch
        startTime = touch.timestamp
        strokeTool = tool
        append(touch)
        updateStrokePreview()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let activeTouch, touches.contains(activeTouch) else { return }
        for touch in event?.coalescedTouches(for: activeTouch) ?? [activeTouch] {
            append(touch)
        }
        updateStrokePreview()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let activeTouch, touches.contains(activeTouch) else { return }
        append(activeTouch)
        defer { clearStroke() }
        if strokeTool == .eraser {
            let remaining = drawing.strokes.filter { stroke in
                !points.contains { point in
                    guard stroke.renderBounds.insetBy(dx: -8, dy: -8).contains(point.location) else { return false }
                    return stroke.path.interpolatedPoints(by: .distance(5)).contains { sample in
                        let location = sample.location.applying(stroke.transform)
                        let radius = max(sample.size.width, sample.size.height) / 2 + 8
                        return hypot(location.x - point.location.x, location.y - point.location.y) <= radius
                    }
                }
            }
            if remaining.count != drawing.strokes.count {
                replaceDrawing(with: PKDrawing(strokes: remaining))
            }
        } else {
            let stroke = PKStroke(ink: strokeTool.ink, path: PKStrokePath(controlPoints: points, creationDate: Date()))
            replaceDrawing(with: PKDrawing(strokes: drawing.strokes + [stroke]))
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        clearStroke()
    }

    private func append(_ touch: UITouch) {
        let location = touch.preciseLocation(in: self)
        let force = touch.type == .pencil ? max(0.2, min(touch.force, 1.5)) : 1
        let size = strokeTool.width * (0.7 + 0.3 * force)
        points.append(PKStrokePoint(
            location: location,
            timeOffset: max(0, touch.timestamp - startTime),
            size: CGSize(width: size, height: size),
            opacity: 1,
            force: force,
            azimuth: touch.type == .pencil ? touch.azimuthAngle(in: self) : 0,
            altitude: touch.type == .pencil ? touch.altitudeAngle : .pi / 2
        ))
    }

    private func updateStrokePreview() {
        guard strokeTool != .eraser, let first = points.first else { return }
        let path = UIBezierPath()
        path.move(to: first.location)
        for point in points.dropFirst() { path.addLine(to: point.location) }
        strokePreview.strokeColor = strokeTool.ink.color.cgColor
        strokePreview.lineWidth = strokeTool.width
        strokePreview.path = path.cgPath
    }

    private func clearStroke() {
        activeTouch = nil
        points.removeAll(keepingCapacity: true)
        strokePreview.path = nil
    }

    private func replaceDrawing(with replacement: PKDrawing) {
        let previous = drawing
        pageUndoManager.registerUndo(withTarget: self) { canvas in
            MainActor.assumeIsolated { canvas.replaceDrawing(with: previous) }
        }
        drawing = replacement
        onDrawingChange?(replacement)
    }
}

final class ChartPDFPageView: UIView {
    override class var layerClass: AnyClass { CATiledLayer.self }

    // CATiledLayer can draw on a background thread. Keep the Core Graphics page
    // reference protected while UIKit replaces the document on the main thread.
    private nonisolated let pageLock = NSLock()
    nonisolated(unsafe) private var renderPage: (page: CGPDFPage, bounds: CGRect)?

    var page: PDFPage? {
        didSet {
            let snapshot = page?.pageRef.map { ($0, bounds) }
            pageLock.withLock { renderPage = snapshot }
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = true
        backgroundColor = .white
        if let tiled = layer as? CATiledLayer {
            tiled.levelsOfDetail = 4
            tiled.levelsOfDetailBias = 4
        }
        isAccessibilityElement = true
        accessibilityTraits = .image
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    nonisolated override func draw(_ rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext() else { return }
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(rect)
        guard let (pdfPage, pageBounds) = pageLock.withLock({ renderPage }) else { return }
        context.saveGState()
        context.translateBy(x: 0, y: pageBounds.height)
        context.scaleBy(x: 1, y: -1)
        context.concatenate(pdfPage.getDrawingTransform(.cropBox, rect: pageBounds, rotate: 0, preserveAspectRatio: true))
        context.drawPDFPage(pdfPage)
        context.restoreGState()
    }
}
