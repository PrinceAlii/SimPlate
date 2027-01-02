import Foundation

/// The pairing invite a SimBridge shows as a QR code: the `invite` document in `pairing.schema.json`.
///
/// The invite is a secret for one pairing. It carries the SHA-256 fingerprint of the bridge's certificate, which
/// this client pins for the redeem request and every later connection.
public struct BridgeInvite: Equatable, Sendable {
    public let inviteID: String
    /// The pairing secret for a QR redeem. Sent to the bridge as it is.
    public let nonce: String
    /// Expiry as epoch milliseconds, judged on this device's clock.
    public let expiresAtMilliseconds: Int
    /// 64 lower-case hex characters.
    public let bridgeFingerprint: String
    /// The address in the invite, or `nil` when the bridge did not put one there.
    public let endpoint: URL?

    /// Reads the text a QR code carries. Anything the `invite` schema does not allow is refused, including members it does
    /// not list. A `lanEndpoint` is taken as `https://host:port`, with or without the scheme.
    public static func parse(_ text: String) throws -> BridgeInvite {
        try parse(Data(text.trimmingCharacters(in: .whitespacesAndNewlines).utf8))
    }

    public static func parse(_ data: Data) throws -> BridgeInvite {
        guard let value = try? JSONValue.parse(data), case .object(let object) = value else {
            throw BridgeClientError.invalidInvite(.notJSON)
        }
        func invalid(_ member: String) -> BridgeClientError { .invalidInvite(.invalidMember(member)) }

        guard let version = BridgeJSON.string(object, "schemaVersion"), version.utf8.count <= 16 else {
            throw invalid("schemaVersion")
        }
        if BridgeJSON.hasUnsupportedMajor(version) { throw BridgeClientError.invalidInvite(.unsupportedVersion) }
        guard BridgeJSON.majorVersionIsSupported(version) else { throw invalid("schemaVersion") }
        guard BridgeJSON.string(object, "kind") == "invite" else { throw invalid("kind") }
        let allowed: Set<String> = [
            "schemaVersion", "kind", "inviteId", "nonce", "expiresAt", "singleUse", "bridgeFingerprint", "lanEndpoint",
        ]
        if let extra = object.keys.sorted().first(where: { !allowed.contains($0) }) { throw invalid(extra) }

        // The server reads the id up to 64 UTF-16 units and the nonce up to 128, and the schema asks for at least 6 and 16.
        guard let inviteID = BridgeJSON.string(object, "inviteId"),
            BridgeEncoding.isBase64URL(inviteID, lengths: 6...64)
        else {
            throw invalid("inviteId")
        }
        guard let nonce = BridgeJSON.string(object, "nonce"), (16...128).contains(nonce.utf16.count) else {
            throw invalid("nonce")
        }
        guard let expiresAt = BridgeJSON.string(object, "expiresAt"),
            let expiresMs = InstantParser.epochMilliseconds(expiresAt)
        else { throw invalid("expiresAt") }
        guard BridgeJSON.bool(object, "singleUse") == true else { throw invalid("singleUse") }
        guard let fingerprint = BridgeJSON.string(object, "bridgeFingerprint"), BridgeEncoding.isSHA256Hex(fingerprint)
        else {
            throw invalid("bridgeFingerprint")
        }
        var endpoint: URL?
        if let raw = object["lanEndpoint"] {
            guard case .string(let text) = raw, let url = BridgeEndpoint.parse(text) else {
                throw invalid("lanEndpoint")
            }
            endpoint = url
        }
        return BridgeInvite(
            inviteID: inviteID, nonce: nonce, expiresAtMilliseconds: expiresMs, bridgeFingerprint: fingerprint,
            endpoint: endpoint)
    }

    /// True once `now` is at or past the invite's expiry. The bridge decides for itself, so this only saves a request.
    public func isExpired(at now: Date) -> Bool {
        now.timeIntervalSince1970 * 1000 >= Double(expiresAtMilliseconds)
    }
}

/// A bridge address: HTTPS, a host and a port, nothing else.
public enum BridgeEndpoint {
    /// The port SimBridge listens on unless its settings say otherwise.
    public static let defaultPort = 47651

    /// Accepts `https://host:port` and `host:port`. The host is a name, an IPv4 address or a bracketed IPv6 address.
    /// A user name, path, query or fragment makes the address unusable, because it would be sent with the credential.
    ///
    /// - Parameter defaultPort: The port to use when the text names none. SimBridge listens on one fixed port (47651 by default),
    ///   so a pilot can type just the computer's address. Without it, a missing port means the HTTPS default.
    public static func parse(_ text: String, defaultPort: Int? = nil) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 255 else { return nil }
        let candidate = trimmed.contains("://") ? trimmed : "https://" + trimmed
        guard let components = URLComponents(string: candidate), components.scheme?.lowercased() == "https",
            let host = components.host, !host.isEmpty, components.user == nil, components.password == nil,
            components.query == nil, components.fragment == nil, components.path.isEmpty || components.path == "/"
        else { return nil }
        if let port = components.port, !(1...65535).contains(port) { return nil }
        var normalized = URLComponents()
        normalized.scheme = "https"
        normalized.host = host
        normalized.port = components.port ?? defaultPort.flatMap { (1...65535).contains($0) ? $0 : nil }
        return normalized.url
    }
}

/// The eight-character code a pilot can type when the QR code cannot be scanned.
///
/// SimBridge shows it as `ABCD-EFGH`. The alphabet has no `0`, `1`, `I`, `L` or `O`. The code does not say where the bridge is,
/// so typing it also needs an address, and the fingerprint is not known until the connection is made, which is why the
/// pilot compares the six-digit string on both screens.
public struct BridgeManualCode: Equatable, Sendable {
    static let alphabet = Set("23456789ABCDEFGHJKMNPQRSTUVWXYZ")
    static let length = 8

    /// The code as it goes on the wire and into the authentication string: upper case, no hyphen, no spaces.
    public let canonical: String

    /// Reads what the pilot typed. Case, spaces, hyphens and the dashes a keyboard may substitute are ignored.
    /// `nil` unless eight characters from the bridge's alphabet remain.
    public init?(_ typed: String) {
        let separators = CharacterSet.whitespacesAndNewlines
            .union(CharacterSet(charactersIn: "-\u{2010}\u{2011}\u{2012}\u{2013}\u{2014}\u{2212}"))
        let cleaned = typed.unicodeScalars.filter { !separators.contains($0) }.map { Character($0) }
        let upper = String(cleaned).uppercased()
        guard upper.count == Self.length, upper.allSatisfy({ Self.alphabet.contains($0) }) else { return nil }
        canonical = upper
    }

    /// `ABCD-EFGH`, as the bridge shows it.
    public var display: String { String(canonical.prefix(4)) + "-" + String(canonical.suffix(4)) }
}
