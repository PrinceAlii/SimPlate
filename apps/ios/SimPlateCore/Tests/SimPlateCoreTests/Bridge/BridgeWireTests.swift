import Foundation
import Testing

@testable import SimPlateCore

/// Every decoder in the client runs the shared golden files: each valid file must be read, each invalid file refused.
/// A decoder that is looser or stricter than its schema fails here.
@Suite("Bridge wire formats against the golden files")
struct BridgeWireTests {
    struct Case: Sendable, CustomTestStringConvertible {
        let schema: String
        let file: String
        var testDescription: String { "\(schema)/\(file)" }
    }

    static func cases(_ schema: String, _ kind: String) -> [Case] {
        BridgeTestContracts.files(schema, kind).map { Case(schema: schema, file: $0) }
    }

    // MARK: pair-ticket

    @Test("pair-ticket: valid files are read", arguments: cases("pair-ticket", "valid"))
    func ticketValid(_ item: Case) throws {
        _ = try BridgePairingTicket.decode(try BridgeTestContracts.golden(item.schema, "valid", item.file))
    }

    @Test("pair-ticket: invalid files are refused", arguments: cases("pair-ticket", "invalid"))
    func ticketInvalid(_ item: Case) throws {
        let data = try BridgeTestContracts.golden(item.schema, "invalid", item.file)
        #expect(throws: BridgeClientError.invalidResponse) { try BridgePairingTicket.decode(data) }
    }

    // MARK: pair-credential

    @Test("pair-credential: valid files are read", arguments: cases("pair-credential", "valid"))
    func credentialValid(_ item: Case) throws {
        let issued = try BridgeIssuedCredential.decode(try BridgeTestContracts.golden(item.schema, "valid", item.file))
        #expect(issued.credential.hasPrefix(issued.deviceID + "."))
    }

    @Test("pair-credential: invalid files are refused", arguments: cases("pair-credential", "invalid"))
    func credentialInvalid(_ item: Case) throws {
        let data = try BridgeTestContracts.golden(item.schema, "invalid", item.file)
        #expect(throws: BridgeClientError.invalidResponse) { try BridgeIssuedCredential.decode(data) }
    }

    // MARK: telemetry

    @Test("telemetry: valid files are read", arguments: cases("telemetry", "valid"))
    func telemetryValid(_ item: Case) throws {
        let snapshot = try BridgeTelemetrySnapshot.decode(
            try BridgeTestContracts.golden(item.schema, "valid", item.file))
        #expect(!snapshot.sessionID.isEmpty)
    }

    @Test("telemetry: invalid files are refused", arguments: cases("telemetry", "invalid"))
    func telemetryInvalid(_ item: Case) throws {
        let data = try BridgeTestContracts.golden(item.schema, "invalid", item.file)
        #expect(throws: BridgeFrameProblem.self) { try BridgeTelemetrySnapshot.decode(data) }
    }

    @Test("telemetry: a live snapshot keeps every field")
    func telemetryFields() throws {
        let snapshot = try BridgeTelemetrySnapshot.decode(
            try BridgeTestContracts.golden("telemetry", "valid", "live.json"))
        #expect(snapshot.state == .live)
        #expect(snapshot.simulator == .msfs2024)
        #expect(snapshot.seq == 10)
        #expect(snapshot.position?.lat == -33.9461)
        #expect(snapshot.position?.verticalSpeedFpm == -700)
        #expect(snapshot.full == false)
    }

    @Test("telemetry: an unknown major version is reported as such")
    func telemetryVersion() throws {
        let text = String(decoding: try BridgeTestContracts.golden("telemetry", "valid", "live.json"), as: UTF8.self)
            .replacingOccurrences(of: #""1.0""#, with: #""2.0""#)
        #expect(throws: BridgeFrameProblem.unsupportedVersion) { try BridgeTelemetrySnapshot.decode(Data(text.utf8)) }
    }

    @Test("telemetry: a higher minor version with no new members is read")
    func telemetryMinor() throws {
        let text = String(decoding: try BridgeTestContracts.golden("telemetry", "valid", "live.json"), as: UTF8.self)
            .replacingOccurrences(of: #""1.0""#, with: #""1.7""#)
        #expect(throws: Never.self) { try BridgeTelemetrySnapshot.decode(Data(text.utf8)) }
    }

    // MARK: errors

    @Test("errors: valid files are read", arguments: cases("errors", "valid"))
    func errorsValid(_ item: Case) throws {
        let data = try BridgeTestContracts.golden(item.schema, "valid", item.file)
        let wire = try #require(BridgeWireError.parse(data, httpStatus: 400, retryAfter: nil))
        #expect(ErrorCode(rawValue: wire.code) != nil)
    }

    @Test("errors: a body that is not an errors document is refused", arguments: cases("errors", "invalid"))
    func errorsInvalid(_ item: Case) throws {
        // `unknown_code` is a valid shape with a code this client has not heard of. The client keeps it and shows `internal`.
        let data = try BridgeTestContracts.golden(item.schema, "invalid", item.file)
        let wire = BridgeWireError.parse(data, httpStatus: 400, retryAfter: nil)
        if item.file == "unknown_code.json" {
            #expect(wire.map { ErrorCode(rawValue: $0.code) } == .some(nil))
            #expect(BridgeClientError.bridge(try #require(wire)).errorCode == .internal)
        } else {
            #expect(wire == nil)
        }
    }

    // MARK: folders

    @Test("folder-list: valid files are read", arguments: cases("folder-list", "valid"))
    func foldersValid(_ item: Case) throws {
        _ = try BridgeFileClient.decodeFolders(try BridgeTestContracts.golden(item.schema, "valid", item.file))
    }

    @Test("folder-list: invalid files are refused", arguments: cases("folder-list", "invalid"))
    func foldersInvalid(_ item: Case) throws {
        let data = try BridgeTestContracts.golden(item.schema, "invalid", item.file)
        #expect(throws: BridgeClientError.invalidResponse) { try BridgeFileClient.decodeFolders(data) }
    }

    @Test("folder-entries: valid files are read", arguments: cases("folder-entries", "valid"))
    func entriesValid(_ item: Case) throws {
        _ = try BridgeFileClient.decodeEntries(try BridgeTestContracts.golden(item.schema, "valid", item.file))
    }

    @Test("folder-entries: invalid files are refused", arguments: cases("folder-entries", "invalid"))
    func entriesInvalid(_ item: Case) throws {
        let data = try BridgeTestContracts.golden(item.schema, "invalid", item.file)
        #expect(throws: BridgeClientError.invalidResponse) { try BridgeFileClient.decodeEntries(data) }
    }

    @Test("folder-entries: names stay text, and a file keeps its length")
    func entriesContent() throws {
        let entries = try BridgeFileClient.decodeEntries(
            try BridgeTestContracts.golden("folder-entries", "valid", "mixed.json"))
        #expect(entries.contains { $0.isDirectory && $0.length == nil })
        #expect(entries.contains { !$0.isDirectory && ($0.length ?? -1) >= 0 })
    }

    // MARK: Requests this client writes

    @Test("the redeem body for a QR invite satisfies pair-redeem")
    func redeemBodyInvite() throws {
        let invite = try BridgeInvite.parse(BridgeInviteTests.hostInvite)
        let key = try BridgePairingAuthentication.commitment(to: BridgePairingAuthenticationTests.deviceValue)
        let body = try BridgePairing.redeemBody(
            method: .invite(invite), deviceName: "iPad", publicKey: String(repeating: "k", count: 90), commitment: key)
        #expect(try BridgeTestContracts.isValid("pair-redeem", body))
        let object = try #require(BridgeJSON.object(body))
        #expect(BridgeJSON.string(object, "inviteId") == invite.inviteID)
        #expect(BridgeJSON.string(object, "nonce") == invite.nonce)
        #expect(BridgeJSON.string(object, "platform") == "ios")
        #expect(object["manualCode"] == nil)
    }

    @Test("the redeem body for a manual code satisfies pair-redeem and carries the commitment")
    func redeemBodyManual() throws {
        let code = try #require(BridgeManualCode("k7m2-9qxa"))
        let key = try BridgePairingAuthentication.commitment(to: BridgePairingAuthenticationTests.deviceValue)
        let body = try BridgePairing.redeemBody(
            method: .manualCode(code), deviceName: "iPad", publicKey: String(repeating: "k", count: 90), commitment: key
        )
        #expect(try BridgeTestContracts.isValid("pair-redeem", body))
        let object = try #require(BridgeJSON.object(body))
        #expect(BridgeJSON.string(object, "manualCode") == "K7M29QXA")
        #expect(BridgeJSON.string(object, "deviceCommitment") == key)
        #expect(object["nonce"] == nil && object["inviteId"] == nil)
    }

    @Test("the collect body satisfies pair-collect and reveals the value")
    func collectBody() throws {
        let body = try BridgePairing.collectBody(
            requestID: "lAOzQgug98w2pkoL", claimToken: "_PnbsqFkqbIuRS6cvQgi88yWT2ulMTZaUgaWJPw1GvZ",
            deviceValue: BridgePairingAuthenticationTests.deviceValue)
        #expect(try BridgeTestContracts.isValid("pair-collect", body))
        let object = try #require(BridgeJSON.object(body))
        #expect(BridgeJSON.string(object, "deviceValue") == BridgePairingAuthenticationTests.deviceValue)
    }

    @Test("a device name is checked like the bridge checks it")
    func deviceNames() throws {
        #expect(try BridgeDeviceName.validated("  Ali's iPad  ") == "Ali's iPad")
        #expect(try BridgeDeviceName.validated(String(repeating: "a", count: 80)).count == 80)
        #expect(try BridgeDeviceName.validated("iPad\u{200D}Pro") == "iPad\u{200D}Pro")
        for bad in [
            "", "   ", String(repeating: "a", count: 81), "iPad\nPro", "iPad\u{202E}Pro", "a\u{200B}b", "\u{0301}",
            "\u{2028}",
        ] {
            #expect(throws: BridgeClientError.invalidDeviceName, "\(bad.debugDescription)") {
                try BridgeDeviceName.validated(bad)
            }
        }
        // The bridge counts UTF-16 units, so 41 emoji (82 units) are too long although they are 41 characters.
        #expect(throws: BridgeClientError.invalidDeviceName) {
            try BridgeDeviceName.validated(String(repeating: "🛩", count: 41))
        }
    }
}
