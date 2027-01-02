import Foundation

/// A failure from the errors contract (`contracts/schemas/errors.schema.json`) as SimBridge sent it.
/// `code` and `remedy` are kept as sent, so a value this client does not know is not lost.
public struct BridgeWireError: Equatable, Sendable {
    public var code: String
    public var remedy: String
    public var supportReference: String?
    public var httpStatus: Int
    /// Seconds from `Retry-After`, when the response carried it.
    public var retryAfter: TimeInterval?

    public init(
        code: String, remedy: String, supportReference: String? = nil, httpStatus: Int, retryAfter: TimeInterval? = nil
    ) {
        self.code = code
        self.remedy = remedy
        self.supportReference = supportReference
        self.httpStatus = httpStatus
        self.retryAfter = retryAfter
    }

    /// A response that is not an errors-contract document. Clients show the `internal` message for it.
    static func unreadable(httpStatus: Int, retryAfter: TimeInterval? = nil) -> BridgeWireError {
        BridgeWireError(code: "internal", remedy: "none", httpStatus: httpStatus, retryAfter: retryAfter)
    }

    /// Reads an errors-contract body: `schemaVersion`, `code`, `remedy` and an optional `supportRef`, nothing else.
    /// Returns `nil` when the body is anything else. An unknown `code` or `remedy` is kept, not rejected, because the
    /// contract can grow and the authored-message lookup already maps an unknown code to `internal`.
    static func parse(_ data: Data, httpStatus: Int, retryAfter: TimeInterval?) -> BridgeWireError? {
        guard let value = try? JSONValue.parse(data), case .object(let object) = value,
            case .string(let version)? = object["schemaVersion"], BridgeJSON.majorVersionIsSupported(version),
            case .string(let code)? = object["code"], case .string(let remedy)? = object["remedy"]
        else { return nil }
        var reference: String?
        if let ref = object["supportRef"] {
            guard case .string(let text) = ref, text.utf8.count == 8,
                text.utf8.allSatisfy({ ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x30 && $0 <= 0x39) })
            else { return nil }
            reference = text
        }
        guard Set(object.keys).isSubset(of: ["schemaVersion", "code", "remedy", "supportRef"]) else { return nil }
        return BridgeWireError(
            code: code, remedy: remedy, supportReference: reference, httpStatus: httpStatus, retryAfter: retryAfter)
    }
}

/// Why an invite could not be read.
public enum BridgeInviteProblem: Equatable, Sendable {
    case notJSON
    case unsupportedVersion
    /// A member is missing, has the wrong type or breaks the `pairing` invite schema. The name is the member.
    case invalidMember(String)
}

/// Every way a SimBridge client operation fails. There is no text here: map `errorCode` and `remedy` to the
/// authored strings in `AuthoredMessages`.
public enum BridgeClientError: Error, Equatable, Sendable {
    /// SimBridge answered with an errors-contract document.
    case bridge(BridgeWireError)
    /// The certificate on the connection is not the one this connection is pinned to.
    case certificateMismatch
    /// No usable connection to SimBridge (no route, refused, timed out, or the connection dropped).
    case unreachable
    /// SimBridge answered with something that breaks the contract for that endpoint.
    case invalidResponse
    case invalidInvite(BridgeInviteProblem)
    /// The invite's own expiry time has passed on this device's clock.
    case inviteExpired
    case invalidManualCode
    /// The device name would be refused by SimBridge (empty, over 80 UTF-16 units, or with control characters).
    case invalidDeviceName
    /// The invite carries no address and none was given.
    case missingEndpoint
    /// The pilot did not approve within the time this client waits.
    case approvalTimedOut
    /// A downloaded file's SHA-256 is not the expected one. The file was discarded.
    case hashMismatch(expected: String, actual: String)
    /// A local value was refused before anything was sent (a folder path or a hash in the wrong form).
    case invalidArgument(String)
    /// The system could not give this client a random value, a key or storage. Nothing was sent.
    case internalFailure

    /// The errors-contract code to show through `AuthoredMessages.message(for:)`.
    public var errorCode: ErrorCode {
        switch self {
        case .bridge(let wire): ErrorCode(rawValue: wire.code) ?? .internal
        case .certificateMismatch: .bridgeCertificateMismatch
        case .unreachable: .bridgeUnreachable
        case .invalidResponse, .internalFailure, .invalidArgument, .invalidDeviceName, .invalidManualCode: .internal
        case .invalidInvite(.unsupportedVersion): .unsupportedSchemaVersion
        case .invalidInvite: .internal
        case .inviteExpired: .inviteExpired
        case .missingEndpoint: .internal
        case .approvalTimedOut: .deviceNotApproved
        case .hashMismatch: .assetHashMismatch
        }
    }

    /// The action to offer, or `nil` when there is none.
    public var remedy: Remedy? {
        switch self {
        case .bridge(let wire): Remedy(rawValue: wire.remedy)
        case .certificateMismatch: .repairPairing
        case .unreachable: .retry
        case .invalidResponse, .internalFailure: .contactSupport
        case .invalidInvite, .inviteExpired, .missingEndpoint, .approvalTimedOut: .pairAgain
        case .invalidManualCode, .invalidDeviceName, .invalidArgument: nil
        case .hashMismatch: .redownload
        }
    }

    public var supportReference: String? {
        if case .bridge(let wire) = self { return wire.supportReference }
        return nil
    }
}

/// JSON reading helpers shared by the wire decoders.
enum BridgeJSON {
    /// `^[0-9]+\.[0-9]+$` with major version 1, which is the only one this client reads.
    static func majorVersionIsSupported(_ version: String) -> Bool {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 } })
        else { return false }
        return parts[0].drop(while: { $0 == "0" }) == "1"
    }

    /// The schema version is well formed but its major version is not 1.
    static func hasUnsupportedMajor(_ version: String) -> Bool {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 } })
        else { return false }
        return parts[0].drop(while: { $0 == "0" }) != "1"
    }

    static func object(_ data: Data) -> [String: JSONValue]? {
        guard let value = try? JSONValue.parse(data), case .object(let object) = value else { return nil }
        return object
    }

    static func string(_ object: [String: JSONValue], _ key: String) -> String? {
        if case .string(let text)? = object[key] { return text }
        return nil
    }

    static func bool(_ object: [String: JSONValue], _ key: String) -> Bool? {
        if case .bool(let flag)? = object[key] { return flag }
        return nil
    }

    /// A JSON number that is a whole number inside the range Swift doubles hold exactly.
    static func integer(_ value: JSONValue?) -> Int64? {
        guard case .number(let number)? = value, number.isFinite, number == number.rounded(.towardZero),
            abs(number) <= 9_007_199_254_740_991
        else { return nil }
        return Int64(number)
    }

    /// The `timestamp` definition: RFC 3339 date-time with an explicit offset.
    static func isTimestamp(_ text: String) -> Bool {
        InstantParser.epochMilliseconds(text) != nil
    }

    /// Serializes a request body with stable key order.
    static func encode(_ object: [String: Any]) throws -> Data {
        guard JSONSerialization.isValidJSONObject(object) else { throw BridgeClientError.internalFailure }
        return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
    }
}
