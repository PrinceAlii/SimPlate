import Foundation
import Testing

@testable import SimPlateCore

/// Locates `contracts/` by walking up from this file, or from SIMPLATE_CONTRACTS_DIR.
/// The golden files are read in place and never copied.
enum Contracts {
    static let dir: URL = {
        if let override = ProcessInfo.processInfo.environment["SIMPLATE_CONTRACTS_DIR"] {
            return URL(fileURLWithPath: override)
        }
        var url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while url.path != "/" {
            let candidate = url.appendingPathComponent("contracts")
            if FileManager.default.fileExists(atPath: candidate.appendingPathComponent("golden").path) {
                return candidate
            }
            url.deleteLastPathComponent()
        }
        fatalError("contracts/golden not found above \(#filePath)")
    }()

    static let validator: ContractValidator = {
        do { return try ContractValidator(directory: dir.appendingPathComponent("schemas")) } catch {
            fatalError("\(error)")
        }
    }()

    static func files(_ schema: ContractName, _ kind: String) -> [String] {
        let d = dir.appendingPathComponent("golden/\(schema.rawValue)/\(kind)")
        return ((try? FileManager.default.contentsOfDirectory(atPath: d.path)) ?? [])
            .filter { $0.hasSuffix(".json") }.sorted()
    }

    static func load(_ schema: ContractName, _ kind: String, _ file: String) throws -> Data {
        try Data(contentsOf: dir.appendingPathComponent("golden/\(schema.rawValue)/\(kind)/\(file)"))
    }

    static func validate(_ schema: ContractName, data: Data) throws -> ValidationResult {
        guard let doc = try? JSONValue.parse(data) else {
            return .invalid(code: .invalidDocument, errors: ["/ is not valid JSON"])
        }
        return try validate(schema, doc)
    }

    static func validate(_ schema: ContractName, _ doc: JSONValue) throws -> ValidationResult {
        try validator.validate(schemaId: "https://simplate.app/contracts/\(schema.rawValue).schema.json", doc)
    }
}

/// A schema the golden suite runs, by file name. It covers the nine `SchemaName` cases and the schemas for
/// the LAN pairing messages, the telemetry socket control message, the file list responses and the provider
/// proxy bodies. Those have no `SchemaName` case, so the suite reaches them by schema id.
struct ContractName: Sendable, Hashable, CustomStringConvertible {
    let rawValue: String
    var description: String { rawValue }

    static let telemetry = ContractName(rawValue: SchemaName.telemetry.rawValue)

    static let all: [ContractName] =
        (SchemaName.allCases.map(\.rawValue)
        + [
            "pair-redeem", "pair-ticket", "pair-collect", "pair-credential",
            "telemetry-control", "folder-list", "folder-entries",
            "provider-weather", "provider-network",
            "auth-email-start", "auth-challenge", "auth-sign-in", "auth-session", "account", "account-link",
            "account-unlink", "account-delete", "sync-push", "sync-push-result", "sync-changes", "sync-flight",
            "sync-flight-list", "sync-plates", "sync-export",
        ]).map { ContractName(rawValue: $0) }
}

struct GoldenCase: Sendable, CustomTestStringConvertible {
    let schema: ContractName
    let kind: String
    let file: String
    var testDescription: String { "\(schema.rawValue)/\(kind)/\(file)" }

    static func all(_ kind: String) -> [GoldenCase] {
        ContractName.all.flatMap { s in Contracts.files(s, kind).map { GoldenCase(schema: s, kind: kind, file: $0) }
        }
    }
}

@Suite("VC-CONTRACT-3 golden documents")
struct GoldenTests {
    @Test("has at least two valid and two invalid examples", arguments: ContractName.all)
    func hasExamples(_ name: ContractName) {
        #expect(Contracts.files(name, "valid").count >= 2)
        #expect(Contracts.files(name, "invalid").count >= 2)
    }

    @Test("golden folders match the schema names")
    func foldersMatchSchemas() throws {
        let folders = try FileManager.default.contentsOfDirectory(
            atPath: Contracts.dir.appendingPathComponent("golden").path
        )
        .filter { !$0.hasPrefix(".") }
        #expect(Set(folders) == Set(ContractName.all.map(\.rawValue)))
    }

    @Test("accepts valid golden documents", arguments: GoldenCase.all("valid"))
    func accepts(_ c: GoldenCase) throws {
        let result = try Contracts.validate(c.schema, data: Contracts.load(c.schema, c.kind, c.file))
        #expect(result == .valid, "\(result)")
    }

    @Test("rejects invalid golden documents", arguments: GoldenCase.all("invalid"))
    func rejects(_ c: GoldenCase) throws {
        let result = try Contracts.validate(c.schema, data: Contracts.load(c.schema, c.kind, c.file))
        guard case .invalid(let code, _) = result else {
            Issue.record("accepted \(c.testDescription)")
            return
        }
        #expect(code == .invalidDocument)
    }

    @Test("reports an unknown major version as unsupported_schema_version", arguments: ContractName.all)
    func unsupportedMajor(_ name: ContractName) throws {
        let first = try #require(Contracts.files(name, "valid").first)
        guard case .object(var doc) = try JSONValue.parse(Contracts.load(name, "valid", first)) else {
            Issue.record("not an object")
            return
        }
        for version in ["2.0", "0.9", "10.1", "99999999999999999999.0"] {
            doc["schemaVersion"] = .string(version)
            let result = try Contracts.validate(name, .object(doc))
            guard case .invalid(let code, _) = result else {
                Issue.record("accepted version \(version)")
                continue
            }
            #expect(code == .unsupportedSchemaVersion, "version \(version)")
        }
    }

    @Test("accepts a higher minor version of the same major", arguments: ContractName.all)
    func higherMinor(_ name: ContractName) throws {
        let first = try #require(Contracts.files(name, "valid").first)
        guard case .object(var doc) = try JSONValue.parse(Contracts.load(name, "valid", first)) else {
            Issue.record("not an object")
            return
        }
        doc["schemaVersion"] = .string("1.7")
        #expect(try Contracts.validate(name, .object(doc)) == .valid)
    }
}

@Suite("Validator behavior outside the golden files")
struct ValidatorTests {
    private func live() throws -> [String: JSONValue] {
        guard case .object(let o) = try JSONValue.parse(Contracts.load(.telemetry, "valid", "live.json")) else {
            return [:]
        }
        return o
    }

    @Test("rejects a document that is not an object")
    func notAnObject() throws {
        #expect(try Contracts.validator.validate(.telemetry, .array([])).isValid == false)
    }

    @Test("rejects bytes that are not JSON")
    func notJSON() throws {
        #expect(try Contracts.validator.validate(.telemetry, data: Data("{".utf8)).isValid == false)
    }

    @Test("accepts a whole number written with a fraction as an integer")
    func integerWithFraction() throws {
        var doc = try live()
        doc["seq"] = .number(10.0)
        #expect(try Contracts.validator.validate(.telemetry, .object(doc)) == .valid)
        doc["seq"] = .number(10.5)
        #expect(try Contracts.validator.validate(.telemetry, .object(doc)).isValid == false)
    }

    @Test("does not treat a boolean as a number")
    func booleanIsNotNumber() throws {
        var doc = try live()
        doc["seq"] = .bool(true)
        #expect(try Contracts.validator.validate(.telemetry, .object(doc)).isValid == false)
    }

    @Test("an anchored pattern does not match before a trailing newline")
    func trailingNewline() throws {
        var doc = try live()
        doc["sessionId"] = .string("sess_0001\n")
        #expect(try Contracts.validator.validate(.telemetry, .object(doc)).isValid == false)
    }

    @Test("rejects an impossible calendar date")
    func impossibleDate() throws {
        var doc = try live()
        doc["bridgeTime"] = .string("2026-02-30T10:00:00Z")
        #expect(try Contracts.validator.validate(.telemetry, .object(doc)).isValid == false)
        doc["bridgeTime"] = .string("2028-02-29T10:00:00+10:00")
        #expect(try Contracts.validator.validate(.telemetry, .object(doc)) == .valid)
    }

    @Test("refuses to load a schema that uses a keyword it does not implement")
    func unknownKeyword() throws {
        let schema = try JSONValue.parse(
            Data(#"{"$id":"https://x.test/a.schema.json","type":"object","patternProperties":{}}"#.utf8))
        #expect(throws: ContractError.unsupportedKeyword("patternProperties", at: "#")) {
            try ContractValidator(schemaDocuments: [schema])
        }
    }

    @Test("refuses to load a schema with an unresolvable reference")
    func unresolvedRef() throws {
        let schema = try JSONValue.parse(
            Data(#"{"$id":"https://x.test/a.schema.json","$ref":"missing.schema.json"}"#.utf8))
        #expect(throws: ContractError.self) { try ContractValidator(schemaDocuments: [schema]) }
    }
}
