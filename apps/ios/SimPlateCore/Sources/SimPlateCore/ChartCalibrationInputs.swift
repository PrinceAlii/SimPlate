import Foundation

public enum ChartCalibrationInputsError: Error, Equatable, Sendable {
    case unsupportedSchemaVersion
    case regionNotApproved
}

/// Everything a pilot entered for one calibrated page. It is stored apart from the PDF and
/// re-fitted through `ManualChartCalibration` whenever it is loaded, so a stored matrix is never trusted.
public struct ChartCalibrationInputs: Codable, Equatable, Sendable {
    public static let currentSchemaVersion = 1

    public let schemaVersion: Int
    public let binding: CalibrationDocumentBinding
    public let kind: CalibrationTransformKind
    public let chartClass: String
    /// Limits are entered by the pilot or a test configuration. The app ships no defaults.
    public let policy: CalibrationAcceptancePolicy
    public let referencePoints: [CalibrationControlPoint]
    public let checkPoints: [CalibrationControlPoint]
    /// Plan-view polygon in normalized page coordinates. Insets and profiles lie outside it.
    public let validRegion: [CalibrationPagePoint]
    /// Set only when the pilot deliberately approves the outline.
    public let regionApprovedAt: Date?
    public let savedAt: Date

    public init(
        binding: CalibrationDocumentBinding,
        kind: CalibrationTransformKind,
        chartClass: String,
        policy: CalibrationAcceptancePolicy,
        referencePoints: [CalibrationControlPoint],
        checkPoints: [CalibrationControlPoint],
        validRegion: [CalibrationPagePoint],
        regionApprovedAt: Date?,
        savedAt: Date
    ) {
        self.schemaVersion = Self.currentSchemaVersion
        self.binding = binding
        self.kind = kind
        self.chartClass = chartClass
        self.policy = policy
        self.referencePoints = referencePoints
        self.checkPoints = checkPoints
        self.validRegion = validRegion
        self.regionApprovedAt = regionApprovedAt
        self.savedAt = savedAt
    }

    /// One stored calibration per document revision, page and frame. The edition label is part of the
    /// binding but cannot distinguish two calibrations of the same bytes.
    public var scopeKey: String {
        "\(binding.assetSHA256)|\(binding.page)|\(binding.frame ?? "")"
    }

    public func validated() throws -> ValidatedChartCalibration {
        guard schemaVersion == Self.currentSchemaVersion else {
            throw ChartCalibrationInputsError.unsupportedSchemaVersion
        }
        guard regionApprovedAt != nil else { throw ChartCalibrationInputsError.regionNotApproved }
        return try ManualChartCalibration.fit(
            request: CalibrationFitRequest(
                binding: binding,
                kind: kind,
                referencePoints: referencePoints,
                checkPoints: checkPoints,
                validRegion: validRegion,
                chartClass: chartClass,
                policy: policy
            ))
    }
}

/// Strict parsing for typed coordinates and limits. Returns nil instead of guessing.
public enum CalibrationNumberParser {
    public static func latitude(_ text: String) -> Double? {
        decimal(text).flatMap { (-90...90).contains($0) ? $0 : nil }
    }

    public static func longitude(_ text: String) -> Double? {
        decimal(text).flatMap { (-180...180).contains($0) ? $0 : nil }
    }

    public static func positive(_ text: String) -> Double? {
        decimal(text).flatMap { $0 > 0 ? $0 : nil }
    }

    /// Accepts an optional sign, digits and one decimal separator. A lone comma counts as a decimal point.
    public static func decimal(_ text: String) -> Double? {
        var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\u{2212}", with: "-")
        if !value.contains("."), value.filter({ $0 == "," }).count == 1 {
            value = value.replacingOccurrences(of: ",", with: ".")
        }
        var digits = 0
        for (index, character) in value.enumerated() {
            switch character {
            case "0"..."9": digits += 1
            case ".": if value.filter({ $0 == "." }).count > 1 { return nil }
            case "-", "+": if index != 0 { return nil }
            default: return nil
            }
        }
        guard digits > 0, let number = Double(value), number.isFinite else { return nil }
        return number
    }
}
