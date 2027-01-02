import Foundation

/// A synthetic plate for tests and the rendered review. It is drawn upright in display space and then
/// placed on a page with any `/Rotate`, so the same normalized points describe the same spot on the
/// upright page for every rotation. Its coordinates are invented and lie in open ocean.
enum ReviewPlate {
    /// Upright page size in points. Pages rotated by 90 or 270 store it as 595 x 842.
    static let displayWidth = 842.0
    static let displayHeight = 595.0

    /// Normalized position on the upright page, x to the right and y down.
    struct Spot {
        let label: String
        let x: Double
        let y: Double
    }

    static let references = [
        Spot(label: "1", x: 0.08, y: 0.15), Spot(label: "2", x: 0.62, y: 0.15),
        Spot(label: "3", x: 0.62, y: 0.85), Spot(label: "4", x: 0.08, y: 0.85),
    ]
    static let check = Spot(label: "C", x: 0.35, y: 0.50)

    /// The plan-view outline: everything left of the inset and profile boxes.
    static let outline = [(x: 0.05, y: 0.10), (x: 0.66, y: 0.10), (x: 0.66, y: 0.90), (x: 0.05, y: 0.90)]

    /// A position on the drawn runway strip, inside the outline and away from every calibration point.
    static let previewSpot = Spot(label: "P", x: 0.24, y: 0.58)
    /// A position over the inset box, outside the outline.
    static let insetSpot = Spot(label: "I", x: 0.82, y: 0.28)

    /// Where a plate's invented coordinates lie. Both frames are exact affine maps.
    enum Frame {
        /// Open ocean, far from any simulator start.
        case ocean
        /// Around 33.95 S 151.18 E, where the fake simulator adapter of the SimBridge host tests flies. It lets the
        /// end-to-end check put the aircraft on the plate. The plate is still synthetic and not for navigation.
        case sydney
    }

    /// Latitude and longitude in decimal degrees for a normalized position.
    static func coordinate(x: Double, y: Double, frame: Frame = .ocean) -> (latitude: Double, longitude: Double) {
        switch frame {
        case .ocean: (-50.0 - 0.10 * y, 120.0 + 0.14 * x)
        case .sydney: (-33.80 - 0.30 * y, 151.10 + 0.20 * x)
        }
    }

    static func coordinate(_ spot: Spot, frame: Frame = .ocean) -> (latitude: Double, longitude: Double) {
        coordinate(x: spot.x, y: spot.y, frame: frame)
    }

    /// Four decimals, which are exact for every spot above.
    static func decimal(_ value: Double) -> String {
        String(format: "%.4f", value)
    }

    static func pdf(rotate: Int, title: String, frame: Frame = .ocean) -> Data {
        let portrait = rotate % 180 != 0
        let width = Int(portrait ? displayHeight : displayWidth)
        let height = Int(portrait ? displayWidth : displayHeight)
        return SyntheticPDF.build(
            pages: [
                SyntheticPDF.Page(
                    mediaWidth: width, mediaHeight: height, rotate: rotate,
                    content: matrix(rotate: rotate, mediaWidth: Double(width), mediaHeight: Double(height))
                        + content(rotation: rotate, frame: frame))
            ],
            title: title
        )
    }

    /// Maps the upright drawing space (origin lower left, y up) onto the stored page for a given `/Rotate`.
    private static func matrix(rotate: Int, mediaWidth w: Double, mediaHeight h: Double) -> String {
        switch rotate {
        case 90: "0 1 -1 0 \(w) 0 cm\n"
        case 180: "-1 0 0 -1 \(w) \(h) cm\n"
        case 270: "0 -1 1 0 0 \(h) cm\n"
        default: ""
        }
    }

    private static func point(_ x: Double, _ y: Double) -> (x: Double, y: Double) {
        (x * displayWidth, (1 - y) * displayHeight)
    }

    private static func content(rotation: Int, frame: Frame) -> String {
        var ops: [String] = []
        func rect(_ x0: Double, _ y0: Double, _ x1: Double, _ y1: Double) -> String {
            let a = point(x0, y0)
            let b = point(x1, y1)
            return "\(a.x) \(b.y) \(b.x - a.x) \(a.y - b.y) re S"
        }
        func text(_ string: String, x: Double, y: Double, size: Int, bold: Bool = false) -> String {
            "BT /\(bold ? "F2" : "F1") \(size) Tf \(x) \(y) Td (\(string)) Tj ET"
        }

        ops.append("0.5 w 0 G 20 20 \(displayWidth - 40) \(displayHeight - 40) re S")
        ops.append(text("SYNTHETIC PLATE", x: 36, y: 556, size: 16, bold: true))
        ops.append(text("\(SyntheticPDF.label). Page rotation \(rotation).", x: 36, y: 543, size: 8))

        // Grid over the plan view.
        ops.append("0.85 G 0.4 w")
        for step in 1..<10 {
            let fraction = Double(step) / 10
            let x = 0.05 + (0.66 - 0.05) * fraction
            let y = 0.10 + (0.90 - 0.10) * fraction
            let top = point(x, 0.10)
            let bottom = point(x, 0.90)
            ops.append("\(top.x) \(top.y) m \(bottom.x) \(bottom.y) l S")
            let left = point(0.05, y)
            let right = point(0.66, y)
            ops.append("\(left.x) \(left.y) m \(right.x) \(right.y) l S")
        }
        ops.append("0 G 1.2 w")
        ops.append(rect(0.05, 0.10, 0.66, 0.90))

        // A runway-like strip so orientation reads at a glance.
        let a = point(0.18, 0.62)
        let b = point(0.55, 0.38)
        ops.append("6 w \(a.x) \(a.y) m \(b.x) \(b.y) l S 1 w")
        let label = point(0.36, 0.56)
        ops.append(text("SYN RWY", x: label.x, y: label.y, size: 9, bold: true))

        // North arrow at the top right of the plan view.
        let tip = point(0.62, 0.20)
        let base = point(0.62, 0.28)
        ops.append("1.5 w \(base.x) \(base.y) m \(tip.x) \(tip.y) l S")
        ops.append("\(tip.x) \(tip.y) m \(tip.x - 5) \(tip.y - 9) l \(tip.x + 5) \(tip.y - 9) l f")
        ops.append(text("N", x: tip.x - 3, y: tip.y + 5, size: 10, bold: true))

        // Inset and profile boxes sit outside the plan-view outline.
        ops.append("0 G 1 w")
        ops.append(rect(0.70, 0.10, 0.95, 0.45))
        ops.append(rect(0.70, 0.55, 0.95, 0.90))
        let insetLabel = point(0.715, 0.15)
        let profileLabel = point(0.715, 0.60)
        ops.append(text("INSET - NOT TO SCALE", x: insetLabel.x, y: insetLabel.y, size: 9, bold: true))
        ops.append(text("PROFILE VIEW", x: profileLabel.x, y: profileLabel.y, size: 9, bold: true))
        let slope = point(0.72, 0.85)
        let slopeEnd = point(0.93, 0.66)
        ops.append("\(slope.x) \(slope.y) m \(slopeEnd.x) \(slopeEnd.y) l S")

        // Reference and check points with their coordinates.
        for spot in references + [check] {
            let center = point(spot.x, spot.y)
            let (latitude, longitude) = coordinate(spot, frame: frame)
            ops.append("0.1 0.3 0.7 RG 1.2 w")
            ops.append("\(center.x - 8) \(center.y) m \(center.x + 8) \(center.y) l S")
            ops.append("\(center.x) \(center.y - 8) m \(center.x) \(center.y + 8) l S")
            ops.append("\(center.x - 4) \(center.y - 4) 8 8 re S")
            ops.append(
                text(
                    "\(spot.label)  \(decimal(latitude)), \(decimal(longitude))",
                    x: center.x + 10, y: center.y - 14, size: 8))
        }
        return ops.joined(separator: "\n")
    }
}
