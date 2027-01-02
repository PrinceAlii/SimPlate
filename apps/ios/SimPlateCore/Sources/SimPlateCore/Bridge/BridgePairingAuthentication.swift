import CryptoKit
import Foundation

/// What keys the pairing authentication string: the invite nonce from a QR code, or the manual code.
public enum BridgePairingSecret: Equatable, Sendable {
    case inviteNonce(String)
    case manualCode(BridgeManualCode)

    /// `nonce` or `code`, the `kind` in the message.
    var kind: String {
        switch self {
        case .inviteNonce: "nonce"
        case .manualCode: "code"
        }
    }

    /// The secret as the bridge keys its HMAC: the nonce as sent, or the canonical code.
    var keyBytes: Data {
        switch self {
        case .inviteNonce(let nonce): Data(nonce.utf8)
        case .manualCode(let code): Data(code.canonical.utf8)
        }
    }
}

/// The commit-reveal derivation of the six-digit string both screens show, version 2.
/// Specification and test vectors: `apps/simbridge/src/SimPlate.Core/Pairing/PAIRING_AUTHENTICATION_STRING.md`.
@available(iOS 16.0, macOS 13.0, *)
public enum BridgePairingAuthentication {
    /// A fresh device value: 16 bytes from the system generator as 22 base64url characters. Use each one for one pairing.
    public static func makeDeviceValue() throws -> String {
        BridgeEncoding.base64URL(try BridgeEncoding.randomBytes(16))
    }

    /// `base64url(SHA-256("SimPlate pairing commitment v1" 0x00 deviceValue))`, 43 characters. Sent with the redeem request.
    public static func commitment(to deviceValue: String) throws -> String {
        guard isDeviceValue(deviceValue) else { throw BridgeClientError.invalidArgument("deviceValue") }
        var message = Data("SimPlate pairing commitment v1".utf8)
        message.append(0)
        message.append(Data(deviceValue.utf8))
        return BridgeEncoding.base64URL(SHA256.hash(data: message))
    }

    /// The string for the certificate this device met, its secret, its value and the bridge's salt.
    /// `fingerprint` is the SHA-256 of the certificate on the connection that carried the redeem request, not the one in the invite.
    public static func authenticationString(
        secret: BridgePairingSecret, fingerprint: String, deviceValue: String, salt: String
    ) throws -> String {
        let observed = fingerprint.lowercased()
        guard BridgeEncoding.isSHA256Hex(observed) else { throw BridgeClientError.invalidArgument("fingerprint") }
        guard isDeviceValue(deviceValue) else { throw BridgeClientError.invalidArgument("deviceValue") }
        guard BridgeEncoding.isBase64URL(salt, lengths: 22...22) else {
            throw BridgeClientError.invalidArgument("salt")
        }

        // "SimPlate pairing SAS v2" NUL kind NUL fingerprint NUL deviceValue NUL salt
        let text = ["SimPlate pairing SAS v2", secret.kind, observed, deviceValue, salt].joined(separator: "\u{0}")
        let mac = HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: SymmetricKey(data: secret.keyBytes))
        let head = mac.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        let digits = String(head % 1_000_000)
        return String(repeating: "0", count: 6 - digits.count) + digits
    }

    static func isDeviceValue(_ text: String) -> Bool {
        BridgeEncoding.isBase64URL(text, lengths: 22...64)
    }
}
