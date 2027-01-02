import Foundation

@testable import SimPlateCore

/// Reads the shared contract files in place (`contracts/schemas`, `contracts/golden`). The same files drive the TypeScript and
/// .NET suites. Set SIMPLATE_CONTRACTS_DIR to read another checkout.
enum BridgeTestContracts {
    static let repositoryRoot: URL = {
        var url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while url.path != "/" {
            if FileManager.default.fileExists(atPath: url.appendingPathComponent("contracts/golden").path) {
                return url
            }
            url.deleteLastPathComponent()
        }
        fatalError("contracts/golden not found above \(#filePath)")
    }()

    static let directory: URL =
        ProcessInfo.processInfo.environment["SIMPLATE_CONTRACTS_DIR"].map { URL(fileURLWithPath: $0) }
        ?? repositoryRoot.appendingPathComponent("contracts")

    static let validator: ContractValidator = {
        do { return try ContractValidator(directory: directory.appendingPathComponent("schemas")) } catch {
            fatalError("\(error)")
        }
    }()

    /// File names in `contracts/golden/<schema>/<kind>`, sorted. `kind` is `valid` or `invalid`.
    static func files(_ schema: String, _ kind: String) -> [String] {
        let folder = directory.appendingPathComponent("golden/\(schema)/\(kind)")
        return ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).filter {
            $0.hasSuffix(".json")
        }
        .sorted()
    }

    static func golden(_ schema: String, _ kind: String, _ file: String) throws -> Data {
        try Data(contentsOf: directory.appendingPathComponent("golden/\(schema)/\(kind)/\(file)"))
    }

    /// Validates a document against `contracts/schemas/<schema>.schema.json`.
    static func isValid(_ schema: String, _ data: Data) throws -> Bool {
        let document = try JSONValue.parse(data)
        return try validator.validate(schemaId: "https://simplate.app/contracts/\(schema).schema.json", document)
            .isValid
    }
}

/// A monotonic clock a test moves by hand.
final class BridgeTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private let start = ContinuousClock.now
    private var elapsed: Duration = .zero

    func now() -> ContinuousClock.Instant { lock.withLock { start.advanced(by: elapsed) } }

    func advance(_ duration: Duration) { lock.withLock { elapsed += duration } }
}
