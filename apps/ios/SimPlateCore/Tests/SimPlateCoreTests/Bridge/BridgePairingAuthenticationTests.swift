import Foundation
import Testing

@testable import SimPlateCore

/// The vectors are in `apps/simbridge/src/SimPlate.Core/Pairing/PAIRING_AUTHENTICATION_STRING.md`. Python's hashlib and hmac
/// produced them, independently of the .NET code, and `PairingAuthenticationStringTests` in .NET checks the same values.
@Suite("Pairing authentication string")
struct BridgePairingAuthenticationTests {
    static let nonce = "bm9uY2Utbm9uY2Utbm9uY2Utbm9uY2U"
    static let deviceValue = "ZGV2aWNlLXZhbHVlLTAwMA"
    static let otherDeviceValue = "b3RoZXItZGV2aWNlLXZhbA"
    static let salt = "c2FsdHNhbHRzYWx0c2FsdA"
    static let otherSalt = "YW5vdGhlci1zYWx0LTE2Yg"
    static let a = String(repeating: "a", count: 64)
    static let b = String(repeating: "b", count: 64)

    struct StringVector: Sendable, CustomTestStringConvertible {
        let secret: BridgePairingSecret
        let fingerprint: String
        let deviceValue: String
        let salt: String
        let expected: String
        var testDescription: String { "\(secret.kind) \(fingerprint.prefix(1)) \(expected)" }
    }

    static let stringVectors: [StringVector] = [
        StringVector(
            secret: .inviteNonce(nonce), fingerprint: a, deviceValue: deviceValue, salt: salt, expected: "444356"),
        StringVector(
            secret: .manualCode(BridgeManualCode("ABCDEFGH")!), fingerprint: a, deviceValue: deviceValue, salt: salt,
            expected: "299584"),
        StringVector(
            secret: .inviteNonce(nonce), fingerprint: b, deviceValue: deviceValue, salt: salt, expected: "138916"),
        StringVector(
            secret: .inviteNonce(nonce), fingerprint: a, deviceValue: otherDeviceValue, salt: salt, expected: "375818"),
        StringVector(
            secret: .inviteNonce(nonce), fingerprint: a, deviceValue: deviceValue, salt: otherSalt, expected: "552929"),
    ]

    @Test("authentication string matches the published vector", arguments: stringVectors)
    func authenticationString(vector: StringVector) throws {
        let text = try BridgePairingAuthentication.authenticationString(
            secret: vector.secret, fingerprint: vector.fingerprint, deviceValue: vector.deviceValue, salt: vector.salt)
        #expect(text == vector.expected)
    }

    @Test("commitment matches the published vectors")
    func commitments() throws {
        #expect(
            try BridgePairingAuthentication.commitment(to: Self.deviceValue)
                == "uZSxUGkEXbVWoxl84zZ7LPnvy3NWoAS0B8qWcmmbFis")
        #expect(
            try BridgePairingAuthentication.commitment(to: Self.otherDeviceValue)
                == "DtxhTHrQZjazzULTVUO4TUVcFPz-B58XIhW40ZSX38w")
    }

    @Test("every vector this test holds is in the specification")
    func vectorsAreInTheDocument() throws {
        let path = BridgeTestContracts.repositoryRoot.appendingPathComponent(
            "apps/simbridge/src/SimPlate.Core/Pairing/PAIRING_AUTHENTICATION_STRING.md")
        let document = try String(contentsOf: path, encoding: .utf8)
        for vector in Self.stringVectors { #expect(document.contains("`\(vector.expected)`"), "\(vector.expected)") }
        for text in [
            "uZSxUGkEXbVWoxl84zZ7LPnvy3NWoAS0B8qWcmmbFis", "DtxhTHrQZjazzULTVUO4TUVcFPz-B58XIhW40ZSX38w", Self.nonce,
            Self.deviceValue, Self.otherDeviceValue, Self.salt, Self.otherSalt,
        ] {
            #expect(document.contains(text), "\(text)")
        }
    }

    @Test("the golden redeem and collect messages carry the default value and its commitment")
    func goldenMessages() throws {
        let redeem = try #require(BridgeJSON.object(BridgeTestContracts.golden("pair-redeem", "valid", "invite.json")))
        let collect = try #require(
            BridgeJSON.object(BridgeTestContracts.golden("pair-collect", "valid", "reveal.json")))
        let value = try #require(BridgeJSON.string(collect, "deviceValue"))
        #expect(value == Self.deviceValue)
        #expect(
            BridgeJSON.string(redeem, "deviceCommitment") == (try BridgePairingAuthentication.commitment(to: value)))
    }

    @Test("a different certificate, value, salt or secret changes the string")
    func inputsChangeTheString() throws {
        let base = try BridgePairingAuthentication.authenticationString(
            secret: .inviteNonce(Self.nonce), fingerprint: Self.a, deviceValue: Self.deviceValue, salt: Self.salt)
        let otherSecret = try BridgePairingAuthentication.authenticationString(
            secret: .inviteNonce(Self.nonce + "x"), fingerprint: Self.a, deviceValue: Self.deviceValue, salt: Self.salt)
        #expect(base == "444356")
        #expect(otherSecret != base)
    }

    @Test("the fingerprint may be upper case, as .NET lower-cases it")
    func fingerprintCase() throws {
        let text = try BridgePairingAuthentication.authenticationString(
            secret: .inviteNonce(Self.nonce), fingerprint: Self.a.uppercased(), deviceValue: Self.deviceValue,
            salt: Self.salt)
        #expect(text == "444356")
    }

    @Test("a manual code in any spelling derives the same string")
    func manualCodeSpelling() throws {
        for typed in ["ABCD-EFGH", "abcd efgh", " abcdefgh ", "ABCD\u{2013}EFGH"] {
            let code = try #require(BridgeManualCode(typed), "\(typed)")
            let text = try BridgePairingAuthentication.authenticationString(
                secret: .manualCode(code), fingerprint: Self.a, deviceValue: Self.deviceValue, salt: Self.salt)
            #expect(text == "299584", "\(typed)")
        }
    }

    @Test("malformed inputs are refused before any hashing")
    func invalidInputs() {
        #expect(throws: BridgeClientError.invalidArgument("fingerprint")) {
            try BridgePairingAuthentication.authenticationString(
                secret: .inviteNonce(Self.nonce), fingerprint: "abc", deviceValue: Self.deviceValue, salt: Self.salt)
        }
        #expect(throws: BridgeClientError.invalidArgument("deviceValue")) {
            try BridgePairingAuthentication.authenticationString(
                secret: .inviteNonce(Self.nonce), fingerprint: Self.a, deviceValue: "short", salt: Self.salt)
        }
        #expect(throws: BridgeClientError.invalidArgument("salt")) {
            try BridgePairingAuthentication.authenticationString(
                secret: .inviteNonce(Self.nonce), fingerprint: Self.a, deviceValue: Self.deviceValue,
                salt: "not-22-characters")
        }
        #expect(throws: BridgeClientError.invalidArgument("deviceValue")) {
            try BridgePairingAuthentication.commitment(to: String(repeating: "A", count: 65))
        }
    }

    @Test("a device value is 22 base64url characters of fresh randomness")
    func deviceValues() throws {
        let values = try (0..<50).map { _ in try BridgePairingAuthentication.makeDeviceValue() }
        #expect(Set(values).count == values.count)
        for value in values {
            #expect(BridgeEncoding.isBase64URL(value, lengths: 22...22))
            #expect(BridgeEncoding.data(fromBase64URL: value)?.count == 16)
        }
    }
}
