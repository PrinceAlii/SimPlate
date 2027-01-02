import SimPlateCore
import UIKit

/// The color, width and highlighter color the pilot has chosen.
struct MarkupStyle: Equatable {
    var color = "#d62828"
    var highlightColor = "#ffd60a"
    var width = 3.0
}

extension UIColor {
    /// `#RRGGBB`. Anything else gives the default mark color.
    convenience init(markupHex hex: String?) {
        let bytes = Array((hex ?? "").utf8)
        guard bytes.count == 7, bytes[0] == 0x23,
            let value = UInt32(String(decoding: bytes.dropFirst(), as: UTF8.self), radix: 16)
        else {
            self.init(red: 0.84, green: 0.16, blue: 0.16, alpha: 1)
            return
        }
        self.init(
            red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }
}

/// Draws the page's annotations as vector layers and takes touches for the active tool. It sits on the page
/// surface, in the page's own units (PDF points), so the reader's zoom and rotation move the marks with the
/// chart. Elements are stored normalized to the upright page, and this view converts both ways.
///
/// One finger or the Pencil draws while markup is on. The reader's scroll view then needs two fingers to pan.
final class MarkupLayerView: UIView {
    var tool: AnnotationTool = .pen
    var style = MarkupStyle()
    var onAdd: ((AnnotationElement) -> Void)?
    var onErase: ((AnnotationElementRecord) -> Void)?
    var onLabel: ((NormalizedPoint) -> Void)?

    /// Turns marks and text upright on screen when the reader rotates the page.
    var viewQuarterTurns = 0 {
        didSet { if viewQuarterTurns != oldValue { refreshLabelTransforms() } }
    }

    /// The reader's zoom. Touch reach is set in screen points, so it shrinks on the page as the zoom grows.
    var zoomScale: CGFloat = 1 {
        didSet { if zoomScale != oldValue { refreshTextScale() } }
    }

    var pageSize: CGSize = .zero {
        didSet { if pageSize != oldValue { rebuild() } }
    }

    private var records: [AnnotationElementRecord] = []
    private var layers: [String: (element: AnnotationElement, layer: CALayer)] = [:]
    private let draftLayer = CALayer()
    private var activeTouch: UITouch?
    private var strokeTool: AnnotationTool = .pen
    private var points: [CGPoint] = []
    private var erased: Set<String> = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        isMultipleTouchEnabled = true
        layer.addSublayer(draftLayer)
        draftLayer.zPosition = 10_000
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    // MARK: Showing elements

    /// Shows these records. Layers of records that did not change are kept.
    func display(_ newRecords: [AnnotationElementRecord]) {
        records = newRecords
        let ids = Set(newRecords.map(\.id))
        for (id, entry) in layers where !ids.contains(id) {
            entry.layer.removeFromSuperlayer()
            layers[id] = nil
        }
        for (index, record) in newRecords.enumerated() {
            if let existing = layers[record.id], existing.element == record.element {
                existing.layer.zPosition = CGFloat(index)
                continue
            }
            layers[record.id]?.layer.removeFromSuperlayer()
            guard let created = makeLayer(for: record.element) else {
                layers[record.id] = nil
                continue
            }
            created.zPosition = CGFloat(index)
            layer.addSublayer(created)
            layers[record.id] = (record.element, created)
        }
    }

    private func rebuild() {
        for entry in layers.values { entry.layer.removeFromSuperlayer() }
        layers = [:]
        display(records)
    }

    private func point(_ normalized: NormalizedPoint) -> CGPoint {
        CGPoint(x: normalized.x * pageSize.width, y: normalized.y * pageSize.height)
    }

    private func makeLayer(for element: AnnotationElement, draft: Bool = false) -> CALayer? {
        guard pageSize.width > 0, pageSize.height > 0, let first = element.points?.first.map(point) else { return nil }
        let surface = (element.points ?? []).map(point)
        let color = UIColor(markupHex: element.color)
        let width = CGFloat(AnnotationGeometry.strokeWidth(of: element))
        let root: CALayer

        switch element.kind {
        case .pen, .highlight:
            let shape = CAShapeLayer()
            let highlight = element.kind == .highlight
            if surface.count == 1 {
                shape.path =
                    UIBezierPath(
                        arcCenter: first, radius: width / 2, startAngle: 0, endAngle: .pi * 2, clockwise: true
                    ).cgPath
                shape.fillColor = color.cgColor
                shape.strokeColor = nil
            } else {
                let path = UIBezierPath()
                path.move(to: first)
                for next in surface.dropFirst() { path.addLine(to: next) }
                shape.path = path.cgPath
                shape.fillColor = nil
                shape.strokeColor = color.cgColor
                shape.lineWidth = width
                shape.lineCap = highlight ? .butt : .round
                shape.lineJoin = .round
            }
            if highlight {
                shape.opacity = 0.4
                shape.compositingFilter = "multiplyBlendMode"
            }
            root = shape
        case .line, .arrow:
            let second = surface.count > 1 ? surface[1] : first
            let path = UIBezierPath()
            path.move(to: first)
            path.addLine(to: second)
            if element.kind == .arrow {
                let head = AnnotationGeometry.arrowHead(
                    from: (first.x, first.y), to: (second.x, second.y),
                    size: AnnotationGeometry.arrowHeadSize(forWidth: width))
                path.move(to: CGPoint(x: head.left.x, y: head.left.y))
                path.addLine(to: second)
                path.addLine(to: CGPoint(x: head.right.x, y: head.right.y))
            }
            root = strokeLayer(path, color: color, width: width)
        case .circle:
            guard let center = element.points?.first, let edge = element.points?.dropFirst().first else { return nil }
            let radius = CGFloat(
                AnnotationGeometry.circleRadius(
                    center: center, edge: edge, pageWidth: Double(pageSize.width), pageHeight: Double(pageSize.height)))
            let path = UIBezierPath(arcCenter: first, radius: radius, startAngle: 0, endAngle: .pi * 2, clockwise: true)
            root = strokeLayer(path, color: color, width: width)
        case .rect:
            let second = surface.count > 1 ? surface[1] : first
            let rect = CGRect(
                x: min(first.x, second.x), y: min(first.y, second.y), width: abs(second.x - first.x),
                height: abs(second.y - first.y))
            let layer = strokeLayer(UIBezierPath(rect: rect), color: color, width: width)
            layer.lineJoin = .miter
            root = layer
        case .pin:
            root = pinLayer(at: first, color: color)
        case .label:
            root = textLayer(element.text ?? "", at: first, color: color)
        }
        if draft { root.opacity = 0.85 }
        return root
    }

    private func strokeLayer(_ path: UIBezierPath, color: UIColor, width: CGFloat) -> CAShapeLayer {
        let shape = CAShapeLayer()
        shape.path = path.cgPath
        shape.fillColor = nil
        shape.strokeColor = color.cgColor
        shape.lineWidth = width
        shape.lineCap = .round
        shape.lineJoin = .round
        return shape
    }

    private func pinLayer(at center: CGPoint, color: UIColor) -> CALayer {
        let radius = CGFloat(AnnotationGeometry.pinRadius)
        let body = CAShapeLayer()
        body.path =
            UIBezierPath(arcCenter: center, radius: radius, startAngle: 0, endAngle: .pi * 2, clockwise: true).cgPath
        body.fillColor = color.cgColor
        body.strokeColor = UIColor.white.cgColor
        body.lineWidth = 2
        let dot = CAShapeLayer()
        dot.path = UIBezierPath(arcCenter: center, radius: 2, startAngle: 0, endAngle: .pi * 2, clockwise: true).cgPath
        dot.fillColor = UIColor.white.cgColor
        body.addSublayer(dot)
        return body
    }

    private func textLayer(_ text: String, at anchor: CGPoint, color: UIColor) -> CALayer {
        let font = UIFont.systemFont(ofSize: CGFloat(AnnotationGeometry.labelSize), weight: .semibold)
        let string = NSAttributedString(
            string: text,
            attributes: [
                .font: font, .foregroundColor: color, .strokeColor: UIColor.white, .strokeWidth: -7,
            ])
        let size = string.size()
        let layer = CATextLayer()
        layer.string = string
        layer.alignmentMode = .left
        layer.isWrapped = false
        layer.bounds = CGRect(x: 0, y: 0, width: ceil(size.width) + 4, height: ceil(size.height) + 2)
        // The anchor is the text's bottom left corner, so the text sits above and right of the touched point.
        layer.anchorPoint = CGPoint(x: 0, y: 1)
        layer.position = anchor
        layer.contentsScale = textScale
        layer.transform = CATransform3DMakeRotation(-CGFloat(viewQuarterTurns) * .pi / 2, 0, 0, 1)
        return layer
    }

    /// Text is a bitmap. Render it at the on-screen size so it stays sharp when the reader zooms in.
    private var textScale: CGFloat {
        min(max(UIScreen.main.scale * zoomScale, UIScreen.main.scale), 8)
    }

    private func refreshLabelTransforms() {
        for entry in layers.values where entry.layer is CATextLayer {
            entry.layer.transform = CATransform3DMakeRotation(-CGFloat(viewQuarterTurns) * .pi / 2, 0, 0, 1)
        }
    }

    private func refreshTextScale() {
        for entry in layers.values {
            if let text = entry.layer as? CATextLayer { text.contentsScale = textScale }
        }
    }

    // MARK: Touches

    private func normalized(_ location: CGPoint) -> NormalizedPoint {
        NormalizedPoint(
            x: min(max(Double(location.x / max(pageSize.width, 1)), 0), 1),
            y: min(max(Double(location.y / max(pageSize.height, 1)), 0), 1))
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if activeTouch != nil || touches.count != 1 {
            cancelDraft()
            return
        }
        guard let touch = touches.first, touch.type == .pencil || touch.type == .direct else { return }
        activeTouch = touch
        strokeTool = tool
        points = [touch.preciseLocation(in: self)]
        erased = []
        if strokeTool == .eraser { erase(at: points[0]) } else { updateDraft() }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let activeTouch, touches.contains(activeTouch) else { return }
        let samples = event?.coalescedTouches(for: activeTouch) ?? [activeTouch]
        for sample in samples {
            let location = sample.preciseLocation(in: self)
            switch strokeTool {
            case .pen, .highlight: points.append(location)
            case .line, .arrow, .circle, .rect: points = [points[0], location]
            case .pin, .label: points = [points[0], location]
            case .eraser: erase(at: location)
            }
        }
        updateDraft()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let activeTouch, touches.contains(activeTouch) else { return }
        let location = activeTouch.preciseLocation(in: self)
        defer { cancelDraft() }
        switch strokeTool {
        case .pen, .highlight:
            points.append(location)
            let thinned = AnnotationGeometry.thinned(points.map(normalized))
            onAdd?(element(kind: strokeTool == .pen ? .pen : .highlight, points: thinned))
        case .line, .arrow, .circle, .rect:
            let start = normalized(points[0])
            let end = normalized(location)
            // A tap without a drag draws nothing.
            guard hypot(start.x - end.x, start.y - end.y) >= AnnotationGeometry.minimumShapeLength else { return }
            let kind = AnnotationElementKind(rawValue: strokeTool.rawValue) ?? .line
            onAdd?(element(kind: kind, points: [start, end]))
        case .pin:
            onAdd?(element(kind: .pin, points: [normalized(location)]))
        case .label:
            onLabel?(normalized(location))
        case .eraser:
            erase(at: location)
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        cancelDraft()
    }

    private func element(kind: AnnotationElementKind, points: [NormalizedPoint]) -> AnnotationElement {
        switch kind {
        case .highlight:
            AnnotationElement(
                kind: kind, points: points, color: style.highlightColor, width: AnnotationGeometry.highlightWidth)
        case .pin, .label:
            AnnotationElement(kind: kind, points: points, color: style.color)
        default:
            AnnotationElement(kind: kind, points: points, color: style.color, width: style.width)
        }
    }

    private func cancelDraft() {
        activeTouch = nil
        points.removeAll(keepingCapacity: true)
        for layer in draftLayer.sublayers ?? [] { layer.removeFromSuperlayer() }
    }

    private func updateDraft() {
        for layer in draftLayer.sublayers ?? [] { layer.removeFromSuperlayer() }
        guard points.count > 0 else { return }
        let normalizedPoints: [NormalizedPoint]
        let kind: AnnotationElementKind
        switch strokeTool {
        case .pen, .highlight:
            kind = strokeTool == .pen ? .pen : .highlight
            normalizedPoints = points.map(normalized)
        case .line, .arrow, .circle, .rect:
            kind = AnnotationElementKind(rawValue: strokeTool.rawValue) ?? .line
            normalizedPoints = points.map(normalized)
        case .pin, .label, .eraser:
            return
        }
        guard points.count > 1 || kind == .pen || kind == .highlight,
            let draft = makeLayer(for: element(kind: kind, points: normalizedPoints), draft: true)
        else { return }
        draftLayer.addSublayer(draft)
    }

    private func erase(at location: CGPoint) {
        let slop = 10 / max(zoomScale, 0.1)
        // The newest element under the touch goes first.
        for record in records.reversed() where !erased.contains(record.id) {
            let hit = AnnotationGeometry.hits(
                record.element, at: (Double(location.x), Double(location.y)), pageWidth: Double(pageSize.width),
                pageHeight: Double(pageSize.height), slop: Double(slop), viewQuarterTurns: viewQuarterTurns)
            if hit {
                erased.insert(record.id)
                onErase?(record)
                return
            }
        }
    }
}
