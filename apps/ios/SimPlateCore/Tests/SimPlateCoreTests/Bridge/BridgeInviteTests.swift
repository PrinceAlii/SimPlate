import Foundation
import Testing

@testable import SimPlateCore

@Suite("Bridge invite and manual code")
struct BridgeInviteTests {
    /// What the host puts in the QR code (`PairingInvite.ToContractDocument`), with the address it gives an invite.
    static let hostInvite = """
        {"schemaVersion":"1.0","kind":"invite","inviteId":"QHlQa4nWqKfpfhVD","nonce":"tb5zXq5PpDY1-s-oIa7orYvNVVe_GX5h",\
        "expiresAt":"2027-01-01T13:06:49.768Z","singleUse":true,\
        "bridgeFingerprint":"f37972289e7e5593338c706efb994b5f5ec0fd87f8c12d415f6186365a21b04b",\
        "lanEndpoint":"https://127.0.0.1:50729"}
        """

    @Test("every valid pairing golden that is an invite parses")
    func validGoldens() throws {
        for file in BridgeTestContracts.files("pairing", "valid") {
            let data = try BridgeTestContracts.golden("pairing", "valid", file)
            let isInvite = BridgeJSON.string(try #require(BridgeJSON.object(data)), "kind") == "invite"
            guard isInvite else { continue }
            let invite = try BridgeInvite.parse(data)
            #expect(invite.inviteID == "inv_000001")
            #expect(invite.bridgeFingerprint == String(repeating: "a", count: 64))
            #expect(invite.expiresAtMilliseconds == InstantParser.epochMilliseconds("2026-12-30T10:05:00Z"))
        }
    }

    @Test("the address in the golden invite has no scheme and is read as https")
    func goldenAddressWithoutScheme() throws {
        let data = try BridgeTestContracts.golden("pairing", "valid", "invite.json")
        #expect(try BridgeInvite.parse(data).endpoint == URL(string: "https://192.168.1.20:8443"))
    }

    @Test("every invalid pairing golden that is meant as an invite is refused")
    func invalidGoldens() throws {
        for file in ["invite_no_expiry.json", "invite_reusable.json"] {
            let data = try BridgeTestContracts.golden("pairing", "invalid", file)
            #expect(throws: BridgeClientError.self) { try BridgeInvite.parse(data) }
        }
    }

    @Test("an invite the host produced parses, with its address")
    func hostDocument() throws {
        let invite = try BridgeInvite.parse(Self.hostInvite)
        #expect(invite.nonce == "tb5zXq5PpDY1-s-oIa7orYvNVVe_GX5h")
        #expect(invite.endpoint == URL(string: "https://127.0.0.1:50729"))
        #expect(invite.bridgeFingerprint.count == 64)
    }

    @Test("surrounding whitespace from a scanner is ignored")
    func whitespace() throws {
        #expect(throws: Never.self) { try BridgeInvite.parse("\n  " + Self.hostInvite + " \r\n") }
    }

    @Test("an invite without an address parses with none")
    func noAddress() throws {
        let text = Self.hostInvite.replacingOccurrences(of: #","lanEndpoint":"https://127.0.0.1:50729""#, with: "")
        #expect(try BridgeInvite.parse(text).endpoint == nil)
    }

    struct Breakage: Sendable, CustomTestStringConvertible {
        let name: String
        let from: String
        let to: String
        let problem: BridgeInviteProblem
        var testDescription: String { name }
    }

    static let allBreakages: [Breakage] = [
        Breakage(
            name: "unknown major version", from: #""schemaVersion":"1.0""#, to: #""schemaVersion":"2.0""#,
            problem: .unsupportedVersion),
        Breakage(
            name: "version not a string", from: #""schemaVersion":"1.0""#, to: #""schemaVersion":1"#,
            problem: .invalidMember("schemaVersion")),
        Breakage(
            name: "version malformed", from: #""schemaVersion":"1.0""#, to: #""schemaVersion":"one""#,
            problem: .invalidMember("schemaVersion")),
        Breakage(
            name: "kind is a device", from: #""kind":"invite""#, to: #""kind":"device""#,
            problem: .invalidMember("kind")),
        Breakage(
            name: "reusable", from: #""singleUse":true"#, to: #""singleUse":false"#,
            problem: .invalidMember("singleUse")),
        Breakage(
            name: "short nonce", from: "tb5zXq5PpDY1-s-oIa7orYvNVVe_GX5h", to: "tooshort",
            problem: .invalidMember("nonce")),
        Breakage(name: "short invite id", from: "QHlQa4nWqKfpfhVD", to: "abc", problem: .invalidMember("inviteId")),
        Breakage(
            name: "expiry without offset", from: "2027-01-01T13:06:49.768Z", to: "2027-01-01T13:06:49",
            problem: .invalidMember("expiresAt")),
        Breakage(
            name: "upper-case fingerprint", from: "f37972289e7e5593", to: "F37972289E7E5593",
            problem: .invalidMember("bridgeFingerprint")),
        Breakage(
            name: "short fingerprint", from: "f37972289e7e5593338c706efb994b5f5ec0fd87f8c12d415f6186365a21b04b",
            to: "f379", problem: .invalidMember("bridgeFingerprint")),
        Breakage(
            name: "plain http address", from: "https://127.0.0.1:50729", to: "http://127.0.0.1:50729",
            problem: .invalidMember("lanEndpoint")),
        Breakage(
            name: "address with a path", from: "https://127.0.0.1:50729", to: "https://127.0.0.1:50729/x",
            problem: .invalidMember("lanEndpoint")),
        Breakage(
            name: "address with a user", from: "https://127.0.0.1:50729", to: "https://me@127.0.0.1:50729",
            problem: .invalidMember("lanEndpoint")),
        Breakage(
            name: "member the schema does not list", from: #""singleUse":true"#, to: #""singleUse":true,"extra":1"#,
            problem: .invalidMember("extra")),
    ]

    @Test("an invite that breaks the schema is refused", arguments: allBreakages)
    func breakages(_ breakage: Breakage) {
        let text = Self.hostInvite.replacingOccurrences(of: breakage.from, with: breakage.to)
        #expect(text != Self.hostInvite)
        #expect(throws: BridgeClientError.invalidInvite(breakage.problem)) { try BridgeInvite.parse(text) }
    }

    @Test("text that is not a JSON object is refused")
    func notJSON() {
        for text in ["", "not json", "[]", "\"invite\"", "12"] {
            #expect(throws: BridgeClientError.invalidInvite(.notJSON), "\(text)") { try BridgeInvite.parse(text) }
        }
    }

    @Test("an invite is expired at its expiry time and not before")
    func expiry() throws {
        let invite = try BridgeInvite.parse(Self.hostInvite)
        let expiry = Date(timeIntervalSince1970: Double(invite.expiresAtMilliseconds) / 1000)
        #expect(!invite.isExpired(at: expiry.addingTimeInterval(-0.001)))
        #expect(invite.isExpired(at: expiry))
    }

    @Test("the error codes for an unreadable invite map to authored messages")
    func errorCodes() {
        #expect(BridgeClientError.invalidInvite(.unsupportedVersion).errorCode == .unsupportedSchemaVersion)
        #expect(BridgeClientError.inviteExpired.errorCode == .inviteExpired)
        #expect(BridgeClientError.certificateMismatch.errorCode == .bridgeCertificateMismatch)
        #expect(BridgeClientError.unreachable.errorCode == .bridgeUnreachable)
        #expect(BridgeClientError.hashMismatch(expected: "a", actual: "b").errorCode == .assetHashMismatch)
        for error in [BridgeClientError.unreachable, .certificateMismatch, .inviteExpired, .invalidResponse] {
            #expect(!AuthoredMessages.message(for: error.errorCode).isEmpty)
        }
    }

    // MARK: Manual code

    @Test("a manual code is read in any spelling a pilot might type")
    func manualCodeSpellings() throws {
        for typed in [
            "K7M2-9QXA", "k7m2-9qxa", "k7m2 9qxa", "K7M29QXA", "  K7M2\u{2013}9QXA\n", "K7M2\u{2010}9QXA",
            "K7M2\u{2212}9QXA",
        ] {
            let code = try #require(BridgeManualCode(typed), "\(typed)")
            #expect(code.canonical == "K7M29QXA")
            #expect(code.display == "K7M2-9QXA")
        }
    }

    @Test(
        "a string that cannot be a manual code is refused",
        arguments: [
            "", "K7M2", "K7M2-9QXAA", "K7M2-9QX0", "K7M2-9QXO", "K7M2-9QXI", "K7M2-9QXL", "K7M2-9QX1", "K7M2-9QX!",
            "K7M2-9QXé",
        ])
    func invalidManualCodes(_ typed: String) {
        #expect(BridgeManualCode(typed) == nil)
    }

    @Test("the golden manual code is in the bridge's alphabet")
    func goldenManualCode() throws {
        let object = try #require(
            BridgeJSON.object(BridgeTestContracts.golden("pair-redeem", "valid", "manual_code.json")))
        #expect(BridgeManualCode(try #require(BridgeJSON.string(object, "manualCode")))?.canonical == "K7M29QXA")
    }

    // MARK: Address

    @Test("a bridge address is https, a host and a port")
    func addresses() {
        #expect(BridgeEndpoint.parse("https://192.168.1.20:47651") == URL(string: "https://192.168.1.20:47651"))
        #expect(BridgeEndpoint.parse("192.168.1.20:47651") == URL(string: "https://192.168.1.20:47651"))
        #expect(BridgeEndpoint.parse("https://[::1]:47651") == URL(string: "https://[::1]:47651"))
        #expect(BridgeEndpoint.parse("https://bridge.local:47651/") == URL(string: "https://bridge.local:47651"))
        for bad in [
            "", "http://192.168.1.20:47651", "ftp://x:1", "https://", "https://a:b@host:1", "https://h:1/path",
            "https://h:1?q=1",
            "https://h:1#f", "https://h:0", "https://h:70000",
        ] {
            #expect(BridgeEndpoint.parse(bad) == nil, "\(bad)")
        }
    }

    @Test("a typed address without a port gets the bridge's fixed port, and a typed port is kept")
    func defaultPort() {
        #expect(
            BridgeEndpoint.parse("192.168.1.20", defaultPort: BridgeEndpoint.defaultPort)
                == URL(string: "https://192.168.1.20:47651"))
        #expect(
            BridgeEndpoint.parse("https://bridge.local", defaultPort: 47651)
                == URL(string: "https://bridge.local:47651"))
        #expect(
            BridgeEndpoint.parse("192.168.1.20:5000", defaultPort: 47651) == URL(string: "https://192.168.1.20:5000"))
        #expect(BridgeEndpoint.parse("192.168.1.20") == URL(string: "https://192.168.1.20"))
        #expect(BridgeEndpoint.parse("https://h:0", defaultPort: 47651) == nil)
    }
}
