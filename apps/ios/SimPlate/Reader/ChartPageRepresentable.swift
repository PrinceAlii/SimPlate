import PDFKit
import PencilKit
import SimPlateCore
import SwiftUI

struct ChartPageRepresentable: UIViewRepresentable {
    let page: PDFPage
    let pageIndex: Int
    let initialPosition: ChartReaderPosition?
    let fitRequest: Int
    let rotateRequest: Int
    let markup: Bool
    let notesVisible: Bool
    let previewMarker: ChartReaderPreviewMarker?
    let aircraftMarker: ChartReaderAircraftMarker?
    let tool: AnnotationTool
    let style: MarkupStyle
    /// The elements to draw for this page, already filtered to the visible sets.
    let records: [AnnotationElementRecord]
    /// PencilKit ink saved before annotations used the shared vector format. Shown as drawn, never edited.
    let earlierInk: Data?
    let annotationsLabel: String?
    let onAddElement: (AnnotationElement) -> Void
    let onEraseElement: (AnnotationElementRecord) -> Void
    let onLabelRequest: (NormalizedPoint) -> Void
    let onPositionChange: (ChartReaderPosition) -> Void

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
    private let inkPreview = UIImageView()
    private let markupLayer = MarkupLayerView()
    private var earlierInkData: Data?
    private let previewMarkerView = ChartPreviewMarkerView()
    private let aircraftMarkerView = ChartAircraftMarkerView()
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
            NSNumber(value: UITouch.TouchType.indirectPointer.rawValue),
        ]
        delegate = self

        paper.addSubview(pageSurface)
        pageSurface.addSubview(image)
        pageSurface.addSubview(inkPreview)
        pageSurface.addSubview(markupLayer)
        pageSurface.addSubview(previewMarkerView)
        previewMarkerView.isHidden = true
        pageSurface.addSubview(aircraftMarkerView)
        aircraftMarkerView.isHidden = true
        inkPreview.isUserInteractionEnabled = false
        inkPreview.isAccessibilityElement = true
        inkPreview.accessibilityLabel = FlightText.earlierInk
        inkPreview.accessibilityTraits = .image
        addSubview(paper)
        markupLayer.onAdd = { [weak self] element in self?.configuration?.onAddElement(element) }
        markupLayer.onErase = { [weak self] record in self?.configuration?.onEraseElement(record) }
        markupLayer.onLabel = { [weak self] point in self?.configuration?.onLabelRequest(point) }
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
        if earlierInkData != newConfiguration.earlierInk || image.page !== previous?.page {
            earlierInkData = newConfiguration.earlierInk
            updateEarlierInk()
        }
        inkPreview.isHidden = !newConfiguration.notesVisible
        markupLayer.isHidden = !newConfiguration.notesVisible
        markupLayer.isUserInteractionEnabled = newConfiguration.markup && newConfiguration.notesVisible
        markupLayer.tool = newConfiguration.tool
        markupLayer.style = newConfiguration.style
        markupLayer.viewQuarterTurns = rotation
        markupLayer.zoomScale = zoomScale
        markupLayer.display(newConfiguration.records)
        let describe = !newConfiguration.markup && !newConfiguration.records.isEmpty
        markupLayer.isAccessibilityElement = describe
        markupLayer.accessibilityLabel = describe ? newConfiguration.annotationsLabel : nil
        refreshPreviewMarker()
        refreshAircraftMarker()
    }

    /// Shows the aircraft only on its own page and only when the page surface has the size its calibration geometry was
    /// built from. Otherwise nothing is drawn.
    private func refreshAircraftMarker() {
        guard let marker = configuration?.aircraftMarker,
            marker.pageIndex == loadedPageIndex,
            abs(pageSurface.bounds.width - marker.geometry.surfaceWidth) < 0.01,
            abs(pageSurface.bounds.height - marker.geometry.surfaceHeight) < 0.01,
            marker.geometry.normalizedPoint(
                surfaceX: marker.geometry.surfacePoint(for: marker.point).x,
                surfaceY: marker.geometry.surfacePoint(for: marker.point).y
            ) != nil
        else {
            aircraftMarkerView.isHidden = true
            return
        }
        let surface = marker.geometry.surfacePoint(for: marker.point)
        aircraftMarkerView.center = CGPoint(x: surface.x, y: surface.y)
        aircraftMarkerView.accessibilityLabel = marker.accessibilityLabel
        aircraftMarkerView.headingAngle = marker.angleRadians
        aircraftMarkerView.isHidden = false
        updateAircraftMarkerTransform()
    }

    private func updateAircraftMarkerTransform() {
        guard zoomScale > 0 else { return }
        // Undo the page rotation and the zoom, then turn the symbol to the heading on the page.
        let heading = CGFloat(aircraftMarkerView.headingAngle ?? 0)
        aircraftMarkerView.transform = CGAffineTransform(rotationAngle: -CGFloat(rotation) * .pi / 2)
            .scaledBy(x: 1 / zoomScale, y: 1 / zoomScale)
        aircraftMarkerView.setSymbolRotation(heading + CGFloat(rotation) * .pi / 2)
    }

    /// Shows the marker only on its own page and only when the page surface has the size the
    /// calibration geometry was built from. Otherwise nothing is drawn.
    private func refreshPreviewMarker() {
        guard let marker = configuration?.previewMarker,
            marker.pageIndex == loadedPageIndex,
            abs(pageSurface.bounds.width - marker.geometry.surfaceWidth) < 0.01,
            abs(pageSurface.bounds.height - marker.geometry.surfaceHeight) < 0.01,
            marker.geometry.normalizedPoint(
                surfaceX: marker.geometry.surfacePoint(for: marker.point).x,
                surfaceY: marker.geometry.surfacePoint(for: marker.point).y
            ) != nil
        else {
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
        updateAircraftMarkerTransform()
        guard zoomScale > 0 else { return }
        previewMarkerView.transform = CGAffineTransform(rotationAngle: -CGFloat(rotation) * .pi / 2)
            .scaledBy(x: 1 / zoomScale, y: 1 / zoomScale)
    }

    private func loadPage(_ newConfiguration: ChartPageRepresentable) {
        isLayingOutPage = true
        defer { isLayingOutPage = false }
        loadedPageIndex = newConfiguration.pageIndex
        // The surface is the upright page: the crop box with the page's own rotation applied.
        let pageSize = newConfiguration.page.pageRef.map(PDFPageSurface.size(for:)) ?? PDFPageSurface.fallbackSize
        let frame = CGRect(origin: .zero, size: pageSize)
        pageSurface.bounds = frame
        image.frame = frame
        image.page = newConfiguration.page
        image.accessibilityLabel = "Page \(newConfiguration.pageIndex + 1)"
        image.layer.setNeedsDisplay()
        rotation = (pendingPosition?.rotation ?? 0) % 4
        updatePaperGeometry()

        markupLayer.frame = frame
        markupLayer.pageSize = pageSize
        earlierInkData = newConfiguration.earlierInk
        updateEarlierInk()

        previousSize = .zero
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !isLayingOutPage, loadedPageIndex != nil,
            bounds.width > 0, bounds.height > 0
        else { return }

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
        if scrollView === self {
            markupLayer.zoomScale = zoomScale
            savePosition()
        }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if scrollView === self { savePosition() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        if scrollView === self { savePosition() }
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

    /// Shows ink from before annotations used the shared vector format. It is drawn once from the saved PencilKit
    /// data, in the page's own units, and is not editable.
    private func updateEarlierInk() {
        guard let data = earlierInkData, let drawing = try? PKDrawing(data: data) else {
            inkPreview.image = nil
            return
        }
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
            configuration.initialPosition != position
        else { return }
        DispatchQueue.main.async {
            configuration.onPositionChange(position)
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

/// The aircraft: an outlined airplane shape that points along the heading, or a circle when the heading is unknown.
/// The white halo and dark outline keep it readable over chart colors, and the shape separates it from the magenta
/// preview diamond and from chart symbols.
private final class ChartAircraftMarkerView: UIView {
    private let symbol = UIView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
    private let halo = CAShapeLayer()
    private let body = CAShapeLayer()
    private var hasDirection = false

    /// Angle of the heading on the page surface. Changing it redraws the symbol.
    var headingAngle: Double? {
        didSet {
            let directional = headingAngle != nil
            if directional != hasDirection { drawShape(directional) }
        }
    }

    private static let fill = UIColor(red: 1.0, green: 0.55, blue: 0.0, alpha: 1)

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        isUserInteractionEnabled = false
        isAccessibilityElement = true
        accessibilityTraits = .staticText
        accessibilityIdentifier = "aircraft-marker"
        addSubview(symbol)
        for layer in [halo, body] {
            layer.lineJoin = .round
            layer.lineCap = .round
            symbol.layer.addSublayer(layer)
        }
        halo.fillColor = UIColor.white.cgColor
        halo.strokeColor = UIColor.white.cgColor
        halo.lineWidth = 6
        body.fillColor = Self.fill.cgColor
        body.strokeColor = UIColor.black.cgColor
        body.lineWidth = 1.5
        drawShape(false)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    /// Turns the symbol only. The marker's own transform keeps it upright and at a constant size.
    func setSymbolRotation(_ radians: CGFloat) {
        symbol.transform = hasDirection ? CGAffineTransform(rotationAngle: radians) : .identity
    }

    private func drawShape(_ directional: Bool) {
        hasDirection = directional
        let c: CGFloat = 22
        let path = UIBezierPath()
        if directional {
            // Nose up: fuselage, swept wings and tailplane.
            path.move(to: CGPoint(x: c, y: c - 17))
            path.addLine(to: CGPoint(x: c + 2.5, y: c - 10))
            path.addLine(to: CGPoint(x: c + 2.5, y: c - 4))
            path.addLine(to: CGPoint(x: c + 16, y: c + 5))
            path.addLine(to: CGPoint(x: c + 16, y: c + 8))
            path.addLine(to: CGPoint(x: c + 2.5, y: c + 4))
            path.addLine(to: CGPoint(x: c + 2.5, y: c + 11))
            path.addLine(to: CGPoint(x: c + 7, y: c + 15))
            path.addLine(to: CGPoint(x: c + 7, y: c + 17))
            path.addLine(to: CGPoint(x: c, y: c + 15))
            path.addLine(to: CGPoint(x: c - 7, y: c + 17))
            path.addLine(to: CGPoint(x: c - 7, y: c + 15))
            path.addLine(to: CGPoint(x: c - 2.5, y: c + 11))
            path.addLine(to: CGPoint(x: c - 2.5, y: c + 4))
            path.addLine(to: CGPoint(x: c - 16, y: c + 8))
            path.addLine(to: CGPoint(x: c - 16, y: c + 5))
            path.addLine(to: CGPoint(x: c - 2.5, y: c - 4))
            path.addLine(to: CGPoint(x: c - 2.5, y: c - 10))
            path.close()
        } else {
            path.addArc(withCenter: CGPoint(x: c, y: c), radius: 9, startAngle: 0, endAngle: .pi * 2, clockwise: true)
        }
        halo.path = path.cgPath
        body.path = path.cgPath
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
        PDFPageSurface.draw(pdfPage, in: context, surface: CGRect(origin: .zero, size: pageBounds.size))
    }
}
