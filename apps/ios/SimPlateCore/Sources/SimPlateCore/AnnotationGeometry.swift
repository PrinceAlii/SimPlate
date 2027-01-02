import Foundation

// Drawing rules shared by the iOS markup layer and its tests. They follow apps/web/src/annotations/geometry.ts.
// Points are stored normalized to the upright page surface (0 to 1, origin at the top left). The functions here
// work in that surface's own units, which are PDF points, so an element looks the same on every device and at
// every zoom. The reader's zoom and rotation are transforms above the surface.

public enum AnnotationGeometry {
    /// Default stroke width in PDF points, by element kind.
    public static let penWidth = 2.0
    public static let highlightWidth = 14.0
    public static let shapeWidth = 2.0
    /// Label text size and pin radius in PDF points.
    public static let labelSize = 14.0
    public static let pinRadius = 7.0
    /// A drag shorter than this (in normalized units) draws no two-point shape.
    public static let minimumShapeLength = 0.004

    /// Width of the element in PDF points.
    public static func strokeWidth(of element: AnnotationElement) -> Double {
        if let width = element.width { return width }
        switch element.kind {
        case .highlight: return highlightWidth
        case .pen: return penWidth
        default: return shapeWidth
        }
    }

    /// Drops points closer than `minimum` (normalized units) to the previous kept point, so a long stroke stays
    /// small. The last point is always kept.
    public static func thinned(_ points: [NormalizedPoint], minimum: Double = 0.0015) -> [NormalizedPoint] {
        var kept: [NormalizedPoint] = []
        for point in points {
            if let last = kept.last, hypot(point.x - last.x, point.y - last.y) < minimum { continue }
            kept.append(point)
        }
        if let final = points.last, let end = kept.last, end != final { kept.append(final) }
        return kept
    }

    /// Radius of a circle element in PDF points: the first point is the centre and the second is on the edge.
    public static func circleRadius(
        center: NormalizedPoint, edge: NormalizedPoint, pageWidth: Double, pageHeight: Double
    )
        -> Double
    {
        hypot((edge.x - center.x) * pageWidth, (edge.y - center.y) * pageHeight)
    }

    /// The two end strokes of an arrow head, as surface points. `size` is the length of each stroke.
    public static func arrowHead(from: (x: Double, y: Double), to: (x: Double, y: Double), size: Double)
        -> (left: (x: Double, y: Double), right: (x: Double, y: Double))
    {
        let angle = atan2(to.y - from.y, to.x - from.x)
        let spread = Double.pi / 7
        return (
            (to.x - size * cos(angle - spread), to.y - size * sin(angle - spread)),
            (to.x - size * cos(angle + spread), to.y - size * sin(angle + spread))
        )
    }

    /// The length of an arrow head stroke for an element width.
    public static func arrowHeadSize(forWidth width: Double) -> Double {
        max(10, width * 4)
    }

    /// Whether a touch at `at` (surface points) reaches the element. `slop` is extra reach in surface points.
    /// `viewQuarterTurns` is the reader's clockwise rotation: a label is drawn upright on screen, so its box
    /// turns with the view in surface space.
    public static func hits(
        _ element: AnnotationElement,
        at: (x: Double, y: Double),
        pageWidth: Double,
        pageHeight: Double,
        slop: Double = 6,
        viewQuarterTurns: Int = 0
    ) -> Bool {
        let points = (element.points ?? []).map { (x: $0.x * pageWidth, y: $0.y * pageHeight) }
        guard let first = points.first else { return false }
        let reach = strokeWidth(of: element) / 2 + slop
        switch element.kind {
        case .pen, .highlight:
            if points.count == 1 { return distance(at, first) <= reach }
            return (1..<points.count).contains { distanceToSegment(at, points[$0 - 1], points[$0]) <= reach }
        case .line, .arrow:
            guard points.count > 1 else { return false }
            return distanceToSegment(at, first, points[1]) <= reach
        case .rect:
            guard points.count > 1 else { return false }
            let second = points[1]
            let corners = [first, (x: second.x, y: first.y), second, (x: first.x, y: second.y)]
            return corners.indices.contains { distanceToSegment(at, corners[$0], corners[($0 + 1) % 4]) <= reach }
        case .circle:
            guard let center = element.points?.first, let edge = element.points?.dropFirst().first else { return false }
            let radius = circleRadius(center: center, edge: edge, pageWidth: pageWidth, pageHeight: pageHeight)
            return abs(distance(at, first) - radius) <= reach
        case .pin:
            return distance(at, first) <= pinRadius + slop
        case .label:
            let size = labelSize
            let width = max(size, Double((element.text ?? "").unicodeScalars.count) * size * 0.6)
            // Turn the touch into the screen's orientation around the anchor, where the box is axis aligned.
            let dx = at.x - first.x
            let dy = at.y - first.y
            let (x, y): (Double, Double)
            switch ((viewQuarterTurns % 4) + 4) % 4 {
            case 1: (x, y) = (-dy, dx)
            case 2: (x, y) = (-dx, -dy)
            case 3: (x, y) = (dy, -dx)
            default: (x, y) = (dx, dy)
            }
            return x >= -slop && x <= width + slop && y >= -size - slop && y <= slop
        }
    }

    private static func distance(_ a: (x: Double, y: Double), _ b: (x: Double, y: Double)) -> Double {
        hypot(a.x - b.x, a.y - b.y)
    }

    private static func distanceToSegment(
        _ p: (x: Double, y: Double), _ a: (x: Double, y: Double), _ b: (x: Double, y: Double)
    )
        -> Double
    {
        let dx = b.x - a.x
        let dy = b.y - a.y
        let lengthSquared = dx * dx + dy * dy
        if lengthSquared == 0 { return distance(p, a) }
        let t = min(1, max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared))
        return distance(p, (a.x + t * dx, a.y + t * dy))
    }
}
