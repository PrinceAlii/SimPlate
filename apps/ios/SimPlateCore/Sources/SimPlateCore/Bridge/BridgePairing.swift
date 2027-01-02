import CryptoKit
import Foundation

/// What a device sends to start pairing.
public struct BridgePairingRequest: Sendable {
    public enum Method: Sendable {
        /// The invite from a scanned QR code. The certificate fingerprint in it is pinned before the first request.
        case invite(BridgeInvite)
        /// The code a pilot typed, with no fingerprint: the first certificate met is pinned, and the pilot checks the six digits.
        case manualCode(BridgeManualCode)
    }

    public var method: Method
    /// The bridge's address. Required for a manual code. For an invite it overrides the address in the invite.
    public var endpoint: URL?
    /// The name SimBridge lists for approval. 1 to 80 UTF-16 units, no control or formatting characters.
    public var deviceName: String

    public init(method: Method, endpoint: URL? = nil, deviceName: String) {
        self.method = method
        self.endpoint = endpoint
        self.deviceName = deviceName
    }
}

/// Starts pairing: validates the request, redeems the invite and returns an attempt that waits for the pilot.
@available(iOS 16.0, macOS 13.0, *)
public enum BridgePairing {
    /// Sends the redeem request. Throws before anything is sent when the request is not usable, for example an expired invite.
    public static func begin(
        _ request: BridgePairingRequest, now: @Sendable () -> Date = { Date() }
    ) async throws -> BridgePairingAttempt {
        let name = try BridgeDeviceName.validated(request.deviceName)
        let secret: BridgePairingSecret
        let pin: BridgeCertificatePin
        var endpoint = request.endpoint
        switch request.method {
        case .invite(let invite):
            if invite.isExpired(at: now()) { throw BridgeClientError.inviteExpired }
            endpoint = endpoint ?? invite.endpoint
            secret = .inviteNonce(invite.nonce)
            pin = BridgeCertificatePin(fingerprint: invite.bridgeFingerprint)
        case .manualCode(let code):
            secret = .manualCode(code)
            pin = .trustOnFirstUse()
        }
        guard let endpoint else { throw BridgeClientError.missingEndpoint }

        let key = P256.Signing.PrivateKey()
        let deviceValue = try BridgePairingAuthentication.makeDeviceValue()
        let publicKey = key.publicKey.derRepresentation.base64EncodedString()
        let body = try redeemBody(
            method: request.method, deviceName: name, publicKey: publicKey,
            commitment: try BridgePairingAuthentication.commitment(to: deviceValue))

        let transport = BridgeTransport(endpoint: endpoint, pin: pin)
        do {
            let http = try transport.request(
                method: "POST", segments: ["v1", "pair", "redeem"], body: body)
            let (data, response) = try await transport.send(http)
            let ticket = try BridgePairingTicket.decode(try BridgeTransport.successBody(data, response))
            // The fingerprint of the certificate on the connection that carried the redeem request. The pin checks
            // every connection, so it is the one the whole exchange used.
            guard let observed = pin.observedFingerprint else { throw BridgeClientError.invalidResponse }
            let authentication = try BridgePairingAuthentication.authenticationString(
                secret: secret, fingerprint: observed, deviceValue: deviceValue, salt: ticket.authenticationSalt)
            return BridgePairingAttempt(
                transport: transport, ticket: ticket, deviceValue: deviceValue, authenticationString: authentication,
                bridgeFingerprint: observed, deviceName: name, devicePublicKey: publicKey,
                devicePrivateKey: key.rawRepresentation)
        } catch {
            transport.invalidate()
            throw error
        }
    }
}

@available(iOS 16.0, macOS 13.0, *)
extension BridgePairing {
    /// The body of `POST /v1/pair/redeem` (`pair-redeem.schema.json`). A QR redeem sends the invite id and nonce, a manual
    /// redeem the code in its canonical form. Both send the commitment.
    static func redeemBody(
        method: BridgePairingRequest.Method, deviceName: String, publicKey: String, commitment: String
    ) throws -> Data {
        var body: [String: Any] = [
            "schemaVersion": "1.0", "deviceName": deviceName, "platform": "ios", "publicKey": publicKey,
            "deviceCommitment": commitment,
        ]
        switch method {
        case .invite(let invite):
            body["inviteId"] = invite.inviteID
            body["nonce"] = invite.nonce
        case .manualCode(let code):
            body["manualCode"] = code.canonical
        }
        return try BridgeJSON.encode(body)
    }

    /// The body of `POST /v1/pair/collect` (`pair-collect.schema.json`). Every poll carries the device value, which reveals it.
    static func collectBody(requestID: String, claimToken: String, deviceValue: String) throws -> Data {
        try BridgeJSON.encode([
            "schemaVersion": "1.0", "requestId": requestID, "claimToken": claimToken, "deviceValue": deviceValue,
        ])
    }
}

/// The answer to a redeem request: `pair-ticket.schema.json`.
struct BridgePairingTicket: Equatable, Sendable {
    let requestID: String
    let claimToken: String
    /// RFC 3339 time after which the bridge drops the request.
    let expiresAt: String
    let authenticationSalt: String

    static func decode(_ data: Data) throws -> BridgePairingTicket {
        guard let object = BridgeJSON.object(data), Set(object.keys).isSubset(of: keys),
            let version = BridgeJSON.string(object, "schemaVersion"), BridgeJSON.majorVersionIsSupported(version),
            let requestID = BridgeJSON.string(object, "requestId"),
            BridgeEncoding.isBase64URL(requestID, lengths: 16...16),
            let claim = BridgeJSON.string(object, "claimToken"), BridgeEncoding.isBase64URL(claim, lengths: 43...43),
            let expires = BridgeJSON.string(object, "expiresAt"), BridgeJSON.isTimestamp(expires),
            let salt = BridgeJSON.string(object, "authenticationSalt"),
            BridgeEncoding.isBase64URL(salt, lengths: 22...22)
        else { throw BridgeClientError.invalidResponse }
        return BridgePairingTicket(
            requestID: requestID, claimToken: claim, expiresAt: expires, authenticationSalt: salt)
    }

    private static let keys: Set<String> = [
        "schemaVersion", "requestId", "claimToken", "expiresAt", "authenticationSalt",
    ]
}

/// A redeemed invite waiting for the pilot. Show `authenticationString` from the moment `awaitCredential` reports it, and let
/// the pilot cancel. The attempt ends with a credential, an error, or cancellation of the calling task.
@available(iOS 16.0, macOS 13.0, *)
public final class BridgePairingAttempt: Sendable {
    private let transport: BridgeTransport
    private let ticket: BridgePairingTicket
    private let deviceValue: String
    private let authenticationString: String
    private let deviceName: String
    private let devicePublicKey: String
    private let devicePrivateKey: Data

    /// SHA-256 fingerprint of the certificate the redeem request met. The connection is pinned to it.
    public let bridgeFingerprint: String
    /// The bridge's address.
    public var endpoint: URL { transport.endpoint }
    /// RFC 3339 time the bridge drops the request if nobody approved it.
    public var expiresAt: String { ticket.expiresAt }
    /// The bridge's id for this request.
    public var requestID: String { ticket.requestID }

    init(
        transport: BridgeTransport, ticket: BridgePairingTicket, deviceValue: String, authenticationString: String,
        bridgeFingerprint: String, deviceName: String, devicePublicKey: String, devicePrivateKey: Data
    ) {
        self.transport = transport
        self.ticket = ticket
        self.deviceValue = deviceValue
        self.authenticationString = authenticationString
        self.bridgeFingerprint = bridgeFingerprint
        self.deviceName = deviceName
        self.devicePublicKey = devicePublicKey
        self.devicePrivateKey = devicePrivateKey
    }

    deinit {
        transport.invalidate()
    }

    /// Reveals the committed value, then asks until the pilot approves or denies.
    ///
    /// - Parameters:
    ///   - pollInterval: Time between requests. The bridge allows about one a second.
    ///   - timeout: How long to wait for the pilot, counted from this call. The bridge drops an unapproved request after 5 minutes.
    ///   - authenticationStringHandler: Called once, when the bridge has the revealed value, with the six digits the pilot
    ///     compares with the bridge's approval list. It is computed from the certificate this device met, not from anything the bridge sent.
    /// - Returns: The credential record. Save it with a `BridgeCredentialStore`.
    public func awaitCredential(
        pollInterval: Duration = .milliseconds(1500), timeout: Duration = .seconds(300),
        authenticationStringHandler: @Sendable (String) -> Void = { _ in }
    ) async throws -> BridgeCredentialRecord {
        defer { transport.invalidate() }
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeout)
        var announced = false
        var unreachableInARow = 0
        while true {
            try Task.checkCancellation()
            guard clock.now < deadline else { throw BridgeClientError.approvalTimedOut }
            var wait = pollInterval
            do {
                let (data, response) = try await transport.send(try collectRequest())
                unreachableInARow = 0
                if response.statusCode == 200 {
                    if !announced { authenticationStringHandler(authenticationString) }
                    return try record(from: data)
                }
                let wire = BridgeTransport.wireError(data, response)
                switch (wire.httpStatus, wire.code, wire.remedy) {
                case (403, "device_not_approved", "retry"):
                    // The bridge has the revealed value and lists the request. It waits for the pilot.
                    if !announced {
                        announced = true
                        authenticationStringHandler(authenticationString)
                    }
                case (429, "rate_limited", _):
                    wait = max(pollInterval, .seconds(min(wire.retryAfter ?? 1, 30)))
                default:
                    throw BridgeClientError.bridge(wire)
                }
            } catch BridgeClientError.unreachable where unreachableInARow < 4 {
                // A dropped connection or a brief loss of Wi-Fi. A refused certificate is a different error and ends the attempt.
                unreachableInARow += 1
            }
            try await Task.sleep(for: wait)
        }
    }

    /// Every poll carries the value. The bridge accepts it again, so a reveal whose answer was lost needs no special case.
    private func collectRequest() throws -> URLRequest {
        let body = try BridgePairing.collectBody(
            requestID: ticket.requestID, claimToken: ticket.claimToken, deviceValue: deviceValue)
        return try transport.request(method: "POST", segments: ["v1", "pair", "collect"], body: body)
    }

    private func record(from data: Data) throws -> BridgeCredentialRecord {
        let issued = try BridgeIssuedCredential.decode(data)
        // The device document echoes what this device sent. An answer that differs is not for this request.
        guard issued.device.publicKey == devicePublicKey, issued.device.name == deviceName,
            issued.device.platform == "ios",
            issued.device.revokedAt == nil
        else { throw BridgeClientError.invalidResponse }
        return BridgeCredentialRecord(
            bridgeFingerprint: bridgeFingerprint, endpoint: transport.endpoint, deviceID: issued.deviceID,
            credential: issued.credential, deviceName: issued.device.name, approvedAt: issued.device.approvedAt,
            remoteAccess: issued.device.remoteAccess, devicePrivateKey: devicePrivateKey)
    }
}

/// The answer to a collect request once approved: `pair-credential.schema.json`.
struct BridgeIssuedCredential: Equatable, Sendable {
    struct Device: Equatable, Sendable {
        let deviceID: String
        let name: String
        let platform: String
        let approvedAt: String
        let remoteAccess: Bool
        let revokedAt: String?
        let publicKey: String
    }

    let deviceID: String
    let credential: String
    let device: Device

    static func decode(_ data: Data) throws -> BridgeIssuedCredential {
        guard let object = BridgeJSON.object(data),
            Set(object.keys).isSubset(of: ["schemaVersion", "deviceId", "credential", "device"]),
            let version = BridgeJSON.string(object, "schemaVersion"), BridgeJSON.majorVersionIsSupported(version),
            let deviceID = BridgeJSON.string(object, "deviceId"),
            BridgeEncoding.isBase64URL(deviceID, lengths: 22...22),
            let credential = BridgeJSON.string(object, "credential"), isCredential(credential),
            credential.hasPrefix(deviceID + "."), case .object(let deviceObject)? = object["device"],
            let device = decodeDevice(deviceObject), device.deviceID == deviceID
        else { throw BridgeClientError.invalidResponse }
        return BridgeIssuedCredential(deviceID: deviceID, credential: credential, device: device)
    }

    /// `^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$`
    private static func isCredential(_ text: String) -> Bool {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 2 && BridgeEncoding.isBase64URL(String(parts[0]), lengths: 22...22)
            && BridgeEncoding.isBase64URL(String(parts[1]), lengths: 43...43)
    }

    /// The `device` definition in `pairing.schema.json`.
    private static func decodeDevice(_ object: [String: JSONValue]) -> Device? {
        let keys: Set<String> = [
            "schemaVersion", "kind", "deviceId", "name", "platform", "approvedAt", "remoteAccess", "revokedAt",
            "publicKey",
        ]
        guard Set(object.keys).isSubset(of: keys), let version = BridgeJSON.string(object, "schemaVersion"),
            BridgeJSON.majorVersionIsSupported(version), BridgeJSON.string(object, "kind") == "device",
            let id = BridgeJSON.string(object, "deviceId"), BridgeEncoding.isBase64URL(id, lengths: 6...64),
            let name = BridgeJSON.string(object, "name"), (1...80).contains(name.unicodeScalars.count),
            let platform = BridgeJSON.string(object, "platform"), ["ios", "web", "connector"].contains(platform),
            let approvedAt = BridgeJSON.string(object, "approvedAt"), BridgeJSON.isTimestamp(approvedAt),
            let remote = BridgeJSON.bool(object, "remoteAccess"),
            let publicKey = BridgeJSON.string(object, "publicKey"), publicKey.unicodeScalars.count >= 16
        else { return nil }
        var revokedAt: String?
        if let value = object["revokedAt"] {
            guard case .string(let text) = value, BridgeJSON.isTimestamp(text) else { return nil }
            revokedAt = text
        }
        return Device(
            deviceID: id, name: name, platform: platform, approvedAt: approvedAt, remoteAccess: remote,
            revokedAt: revokedAt,
            publicKey: publicKey)
    }
}

/// The rules SimBridge applies to a device name (`PairingService.IsAcceptableDeviceName`), checked before sending so a name the
/// bridge would refuse with a generic `internal` error is caught here.
enum BridgeDeviceName {
    /// The trimmed name, or `BridgeClientError.invalidDeviceName`.
    static func validated(_ name: String) throws -> String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...80).contains(trimmed.utf16.count) else { throw BridgeClientError.invalidDeviceName }
        var visible = false
        for scalar in trimmed.unicodeScalars {
            switch scalar.properties.generalCategory {
            case .control, .lineSeparator, .paragraphSeparator:
                throw BridgeClientError.invalidDeviceName
            case .format:
                // Zero-width joiners stay because some scripts need them. Other format characters reorder or hide text.
                if scalar.value != 0x200C && scalar.value != 0x200D { throw BridgeClientError.invalidDeviceName }
            case .spaceSeparator, .nonspacingMark, .spacingMark, .enclosingMark:
                break
            default:
                visible = true
            }
        }
        guard visible else { throw BridgeClientError.invalidDeviceName }
        return trimmed
    }
}
