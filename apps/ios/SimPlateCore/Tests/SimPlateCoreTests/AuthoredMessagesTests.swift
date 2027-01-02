import Foundation
import Testing

@testable import SimPlateCore

/// Reads the string catalog source and the contract schemas in place (R20.3, VC-UI-1).
enum MessageCatalog {
    static let catalogURL: URL = {
        // Tests/SimPlateCoreTests/<this file> -> package root -> Sources/SimPlateCore/Resources
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SimPlateCore/Resources/Localizable.xcstrings")
    }()

    /// Flat key to English text. Plural variations flatten to `<key>.<category>`.
    static func entries() throws -> [String: String] {
        let data = try Data(contentsOf: catalogURL)
        let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(root["sourceLanguage"] as? String == "en")
        let strings = try #require(root["strings"] as? [String: Any])
        var out: [String: String] = [:]
        for (key, raw) in strings {
            let entry = try #require(raw as? [String: Any], "\(key) is not an object")
            let locs = try #require(entry["localizations"] as? [String: Any], "\(key) has no localizations")
            #expect(Set(locs.keys) == ["en"], "\(key) carries locales other than en")
            let en = try #require(locs["en"] as? [String: Any], "\(key) has no en entry")
            if let unit = en["stringUnit"] as? [String: Any] {
                #expect(unit["state"] as? String == "translated", "\(key) is not marked translated")
                out[key] = unit["value"] as? String ?? ""
            } else if let plural = (en["variations"] as? [String: Any])?["plural"] as? [String: Any] {
                for (category, rawForm) in plural {
                    let unit = (rawForm as? [String: Any])?["stringUnit"] as? [String: Any]
                    #expect(unit?["state"] as? String == "translated", "\(key).\(category) is not marked translated")
                    out["\(key).\(category)"] = unit?["value"] as? String ?? ""
                }
            } else {
                Issue.record("\(key) has neither a stringUnit nor plural variations")
            }
        }
        return out
    }

    // MARK: derived from the schemas

    private static func schema(_ name: String) throws -> [String: Any] {
        let data = try Data(contentsOf: Contracts.dir.appendingPathComponent("schemas/\(name).schema.json"))
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private static func enumValues(_ schemaName: String, _ property: String) throws -> [String] {
        let props = try #require(try schema(schemaName)["properties"] as? [String: Any])
        let prop = try #require(props[property] as? [String: Any])
        let values = try #require(prop["enum"] as? [String])
        #expect(!values.isEmpty)
        return values
    }

    static func schemaErrorCodes() throws -> [String] { try enumValues("errors", "code") }
    static func schemaRemedies() throws -> [String] { try enumValues("errors", "remedy") }

    /// Display states that clients derive and the wire never carries.
    static let derivedTelemetryStates = ["stale", "bridge_unreachable"]

    /// Wire states in telemetry.schema.json. None of them may be a client-derived state.
    static func schemaTelemetryWireStates() throws -> [String] {
        let wire = try enumValues("telemetry", "state")
        for derived in derivedTelemetryStates {
            #expect(!wire.contains(derived), "telemetry.state must not carry \(derived)")
        }
        return wire
    }

    /// Wire states plus the derived `stale` and `bridge_unreachable`.
    static func schemaTelemetryDisplayStates() throws -> [String] {
        try schemaTelemetryWireStates() + derivedTelemetryStates
    }

    /// The exact flattened key set the catalog must hold.
    static func expectedKeys() throws -> [String] {
        var keys =
            try schemaErrorCodes().map { "error.code.\($0)" }
            // The remedy `none` has no label, so it has no catalog key.
            + schemaRemedies().filter { $0 != "none" }.map { "error.remedy.\($0)" }
            + ["error.supportRef"]
        for state in try schemaTelemetryDisplayStates() {
            if state == "stale" {
                keys += ["telemetry.state.stale.one", "telemetry.state.stale.other"]
            } else {
                keys.append("telemetry.state.\(state)")
            }
        }
        return keys.sorted()
    }

    static func kind(ofKey key: String) -> CopyLint.Kind {
        key.hasPrefix("error.code.") ? .message : .label
    }
}

@Suite("Authored messages cover the contract (R20.3)")
struct AuthoredMessagesCoverageTests {
    @Test func errorCodeEnumMatchesSchema() throws {
        #expect(Set(ErrorCode.allCases.map(\.rawValue)) == Set(try MessageCatalog.schemaErrorCodes()))
        #expect(ErrorCode.allCases.count == (try MessageCatalog.schemaErrorCodes()).count)
    }

    @Test func remedyEnumMatchesSchema() throws {
        #expect(Set(Remedy.allCases.map(\.rawValue)) == Set(try MessageCatalog.schemaRemedies()))
        #expect(Remedy.allCases.count == (try MessageCatalog.schemaRemedies()).count)
    }

    @Test func telemetryStatesMatchSchemaPlusStale() throws {
        #expect(Set(TelemetryDisplay.stateNames) == Set(try MessageCatalog.schemaTelemetryDisplayStates()))
        #expect(
            Set(try MessageCatalog.schemaTelemetryDisplayStates())
                == ["live", "paused", "stale", "disconnected", "bridge_unreachable"])
    }

    @Test func derivedStatesAreNeverOnTheWire() throws {
        #expect(Set(try MessageCatalog.schemaTelemetryWireStates()) == ["live", "paused", "disconnected"])
    }

    @Test func catalogHoldsExactlyTheDerivedKeys() throws {
        let actual = try MessageCatalog.entries().keys.sorted()
        let expected = try MessageCatalog.expectedKeys()
        #expect(Set(expected).subtracting(actual).sorted() == [], "keys missing from the catalog")
        #expect(Set(actual).subtracting(expected).sorted() == [], "extra keys in the catalog")
        #expect(actual == expected)
    }

    @Test func everyKeyResolvesThroughTheCompiledBundle() throws {
        let entries = try MessageCatalog.entries()
        for code in ErrorCode.allCases {
            let key = "error.code.\(code.rawValue)"
            #expect(AuthoredMessages.message(for: code) == entries[key], "\(key)")
        }
        for remedy in Remedy.allCases where remedy != .none {
            let key = "error.remedy.\(remedy.rawValue)"
            #expect(AuthoredMessages.label(for: remedy) == entries[key], "\(key)")
        }
        #expect(AuthoredMessages.text(for: .live) == entries["telemetry.state.live"])
        #expect(AuthoredMessages.text(for: .paused) == entries["telemetry.state.paused"])
        #expect(AuthoredMessages.text(for: .disconnected) == entries["telemetry.state.disconnected"])
        #expect(AuthoredMessages.text(for: .bridgeUnreachable) == entries["telemetry.state.bridge_unreachable"])
    }
}

@Suite("No fallback prints a server or raw code message")
struct AuthoredMessagesFallbackTests {
    @Test func unknownCodeGetsTheAuthoredInternalMessage() {
        for raw in ["brand_new_code", "Server said: disk on fire", "", "constructor"] {
            #expect(AuthoredMessages.message(forWireCode: raw) == AuthoredMessages.message(for: .internal))
        }
    }

    @Test func theRemedyNoneAndUnknownRemediesHaveNoLabel() {
        #expect(AuthoredMessages.label(for: Remedy.none) == nil)
        for raw in ["none", "brand_new_remedy", "", "constructor", "None"] {
            #expect(AuthoredMessages.label(forWireRemedy: raw) == nil, "\(raw)")
        }
    }

    @Test func everyOtherRemedyHasItsOwnLabel() {
        for remedy in Remedy.allCases where remedy != .none {
            #expect(AuthoredMessages.label(for: remedy) != nil, "\(remedy.rawValue)")
            #expect(AuthoredMessages.label(forWireRemedy: remedy.rawValue) == AuthoredMessages.label(for: remedy))
        }
    }

    @Test func noCatalogStringIsNoActionAvailable() throws {
        let entries = try MessageCatalog.entries()
        #expect(entries["error.remedy.none"] == nil)
        #expect(!entries.values.contains("No action available"))
    }

    @Test func textNeverContainsTheIdentifier() {
        for code in ErrorCode.allCases { #expect(!AuthoredMessages.message(for: code).contains(code.rawValue)) }
        for remedy in Remedy.allCases {
            #expect(!(AuthoredMessages.label(for: remedy) ?? "").contains(remedy.rawValue))
        }
    }
}

@Suite("Telemetry state text")
struct TelemetryTextTests {
    @Test func fixedStates() {
        #expect(AuthoredMessages.text(for: .live) == "Live")
        #expect(AuthoredMessages.text(for: .paused) == "Simulator paused")
        #expect(AuthoredMessages.text(for: .disconnected) == "Simulator disconnected")
        #expect(AuthoredMessages.text(for: .bridgeUnreachable) == "SimBridge is unreachable")
    }

    @Test(arguments: [
        (8, "Aircraft position is 8 seconds old"),
        (1, "Aircraft position is 1 second old"),
        (0, "Aircraft position is 0 seconds old"),
        (2, "Aircraft position is 2 seconds old"),
        (11, "Aircraft position is 11 seconds old"),
        (-3, "Aircraft position is 0 seconds old"),
    ])
    func staleTextIsBuiltFromTheMeasuredAge(age: Int, expected: String) {
        #expect(AuthoredMessages.text(for: .stale(ageSeconds: age)) == expected)
    }

    @Test func noFixedStaleString() throws {
        let entries = try MessageCatalog.entries()
        #expect(entries["telemetry.state.stale.one"]?.contains("%lld") == true)
        #expect(entries["telemetry.state.stale.other"]?.contains("%lld") == true)
        for state: TelemetryDisplay in [.live, .paused, .disconnected, .bridgeUnreachable, .stale(ageSeconds: 5)] {
            #expect(!AuthoredMessages.text(for: state).lowercased().contains("stale"))
        }
    }

    @Test func statesAreDistinct() {
        let texts: [TelemetryDisplay] = [.live, .paused, .stale(ageSeconds: 3), .disconnected, .bridgeUnreachable]
        #expect(Set(texts.map(AuthoredMessages.text(for:))).count == 5)
    }

    @Test func supportReference() {
        #expect(AuthoredMessages.supportReference("AB12CD34") == "Support reference AB12CD34")
    }
}

@Suite("Catalog lint on the authored strings")
struct CatalogLintTests {
    @Test func everyCatalogStringPassesTheLint() throws {
        for (key, text) in try MessageCatalog.entries() {
            #expect(CopyLint.lint(text, kind: MessageCatalog.kind(ofKey: key)) == [], "\(key): \(text)")
        }
    }

    @Test func renderedStaleTextPassesTheLint() {
        for age in [0, 1, 2, 8, 10, 59] {
            #expect(CopyLint.lint(AuthoredMessages.text(for: .stale(ageSeconds: age)), kind: .label) == [])
        }
    }

    @Test func textIsUnique() throws {
        let entries = try MessageCatalog.entries()
        let codes = entries.filter { $0.key.hasPrefix("error.code.") }.map(\.value)
        let remedies = entries.filter { $0.key.hasPrefix("error.remedy.") }.map(\.value)
        #expect(Set(codes).count == codes.count)
        #expect(Set(remedies).count == remedies.count)
    }

    @Test(arguments: [
        ("", CopyLint.Kind.auto, CopyLint.Rule.empty),
        ("   ", .auto, .empty),
        (" Try again", .auto, .padded),
        ("Charts ready!", .auto, .exclamation),
        ("Charts ready\u{FF01}", .auto, .exclamation),
        ("Task 1.5a done", .auto, .internalID),
        ("See R20.3 for details", .auto, .internalID),
        ("Meets R5", .auto, .internalID),
        ("Covered by VC-UI-1", .auto, .internalID),
        ("Per DR-0013", .auto, .internalID),
        ("Part of WP4", .auto, .internalID),
        ("Follows UIC", .auto, .internalID),
        ("AI-powered procedure intelligence", .auto, .aiClaim),
        ("AI powered matching", .auto, .aiClaim),
        ("Procedure intelligence", .auto, .aiClaim),
        ("Smart match", .auto, .aiClaim),
        ("Unlock your chart", .auto, .aiClaim),
        ("Seamless sync", .auto, .aiClaim),
        ("Locate PDF.", .auto, .trailingPeriodLabel),
        ("Aircraft position is 8 seconds old.", .label, .trailingPeriodLabel),
        ("Something went wrong", .auto, .fillerError),
        ("Connection degraded", .auto, .fillerError),
        ("Charts ready \u{2705}", .auto, .emoji),
        ("Charts ready \u{1F680}", .auto, .emoji),
    ])
    func lintFlagsBannedPatterns(text: String, kind: CopyLint.Kind, rule: CopyLint.Rule) {
        #expect(CopyLint.lint(text, kind: kind).contains(rule), "\(text)")
    }

    @Test func lintAcceptsNormalCopy() {
        #expect(CopyLint.lint("The simulator is paused.", kind: .message) == [])
        #expect(CopyLint.lint("Notes saved. Locate the original PDF to view them.") == [])
        #expect(CopyLint.lint("ILS RWY 34L") == [])
        #expect(CopyLint.lint("Data from 1.5 seconds ago", kind: .label) == [])
    }
}

@Suite("A missing catalog entry never shows as a raw key")
struct MissingEntryTests {
    private static let internalText = "SimPlate ran into an unexpected problem."

    @Test func unknownKeyGetsTheAuthoredInternalMessage() {
        for key in ["error.code.not_in_catalog", "error.remedy.not_in_catalog", "telemetry.state.nope", ""] {
            let text = AuthoredMessages.string(key)
            #expect(text == AuthoredMessages.message(for: .internal), "\(key)")
            #expect(text != key || key.isEmpty)
            #expect(!text.contains("error.code") && !text.contains("telemetry.state"))
        }
    }

    @Test func entryReportsAGapInsteadOfReturningTheKey() {
        #expect(AuthoredMessages.entry("error.code.not_in_catalog") == nil)
        #expect(AuthoredMessages.entry("error.code.internal") == internalCatalogText())
    }

    @Test func aBundleWithoutTheCatalogFallsBackToTheLastResortMessage() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("simplate-empty-bundle-\(UUID().uuidString).bundle")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let empty = try #require(Bundle(path: dir.path))
        for key in ["error.code.simulator_paused", "error.remedy.retry", "telemetry.state.stale"] {
            let text = AuthoredMessages.string(key, in: empty)
            #expect(text == AuthoredMessages.lastResortMessage, "\(key)")
            #expect(text != key)
        }
    }

    @Test func lastResortMessageEqualsTheCatalogText() throws {
        #expect(AuthoredMessages.lastResortMessage == (try MessageCatalog.entries())["error.code.internal"])
        #expect(AuthoredMessages.lastResortMessage == Self.internalText)
    }

    private func internalCatalogText() -> String? { (try? MessageCatalog.entries())?["error.code.internal"] }
}

@Suite("Stale plural selection follows English rules, not the device locale")
struct StalePluralLocaleTests {
    /// What the English text requires for any whole number of seconds.
    private func expected(_ n: Int) -> String {
        "Aircraft position is \(n) \(n == 1 ? "second" : "seconds") old"
    }

    @Test func theCatalogHasEnglishOnly() {
        // A second localization needs its own plural and digit rules. Revisit catalogLocale first.
        let localizations = Bundle.module.localizations.filter { $0 != "Base" }
        #expect(localizations == ["en"])
        #expect(AuthoredMessages.catalogLocale.language.languageCode?.identifier == "en")
    }

    /// Evidence for the hazard: Foundation picks the plural form from the locale it is given, so the
    /// device locale would break the English text. fr_FR treats 0 as singular, ja_JP has no plural
    /// distinction, and ar_EG changes the digits.
    @Test func aDeviceLocaleWouldBreakEnglishPlurals() {
        let template = AuthoredMessages.string("telemetry.state.stale")
        #expect(String(format: template, locale: Locale(identifier: "fr_FR"), 0) == "Aircraft position is 0 second old")
        #expect(
            String(format: template, locale: Locale(identifier: "ja_JP"), 1) == "Aircraft position is 1 seconds old")
        #expect(String(format: template, locale: Locale(identifier: "ar_EG"), 5) != expected(5))
    }

    @Test func staleTextUsesEnglishRulesForEveryAge() {
        for age in [Array(0...200), [999, 1000, 1_234_567]].joined() {
            #expect(AuthoredMessages.text(for: .stale(ageSeconds: age)) == expected(age))
        }
    }

    @Test func noZeroIsEverSingular() {
        #expect(AuthoredMessages.text(for: .stale(ageSeconds: 0)) == "Aircraft position is 0 seconds old")
        #expect(!AuthoredMessages.text(for: .stale(ageSeconds: 0)).contains("0 second old"))
    }

    @Test func staleTextUsesTheCatalogLocaleWhateverThePlural() {
        let template = AuthoredMessages.string("telemetry.state.stale")
        for age in [0, 1, 2, 11, 1000] {
            #expect(String(format: template, locale: AuthoredMessages.catalogLocale, age) == expected(age))
        }
    }
}
