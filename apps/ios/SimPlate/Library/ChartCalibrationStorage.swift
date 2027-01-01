import CryptoKit
import Foundation
import PDFKit
import SimPlateCore

enum ChartCalibrationError: Error, Equatable {
    /// The catalog has no recorded SHA-256 for this file, so its bytes can't be verified.
    case fileIdentityUnavailable
    /// The stored bytes no longer match the recorded SHA-256.
    case fileChanged
    case pageUnavailable
    case unsupportedPage(CalibrationPageGeometryError)
    case invalid(CalibrationError)
    case regionNotApproved
    case unsupportedVersion
}

/// Calibration storage problems that the user can recover from.
enum ChartCalibrationStorageError: Error, Equatable {
    /// The calibration file exists but can't be read or decoded. Saving a calibration keeps the old
    /// file as a backup and writes a new one.
    case inputsUnreadable
}

/// The exact bytes whose SHA-256 matched the catalog record, held in memory and independent of the
/// file on disk. Render from `data`, not from the file, so the pages a pilot marks are the pages
/// that were verified.
struct VerifiedChartFile: Sendable {
    let data: Data
    let sha256: String
}

struct ChartCalibrationSummary: Identifiable, Equatable, Sendable {
    enum Reason: Equatable, Sendable {
        case fileChanged
        case fitFailed
        case regionNotApproved
        case unsupportedVersion
    }

    enum State: Equatable, Sendable {
        case valid(worstResidualMeters: Double, limitMeters: Double)
        case needsReview(Reason)
    }

    let id: String
    let page: Int
    let edition: String
    let chartClass: String
    let state: State
}

enum ChartCalibrationPageGate {
    /// Returns the crop-rect geometry the reader draws, or throws for pages that aren't supported.
    /// Pages with an intrinsic `/Rotate` are refused. Quartz may apply that rotation when it draws the
    /// page into the reader's crop-box-sized destination, which would put drawing and points in a
    /// different space from legacy ink. Refusing rotation keeps ink and point geometry aligned.
    static func geometry(for document: PDFDocument, pageNumber: Int) throws -> CalibrationPageGeometry {
        guard !document.isLocked,
              pageNumber >= 1, pageNumber <= document.pageCount,
              let page = document.page(at: pageNumber - 1) else {
            throw ChartCalibrationError.pageUnavailable
        }
        let bounds = page.bounds(for: .cropBox)
        do {
            return try CalibrationPageGeometry(
                cropWidth: bounds.width,
                cropHeight: bounds.height,
                intrinsicRotationDegrees: page.rotation
            )
        } catch let error as CalibrationPageGeometryError {
            throw ChartCalibrationError.unsupportedPage(error)
        }
    }
}

/// Calibration inputs for one chart, kept in their own file beside the catalog. The PDF and catalog
/// are never written by this type.
struct ChartCalibrationFile {
    private struct Envelope: Codable {
        static let currentVersion = 1
        var version = currentVersion
        var calibrations: [ChartCalibrationInputs]
    }

    enum Contents: Equatable {
        case none
        case records([ChartCalibrationInputs])
        case unreadable
    }

    let url: URL
    let fileManager: FileManager

    func load() -> Contents {
        guard fileManager.fileExists(atPath: url.path) else { return .none }
        guard let data = try? Data(contentsOf: url),
              let envelope = try? Self.decoder.decode(Envelope.self, from: data),
              envelope.version == Envelope.currentVersion else { return .unreadable }
        return .records(envelope.calibrations)
    }

    /// Keeps an unreadable file beside the new one before replacing it.
    func save(_ records: [ChartCalibrationInputs]) throws {
        try fileManager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if load() == .unreadable, fileManager.fileExists(atPath: url.path) {
            let backup = url.deletingPathExtension().appendingPathExtension("unreadable.json")
            try? fileManager.removeItem(at: backup)
            try fileManager.copyItem(at: url, to: backup)
        }
        let data = try Self.encoder.encode(Envelope(calibrations: records))
        try data.write(to: url, options: .atomic)
    }

    private static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }

    private static var decoder: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}

enum ChartCalibrationSupport {
    static func sha256Hex(of data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func isSHA256Hex(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48 ... 57).contains($0) || (97 ... 102).contains($0) }
    }

    /// Re-fits every stored input set against the verified file identity.
    static func summaries(
        for records: [ChartCalibrationInputs],
        verifiedSHA256: String?
    ) -> [ChartCalibrationSummary] {
        records.map { inputs in
            let state: ChartCalibrationSummary.State
            if verifiedSHA256 != inputs.binding.assetSHA256 {
                state = .needsReview(.fileChanged)
            } else {
                do {
                    let calibration = try inputs.validated()
                    state = .valid(
                        worstResidualMeters: calibration.worstResidualMeters,
                        limitMeters: calibration.maximumResidualMeters
                    )
                } catch ChartCalibrationInputsError.regionNotApproved {
                    state = .needsReview(.regionNotApproved)
                } catch ChartCalibrationInputsError.unsupportedSchemaVersion {
                    state = .needsReview(.unsupportedVersion)
                } catch {
                    state = .needsReview(.fitFailed)
                }
            }
            return ChartCalibrationSummary(
                id: inputs.scopeKey,
                page: inputs.binding.page,
                edition: inputs.binding.edition,
                chartClass: inputs.chartClass,
                state: state
            )
        }
        .sorted { ($0.page, $0.edition) < ($1.page, $1.edition) }
    }
}
