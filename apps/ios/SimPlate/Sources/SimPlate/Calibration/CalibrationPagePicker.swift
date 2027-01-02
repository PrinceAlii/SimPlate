import PDFKit
import SimPlateCore
import SwiftUI

struct CalibrationPickerMarker: Equatable, Identifiable {
    let id: UUID
    let label: String
    let point: CalibrationPagePoint
    let isCheck: Bool
    let isSelected: Bool
}

/// Shows one upright page with the reader's tiled PDF renderer. A tap is converted from the page
/// view's own coordinates, so zoom and scroll position cannot shift the normalized result. The page
/// appears as its own `/Rotate` displays it and the view has no rotation control, so points are stored
/// against that upright surface.
struct CalibrationPagePicker: UIViewRepresentable {
    let page: PDFPage
    let geometry: CalibrationPageGeometry
    let pageNumber: Int
    let markers: [CalibrationPickerMarker]
    let outline: [CalibrationPagePoint]
    let outlineIsSelected: Bool
    let onPick: (CalibrationPagePoint) -> Void

    func makeUIView(context: Context) -> CalibrationPickerContainer {
        CalibrationPickerContainer()
    }

    func updateUIView(_ view: CalibrationPickerContainer, context: Context) {
        view.update(from: self)
    }
}

final class CalibrationPickerContainer: UIView, UIScrollViewDelegate {
    private let scrollView = UIScrollView()
    private let pageView = ChartPDFPageView()
    private let overlay = UIView()
    private let outlineLayer = CAShapeLayer()
    private let outlineHalo = CAShapeLayer()
    private var markerViews: [UUID: CalibrationMarkerView] = [:]
    private var configuration: CalibrationPagePicker?
    private var loadedPage: PDFPage?
    private var lastSize: CGSize = .zero
    private var fitScale: CGFloat = 1

    private static let ink = UIColor(red: 0.0, green: 0.30, blue: 0.72, alpha: 1)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .secondarySystemBackground
        scrollView.delegate = self
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.showsHorizontalScrollIndicator = false
        scrollView.showsVerticalScrollIndicator = false
        scrollView.bouncesZoom = false
        if #available(iOS 26.0, *) {
            // The page fills the pane; a system edge blur would hide its top margin.
            scrollView.topEdgeEffect.isHidden = true
            scrollView.bottomEdgeEffect.isHidden = true
            scrollView.leftEdgeEffect.isHidden = true
            scrollView.rightEdgeEffect.isHidden = true
        }
        scrollView.addSubview(pageView)
        addSubview(scrollView)

        overlay.isUserInteractionEnabled = false
        overlay.clipsToBounds = true
        overlay.isAccessibilityElement = false
        for layer in [outlineHalo, outlineLayer] {
            layer.fillColor = nil
            layer.lineJoin = .round
            overlay.layer.addSublayer(layer)
        }
        outlineHalo.strokeColor = UIColor.white.cgColor
        outlineHalo.lineWidth = 5
        outlineLayer.strokeColor = Self.ink.cgColor
        outlineLayer.lineWidth = 2
        addSubview(overlay)

        scrollView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(handleTap(_:))))
        pageView.isAccessibilityElement = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func update(from newConfiguration: CalibrationPagePicker) {
        configuration = newConfiguration
        if loadedPage !== newConfiguration.page {
            loadedPage = newConfiguration.page
            let size = CGSize(
                width: newConfiguration.geometry.surfaceWidth, height: newConfiguration.geometry.surfaceHeight)
            scrollView.zoomScale = 1
            pageView.frame = CGRect(origin: .zero, size: size)
            pageView.page = newConfiguration.page
            pageView.layer.setNeedsDisplay()
            scrollView.contentSize = size
            lastSize = .zero
            setNeedsLayout()
        }
        pageView.accessibilityLabel = "Chart page \(newConfiguration.pageNumber)"
        pageView.accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: "Place at center of view") { [weak self] _ in
                self?.pickAtCenter() ?? false
            }
        ]
        refreshOverlay()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        scrollView.frame = bounds
        overlay.frame = bounds
        outlineLayer.frame = overlay.bounds
        outlineHalo.frame = overlay.bounds
        guard loadedPage != nil, bounds.width > 0, bounds.height > 0, pageView.bounds.width > 0 else { return }
        if lastSize != bounds.size {
            lastSize = bounds.size
            fitScale = min(bounds.width / pageView.bounds.width, bounds.height / pageView.bounds.height)
            scrollView.minimumZoomScale = fitScale
            scrollView.maximumZoomScale = fitScale * 8
            scrollView.zoomScale = fitScale
            centerPage()
        }
        refreshOverlay()
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { pageView }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        centerPage()
        refreshOverlay()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        refreshOverlay()
    }

    private func centerPage() {
        let content = scrollView.contentSize
        let horizontal = max(0, (bounds.width - content.width) / 2)
        let vertical = max(0, (bounds.height - content.height) / 2)
        let inset = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
        if scrollView.contentInset != inset { scrollView.contentInset = inset }
    }

    @objc private func handleTap(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended else { return }
        pick(at: recognizer.location(in: pageView))
    }

    private func pickAtCenter() -> Bool {
        pick(at: convert(CGPoint(x: bounds.midX, y: bounds.midY), to: pageView))
    }

    @discardableResult
    private func pick(at surfacePoint: CGPoint) -> Bool {
        guard let configuration,
            let point = configuration.geometry.normalizedPoint(
                surfaceX: Double(surfacePoint.x),
                surfaceY: Double(surfacePoint.y)
            )
        else { return false }
        configuration.onPick(point)
        return true
    }

    private func overlayPoint(for point: CalibrationPagePoint) -> CGPoint {
        guard let geometry = configuration?.geometry else { return .zero }
        let surface = geometry.surfacePoint(for: point)
        return pageView.convert(CGPoint(x: surface.x, y: surface.y), to: overlay)
    }

    private func refreshOverlay() {
        guard let configuration else { return }
        // Layer paths would otherwise animate and trail the page while scrolling.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        let ids = Set(configuration.markers.map(\.id))
        for (id, view) in markerViews where !ids.contains(id) {
            view.removeFromSuperview()
            markerViews[id] = nil
        }
        for marker in configuration.markers {
            let view =
                markerViews[marker.id]
                ?? {
                    let created = CalibrationMarkerView()
                    overlay.addSubview(created)
                    markerViews[marker.id] = created
                    return created
                }()
            view.configure(label: marker.label, isCheck: marker.isCheck, isSelected: marker.isSelected, color: Self.ink)
            view.center = overlayPoint(for: marker.point)
        }

        let points = configuration.outline.map(overlayPoint(for:))
        let path = UIBezierPath()
        if let first = points.first {
            path.move(to: first)
            for point in points.dropFirst() { path.addLine(to: point) }
            if points.count >= 3 { path.close() }
        }
        outlineLayer.path = path.cgPath
        outlineHalo.path = path.cgPath
        outlineLayer.lineWidth = configuration.outlineIsSelected ? 3 : 2
        outlineLayer.lineDashPattern = points.count >= 3 ? nil : [6, 4]
        // Corner dots keep an unfinished outline visible.
        for layer in overlay.layer.sublayers?.filter({ $0.name == "corner" }) ?? [] {
            layer.removeFromSuperlayer()
        }
        for point in points {
            let dot = CAShapeLayer()
            dot.name = "corner"
            dot.path = UIBezierPath(ovalIn: CGRect(x: point.x - 4, y: point.y - 4, width: 8, height: 8)).cgPath
            dot.fillColor = Self.ink.cgColor
            dot.strokeColor = UIColor.white.cgColor
            dot.lineWidth = 1.5
            overlay.layer.addSublayer(dot)
        }
        for view in markerViews.values { overlay.bringSubviewToFront(view) }
    }
}

/// A ring with a number. Reference points are circles and check points are squares, so the
/// difference doesn't depend on color.
private final class CalibrationMarkerView: UIView {
    private let ring = CAShapeLayer()
    private let dot = CAShapeLayer()
    private let label = UILabel()

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        ring.fillColor = UIColor.white.withAlphaComponent(0.12).cgColor
        layer.addSublayer(ring)
        layer.addSublayer(dot)
        label.font = .systemFont(ofSize: 12, weight: .bold)
        label.textAlignment = .center
        label.layer.cornerRadius = 4
        label.layer.masksToBounds = true
        addSubview(label)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(label text: String, isCheck: Bool, isSelected: Bool, color: UIColor) {
        let center = CGPoint(x: bounds.midX, y: bounds.midY)
        let radius: CGFloat = isSelected ? 13 : 10
        let box = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
        ring.path = (isCheck ? UIBezierPath(rect: box) : UIBezierPath(ovalIn: box)).cgPath
        ring.strokeColor = color.cgColor
        ring.lineWidth = isSelected ? 3 : 2
        dot.path = UIBezierPath(ovalIn: CGRect(x: center.x - 1.5, y: center.y - 1.5, width: 3, height: 3)).cgPath
        dot.fillColor = color.cgColor

        label.text = text
        label.textColor = isSelected ? .white : color
        label.backgroundColor = isSelected ? color : UIColor.white.withAlphaComponent(0.9)
        label.sizeToFit()
        let size = CGSize(width: max(label.bounds.width + 6, 18), height: 16)
        label.frame = CGRect(
            x: center.x + radius - 2, y: center.y - radius - size.height + 2, width: size.width, height: size.height)
    }
}
