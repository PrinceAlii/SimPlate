import Foundation

@testable import SimPlateCore

/// Reads the shared golden vectors in `contracts/testdata` in place. The same files drive the
/// TypeScript tests in packages/domain-ts. Set SIMPLATE_CONTRACTS_DIR to read another checkout.
enum DomainVectors {
    static let contractsDirectory: URL = {
        if let override = ProcessInfo.processInfo.environment["SIMPLATE_CONTRACTS_DIR"] {
            return URL(fileURLWithPath: override)
        }
        var url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while url.path != "/" {
            let candidate = url.appendingPathComponent("contracts")
            if FileManager.default.fileExists(atPath: candidate.appendingPathComponent("testdata").path) {
                return candidate
            }
            url.deleteLastPathComponent()
        }
        fatalError("contracts/testdata not found above \(#filePath)")
    }()

    static func data(_ relativePath: String) -> Data {
        do {
            return try Data(contentsOf: contractsDirectory.appendingPathComponent(relativePath))
        } catch {
            fatalError("cannot read \(relativePath): \(error)")
        }
    }

    static func load<T: Decodable>(_ type: T.Type, _ relativePath: String) -> T {
        do {
            return try JSONDecoder().decode(type, from: data(relativePath))
        } catch {
            fatalError("cannot decode \(relativePath): \(error)")
        }
    }

    static let validator: ContractValidator = {
        do {
            return try ContractValidator(directory: contractsDirectory.appendingPathComponent("schemas"))
        } catch {
            fatalError("\(error)")
        }
    }()

    /// Parses a JSON literal.
    static func json(_ text: String) -> JSONValue {
        do {
            return try JSONValue.parse(Data(text.utf8))
        } catch {
            fatalError("bad JSON literal: \(text)")
        }
    }

    /// A Foundation object for `JSONSerialization`.
    static func foundationObject(_ value: JSONValue) -> Any {
        switch value {
        case .null: return NSNull()
        case .bool(let flag): return flag
        case .number(let number): return number
        case .string(let text): return text
        case .array(let items): return items.map(foundationObject)
        case .object(let fields): return fields.mapValues(foundationObject)
        }
    }

    static func validate(_ name: SchemaName, _ value: some Encodable) throws -> ValidationResult {
        try validator.validate(name, data: JSONEncoder().encode(value))
    }
}
