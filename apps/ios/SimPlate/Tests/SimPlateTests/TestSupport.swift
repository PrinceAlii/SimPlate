import CryptoKit
import Foundation
import SimPlateCore

@testable import SimPlate

func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

/// A scratch directory with a store root and a folder standing in for Files. Removed on `remove()`.
struct Sandbox {
    let root: URL
    var storeRoot: URL { root.appendingPathComponent("Library", isDirectory: true) }
    var filesFolder: URL { root.appendingPathComponent("Files", isDirectory: true) }

    init() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("SimPlateTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: filesFolder, withIntermediateDirectories: true)
    }

    func makeStore() -> ChartLibraryStore {
        ChartLibraryStore(rootDirectory: storeRoot)
    }

    /// A store with its own folder, so it starts from an empty library.
    func makeStore(folder: String) -> ChartLibraryStore {
        ChartLibraryStore(rootDirectory: root.appendingPathComponent(folder, isDirectory: true))
    }

    /// Writes `data` as a file a pilot could pick in Files.
    func file(named name: String, _ data: Data) throws -> URL {
        let url = filesFolder.appendingPathComponent(name, isDirectory: false)
        try data.write(to: url)
        return url
    }

    func remove() {
        try? FileManager.default.removeItem(at: root)
    }
}

/// Saved calibration inputs for `ReviewPlate`, in normalized upright-page coordinates.
enum ReviewCalibration {
    static func control(_ spot: ReviewPlate.Spot, frame: ReviewPlate.Frame = .ocean) -> CalibrationControlPoint {
        let coordinate = ReviewPlate.coordinate(spot, frame: frame)
        return CalibrationControlPoint(
            page: CalibrationPagePoint(x: spot.x, y: spot.y),
            coordinate: CalibrationGeoPoint(latitude: coordinate.latitude, longitude: coordinate.longitude)
        )
    }

    /// Limits here are test settings, not product thresholds.
    static func inputs(
        sha: String, edition: String = "SYN-1", page: Int = 1, savedAt: Date = Date(),
        frame: ReviewPlate.Frame = .ocean
    ) -> ChartCalibrationInputs {
        ChartCalibrationInputs(
            binding: CalibrationDocumentBinding(assetSHA256: sha, edition: edition, page: page),
            kind: .affine,
            chartClass: "synthetic plate",
            policy: CalibrationAcceptancePolicy(maximumResidualMeters: 50, minimumReferencePageSpan: 0.3),
            referencePoints: ReviewPlate.references.map { control($0, frame: frame) },
            checkPoints: [control(ReviewPlate.check, frame: frame)],
            validRegion: ReviewPlate.outline.map { CalibrationPagePoint(x: $0.x, y: $0.y) },
            regionApprovedAt: savedAt,
            savedAt: savedAt
        )
    }
}

/// Files from the repository that the shared tests read in place, as the SimPlateCore tests do.
enum RepoFiles {
    private static let root: URL = {
        var url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while url.path != "/" {
            if FileManager.default.fileExists(atPath: url.appendingPathComponent("packages/importers/fixtures").path) {
                return url
            }
            url.deleteLastPathComponent()
        }
        fatalError("repository root not found above \(#filePath)")
    }()

    static func importerFixture(_ name: String) -> String {
        let url = root.appendingPathComponent("packages/importers/fixtures/\(name)")
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { fatalError("cannot read \(name)") }
        return text
    }

    private static let validator: ContractValidator = {
        do {
            return try ContractValidator(directory: root.appendingPathComponent("contracts/schemas"))
        } catch {
            fatalError("\(error)")
        }
    }()

    static func validate(_ name: SchemaName, _ value: some Encodable) throws -> ValidationResult {
        try validator.validate(name, data: JSONEncoder().encode(value))
    }
}
