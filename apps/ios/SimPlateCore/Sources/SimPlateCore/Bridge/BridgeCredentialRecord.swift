import Foundation

/// What a device keeps after SimBridge approved it: everything needed to connect again without pairing.
///
/// The record holds the credential and the device's private key, so it belongs in `BridgeCredentialStore`, never in
/// `UserDefaults`, a file or a log.
public struct BridgeCredentialRecord: Codable, Equatable, Sendable {
    /// Layout of this record as stored. Bumped when a field changes meaning.
    public var recordVersion: Int
    /// SHA-256 fingerprint of the bridge's certificate, 64 lower-case hex characters. The pin for every later connection,
    /// and the identity of this bridge in a store.
    public var bridgeFingerprint: String
    /// Where the bridge was when pairing finished. An address can change, the fingerprint does not.
    public var endpoint: URL
    public var deviceID: String
    /// `deviceID`, a dot and a secret. Sent as `Authorization: Bearer`.
    public var credential: String
    /// The name the pilot approved.
    public var deviceName: String
    /// RFC 3339 time SimBridge approved this device.
    public var approvedAt: String
    /// Whether remote access was on when the device was approved. The pilot can change it on the bridge later.
    public var remoteAccess: Bool
    /// The device's P-256 key (raw representation). The public half went to the bridge as `publicKey`.
    public var devicePrivateKey: Data

    public static let currentVersion = 1

    public init(
        bridgeFingerprint: String, endpoint: URL, deviceID: String, credential: String, deviceName: String,
        approvedAt: String,
        remoteAccess: Bool, devicePrivateKey: Data, recordVersion: Int = BridgeCredentialRecord.currentVersion
    ) {
        self.recordVersion = recordVersion
        self.bridgeFingerprint = bridgeFingerprint
        self.endpoint = endpoint
        self.deviceID = deviceID
        self.credential = credential
        self.deviceName = deviceName
        self.approvedAt = approvedAt
        self.remoteAccess = remoteAccess
        self.devicePrivateKey = devicePrivateKey
    }
}

extension BridgeCredentialRecord: CustomStringConvertible, CustomDebugStringConvertible {
    /// Secrets never print: a record in a log or a failed assertion shows the ids only.
    public var description: String {
        "BridgeCredentialRecord(deviceID: \(deviceID), bridge: \(bridgeFingerprint.prefix(8)))"
    }

    public var debugDescription: String { description }
}
