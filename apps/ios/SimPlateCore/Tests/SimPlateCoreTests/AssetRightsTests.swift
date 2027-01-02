import Foundation
import Testing

@testable import SimPlateCore

private struct RightsFixture: Decodable {
    /// One decision for every action, or a decision per action.
    enum Expected: Decodable {
        case all(String)
        case perAction([String: String])

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let text = try? container.decode(String.self) {
                self = .all(text)
            } else {
                self = .perAction(try container.decode([String: String].self))
            }
        }

        func decision(for action: RightsAction) -> String {
            switch self {
            case .all(let text): return text
            case .perAction(let byAction): return byAction[action.rawValue] ?? "missing"
            }
        }
    }

    struct Vector: Decodable, CustomTestStringConvertible {
        let id: String
        /// `nil` when the key is absent or null. Both mean no asset to the decision.
        let asset: JSONValue?
        let expected: Expected

        var testDescription: String { id }
    }

    struct UnknownActions: Decodable {
        let asset: JSONValue
        let names: [String]
    }

    let vectors: [Vector]
    let unknownActions: UnknownActions

    static let shared = DomainVectors.load(RightsFixture.self, "testdata/rights/rights-vectors.synthetic.json")

    /// "allowed", or the reason an action is denied, in the wording of the vector file.
    static func decision(of result: RightsDecision) -> String {
        switch result {
        case .allowed: return "allowed"
        case .denied(let reason): return reason.rawValue
        }
    }
}

@Suite("Asset rights (golden vectors)")
struct AssetRightsVectorTests {
    @Test("decision", arguments: RightsFixture.shared.vectors)
    fileprivate func decision(_ vector: RightsFixture.Vector) {
        for action in RightsAction.allCases {
            let expected = vector.expected.decision(for: action)
            let result = AssetRights.check(vector.asset, action: action)
            #expect(RightsFixture.decision(of: result) == expected, "\(vector.id) \(action.rawValue)")
            let allowed = AssetRights.canDo(vector.asset, action)
            #expect(allowed == (expected == "allowed"), "\(vector.id) \(action.rawValue)")
        }
    }

    @Test("denies every unknown action name")
    func unknownActions() {
        let fixture = RightsFixture.shared.unknownActions
        #expect(!fixture.names.isEmpty)
        for name in fixture.names {
            let result = AssetRights.check(fixture.asset, action: name)
            #expect(RightsFixture.decision(of: result) == "unknown_action", "\(name)")
            #expect(!AssetRights.canDo(fixture.asset, actionNamed: name), "\(name)")
        }
    }
}

@Suite("Asset rights (VC-CAT-1)")
struct AssetRightsTests {
    private static func record(
        _ values: [RightsAction: String],
        overriding extra: [String: String] = [:]
    ) -> String {
        var fields: [String: String] = [
            "schemaVersion": "\"1.0\"", "sourceRef": "\"fixture:test\"", "reviewedOn": "\"2026-12-30\"",
        ]
        for (action, value) in values { fields[action.rawValue] = "\"\(value)\"" }
        for (name, raw) in extra { fields[name] = raw }
        return "{" + fields.map { "\"\($0.key)\": \($0.value)" }.joined(separator: ",") + "}"
    }

    private static let allAllow = Dictionary(uniqueKeysWithValues: RightsAction.allCases.map { ($0, "allow") })

    private static func asset(_ rights: String) -> JSONValue {
        DomainVectors.json("{\"rights\": \(rights)}")
    }

    @Test("allows exactly the actions marked allow, for every permission combination")
    func everyCombination() {
        let actions = RightsAction.allCases
        #expect(actions.map(\.rawValue) == ["host", "offlineDownload", "transfer", "transform", "export"])
        for mask in 0..<(1 << actions.count) {
            var values: [RightsAction: String] = [:]
            for (bit, action) in actions.enumerated() { values[action] = (mask >> bit) & 1 == 1 ? "allow" : "deny" }
            let subject = Self.asset(Self.record(values))
            for action in actions {
                let allowed = values[action] == "allow"
                #expect(AssetRights.canDo(subject, action) == allowed)
                #expect(AssetRights.check(subject, action: action) == (allowed ? .allowed : .denied(.denied)))
            }
        }
    }

    @Test("denies by default")
    func defaultDeny() {
        let missing: [JSONValue?] = [
            nil, .null, DomainVectors.json("{}"), DomainVectors.json("{\"rights\": null}"),
            DomainVectors.json("{\"rights\": \"allow\"}"), DomainVectors.json("{\"rights\": []}"),
            DomainVectors.json("[]"),
        ]
        for subject in missing {
            for action in RightsAction.allCases {
                #expect(!AssetRights.canDo(subject, action))
                #expect(AssetRights.check(subject, action: action) == .denied(.noRights))
            }
        }
    }

    @Test("denies an unknown action")
    func unknownAction() {
        let subject = Self.asset(Self.record(Self.allAllow))
        for name in ["view", "Host", "", "__proto__", "constructor", "toString", "hasOwnProperty", " host"] {
            #expect(!AssetRights.canDo(subject, actionNamed: name), "\(name)")
            #expect(AssetRights.check(subject, action: name) == .denied(.unknownAction))
        }
        #expect(AssetRights.canDo(subject, actionNamed: "export"))
    }

    @Test("denies an incomplete, unreviewed or malformed record even when the action says allow")
    func incompleteRecords() throws {
        let good = Self.record(Self.allAllow)
        #expect(AssetRights.canDo(Self.asset(good), .export))

        guard case .object(let fields) = DomainVectors.json(good) else { throw Failure.notAnObject }
        for key in fields.keys {
            var copy = fields
            copy[key] = nil
            #expect(!AssetRights.canDo(.object(["rights": .object(copy)]), .host), "missing \(key)")
        }

        let bad: [(name: String, raw: String)] = [
            ("sourceRef", "\"\""), ("sourceRef", "\"   \""), ("sourceRef", "\"\\u00a0\\ufeff\""), ("sourceRef", "7"),
            ("reviewedOn", "\"yesterday\""), ("reviewedOn", "\"2026-12-30T00:00:00Z\""), ("reviewedOn", "null"),
            ("reviewedOn", "\"2026-12-30\\n\""),
        ]
        for (name, raw) in bad {
            let subject = Self.asset(Self.record(Self.allAllow, overriding: [name: raw]))
            #expect(!AssetRights.canDo(subject, .host), "\(name) \(raw)")
        }

        for value in ["\"Allow\"", "\"ALLOW\"", "\"yes\"", "true", "1", "null", "[\"allow\"]", "{\"allow\": true}"] {
            let subject = Self.asset(Self.record(Self.allAllow, overriding: ["export": value]))
            #expect(!AssetRights.canDo(subject, .export), "\(value)")
            #expect(!AssetRights.canDo(subject, .host), "\(value) poisons the record")
        }

        var withoutExport = fields
        withoutExport["export"] = nil
        let incomplete = JSONValue.object(["rights": .object(withoutExport)])
        #expect(AssetRights.check(incomplete, action: .host) == .denied(.invalidRights))
    }

    @Test("denies every action for an unsupported schema major and accepts a newer minor")
    func versions() {
        func check(_ version: String) -> RightsDecision {
            let subject = Self.asset(Self.record(Self.allAllow, overriding: ["schemaVersion": version]))
            return AssetRights.check(subject, action: .host)
        }
        #expect(check("\"1.7\"") == .allowed)
        #expect(check("\"01.0\"") == .allowed)
        for version in ["2.0", "0.9", "10.0", "99999999999999999999.0"] {
            #expect(check("\"\(version)\"") == .denied(.unsupportedSchemaVersion), "\(version)")
        }
        for version in ["\"1\"", "\"v1.0\"", "1", "null", "\"1.0.0\"", "\"1.\"", "\".0\"", "\"1.0\\n\"", "\"١.0\""] {
            #expect(check(version) == .denied(.invalidRights), "\(version)")
        }
    }

    @Test("agrees with every golden rights document")
    func goldenDocuments() throws {
        let root = DomainVectors.contractsDirectory.appendingPathComponent("golden/rights")
        var seen = 0
        for (folder, valid) in [("valid", true), ("invalid", false)] {
            let names = try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent(folder).path)
            for name in names.sorted() where name.hasSuffix(".json") {
                let data = try Data(contentsOf: root.appendingPathComponent(folder).appendingPathComponent(name))
                let document = try JSONValue.parse(data)
                guard case .object(let fields) = document else { throw Failure.notAnObject }
                for action in RightsAction.allCases {
                    let allowed = valid && fields[action.rawValue] == .string("allow")
                    #expect(AssetRights.canDo(.object(["rights": document]), action) == allowed, "\(name) \(action)")
                }
                seen += 1
            }
        }
        #expect(seen >= 4)
    }

    private enum Failure: Error {
        case notAnObject
    }
}
