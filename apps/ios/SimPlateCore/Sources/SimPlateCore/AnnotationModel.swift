import Foundation

// Swift port of the wire types and validation in packages/domain-ts/src/annotation.ts.
// The wire contract is contracts/schemas/annotation.schema.json. The reducer is in
// AnnotationState.swift. Golden sequences: contracts/testdata/annotation.

public enum AnnotationSchema {
    public static let version = "1.0"
    /// Most undo (and redo) entries kept per scope. The oldest entries drop first.
    public static let maxHistory = 100
    /// Longest element text, in Unicode code points.
    public static let maxTextCodePoints = 500
}

public enum AnnotationElementKind: String, Codable, CaseIterable, Sendable {
    case pen
    case highlight
    case line
    case arrow
    case circle
    case rect
    case label
    case pin

    /// Points needed per kind. The contract leaves this open. Clients and tests share these.
    public var pointCount: ClosedRange<Int> {
        switch self {
        case .pen, .highlight: return 1...Int.max
        case .line, .arrow, .circle, .rect: return 2...2
        case .label, .pin: return 1...1
        }
    }
}

/// Drawing tools. Each creates the element of the same name. The eraser tombstones an element.
public enum AnnotationTool: String, CaseIterable, Sendable {
    case pen
    case highlight
    case line
    case arrow
    case circle
    case rect
    case label
    case pin
    case eraser

    /// The element this tool draws. `nil` for the eraser.
    public var elementKind: AnnotationElementKind? { AnnotationElementKind(rawValue: rawValue) }
}

/// A point in normalized page coordinates. Each value is 0 to 1. Encoded as `[x, y]`.
public struct NormalizedPoint: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }

    public init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        x = try container.decode(Double.self)
        y = try container.decode(Double.self)
        guard container.isAtEnd else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "A point has two values.")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.unkeyedContainer()
        try container.encode(x)
        try container.encode(y)
    }
}

public struct AnnotationElement: Codable, Equatable, Sendable {
    public var kind: AnnotationElementKind
    public var points: [NormalizedPoint]?
    public var text: String?
    public var color: String?
    public var width: Double?

    public init(
        kind: AnnotationElementKind,
        points: [NormalizedPoint]? = nil,
        text: String? = nil,
        color: String? = nil,
        width: Double? = nil
    ) {
        self.kind = kind
        self.points = points
        self.text = text
        self.color = color
        self.width = width
    }
}

/// What an operation is drawn on. Annotations are pinned to this exact document revision.
public struct AnnotationScope: Hashable, Sendable {
    public var flightId: String
    public var assetSha256: String
    public var edition: String
    public var page: Int
    public var frame: String?

    public init(flightId: String, assetSha256: String, edition: String, page: Int, frame: String? = nil) {
        self.flightId = flightId
        self.assetSha256 = assetSha256
        self.edition = edition
        self.page = page
        self.frame = frame
    }

    /// Identifies the scope. A missing frame differs from an empty one.
    var key: ExactKey {
        ExactKey(parts: [flightId, assetSha256, edition, String(page), frame.map { "s" + $0 } ?? "n"])
    }

    public static func == (lhs: AnnotationScope, rhs: AnnotationScope) -> Bool {
        lhs.key == rhs.key
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(key)
    }
}

public enum AnnotationOpKind: String, Codable, Sendable {
    case add
    case remove
    case update
}

/// One annotation operation as it travels between devices.
///
/// `rotation` and `page` are plain integers so that an operation with an unusable value can still be
/// held and reported as `invalid` by the reducer.
public struct AnnotationOp: Codable, Equatable, Sendable {
    public var schemaVersion: String
    public var opId: String
    public var clientOpId: String
    public var deviceId: String
    public var flightId: String
    public var setId: String
    public var assetSha256: String
    public var edition: String
    public var page: Int
    public var frame: String?
    public var crop: [Double]?
    public var rotation: Int
    public var at: String
    public var op: AnnotationOpKind
    public var targetId: String?
    public var element: AnnotationElement?

    public init(
        schemaVersion: String = AnnotationSchema.version,
        opId: String,
        clientOpId: String,
        deviceId: String,
        flightId: String,
        setId: String,
        assetSha256: String,
        edition: String,
        page: Int,
        frame: String? = nil,
        crop: [Double]? = nil,
        rotation: Int = 0,
        at: String,
        op: AnnotationOpKind,
        targetId: String? = nil,
        element: AnnotationElement? = nil
    ) {
        self.schemaVersion = schemaVersion
        self.opId = opId
        self.clientOpId = clientOpId
        self.deviceId = deviceId
        self.flightId = flightId
        self.setId = setId
        self.assetSha256 = assetSha256
        self.edition = edition
        self.page = page
        self.frame = frame
        self.crop = crop
        self.rotation = rotation
        self.at = at
        self.op = op
        self.targetId = targetId
        self.element = element
    }

    /// Builds an operation on `scope`. The caller supplies ids and the time.
    public init(
        scope: AnnotationScope,
        deviceId: String,
        setId: String,
        opId: String,
        clientOpId: String,
        at: String,
        op: AnnotationOpKind,
        rotation: Int = 0,
        crop: [Double]? = nil,
        targetId: String? = nil,
        element: AnnotationElement? = nil
    ) {
        self.init(
            opId: opId,
            clientOpId: clientOpId,
            deviceId: deviceId,
            flightId: scope.flightId,
            setId: setId,
            assetSha256: scope.assetSha256,
            edition: scope.edition,
            page: scope.page,
            frame: scope.frame,
            crop: crop,
            rotation: rotation,
            at: at,
            op: op,
            targetId: targetId,
            element: element
        )
    }

    public var scope: AnnotationScope {
        AnnotationScope(flightId: flightId, assetSha256: assetSha256, edition: edition, page: page, frame: frame)
    }
}

// MARK: - Validation

public enum AnnotationValidation {
    static let rotations: Set<Int> = [0, 90, 180, 270]

    /// `nil` when valid, otherwise a short machine-readable reason.
    public static func validate(_ element: AnnotationElement) -> String? {
        guard let points = element.points else { return "element_points" }
        if !element.kind.pointCount.contains(points.count) { return "element_point_count" }
        if !points.allSatisfy({ isUnit($0.x) && isUnit($0.y) }) { return "element_point_range" }
        if let text = element.text, text.unicodeScalars.count > AnnotationSchema.maxTextCodePoints {
            return "element_text"
        }
        if element.kind == .label, element.text.map(isBlankAsJavaScriptTrims) ?? true { return "element_text" }
        if let color = element.color, !isColor(color) { return "element_color" }
        if let width = element.width, !(width.isFinite && width > 0) { return "element_width" }
        return nil
    }

    /// Checks what the reducer needs. Full schema validation belongs to the boundary that parses the wire.
    public static func validate(_ op: AnnotationOp) -> String? {
        let required: [(String, String)] = [
            ("opId", op.opId), ("clientOpId", op.clientOpId), ("deviceId", op.deviceId), ("flightId", op.flightId),
            ("setId", op.setId), ("assetSha256", op.assetSha256), ("edition", op.edition), ("at", op.at),
        ]
        for (name, value) in required where value.isEmpty { return "missing_\(name)" }
        if op.page < 1 { return "page" }
        if !rotations.contains(op.rotation) { return "rotation" }
        if let crop = op.crop, !(crop.count == 4 && crop.allSatisfy(\.isFinite)) { return "crop" }
        if op.op != .add && (op.targetId?.isEmpty ?? true) { return "missing_targetId" }
        if op.op != .remove {
            guard let element = op.element else { return "element_not_object" }
            return validate(element)
        }
        return nil
    }

    private static func isUnit(_ value: Double) -> Bool {
        value.isFinite && value >= 0 && value <= 1
    }

    /// `#RRGGBB`, with either case of hex digit.
    private static func isColor(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        return bytes.count == 7 && bytes[0] == 0x23
            && bytes.dropFirst().allSatisfy { isASCIIDigit($0) || ($0 | 0x20 >= 0x61 && $0 | 0x20 <= 0x66) }
    }
}
