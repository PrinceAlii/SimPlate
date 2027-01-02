import Foundation

// Swift port of packages/domain-ts/src/rights.ts. One function decides whether an action on an
// asset is allowed. The default is deny: a missing, malformed, unreviewed or unknown-version
// rights record allows nothing, and only an explicit "allow" for the named action does.

/// An action a rights record can allow. Raw values are the contract's property names.
public enum RightsAction: String, CaseIterable, Sendable {
    case host
    case offlineDownload
    case transfer
    case transform
    case export
}

/// Why an action is not allowed. Map these to the `asset_rights_denied` error code at the boundary.
public enum RightsDenyReason: String, Sendable {
    case noRights = "no_rights"
    case unsupportedSchemaVersion = "unsupported_schema_version"
    case invalidRights = "invalid_rights"
    case unknownAction = "unknown_action"
    case denied
}

public enum RightsDecision: Equatable, Sendable {
    case allowed
    case denied(RightsDenyReason)

    public var isAllowed: Bool { self == .allowed }
}

public enum AssetRights {
    /// The rights schema major version this code understands. Other majors are denied.
    public static let supportedMajorVersion = 1

    /// Explains the decision for `action` on `asset`, a JSON object that carries a `rights` record:
    /// a catalog chart edition, an asset or a provider. The record must be complete to be trusted.
    public static func check(_ asset: JSONValue?, action: String) -> RightsDecision {
        guard let known = RightsAction(rawValue: action) else { return .denied(.unknownAction) }
        guard case .object(let fields)? = asset, case .object(let rights)? = fields["rights"] else {
            return .denied(.noRights)
        }

        guard case .string(let version)? = rights["schemaVersion"], let major = majorVersion(version) else {
            return .denied(.invalidRights)
        }
        if major != String(supportedMajorVersion) { return .denied(.unsupportedSchemaVersion) }

        guard case .string(let sourceRef)? = rights["sourceRef"], !isBlankAsJavaScriptTrims(sourceRef),
            case .string(let reviewedOn)? = rights["reviewedOn"], isDateOnly(reviewedOn),
            RightsAction.allCases.allSatisfy({ isAllowOrDeny(rights[$0.rawValue]) })
        else { return .denied(.invalidRights) }

        return rights[known.rawValue] == .string("allow") ? .allowed : .denied(.denied)
    }

    public static func check(_ asset: JSONValue?, action: RightsAction) -> RightsDecision {
        check(asset, action: action.rawValue)
    }

    /// True only when the asset has a complete, reviewed rights record that allows `action`.
    public static func canDo(_ asset: JSONValue?, _ action: RightsAction) -> Bool {
        check(asset, action: action).isAllowed
    }

    /// True only when the asset has a complete, reviewed rights record that allows the named action.
    public static func canDo(_ asset: JSONValue?, actionNamed action: String) -> Bool {
        check(asset, action: action).isAllowed
    }

    private static func isAllowOrDeny(_ value: JSONValue?) -> Bool {
        value == .string("allow") || value == .string("deny")
    }

    /// The major part of `MAJOR.MINOR` with ASCII digits only, without leading zeros. `nil` otherwise.
    private static func majorVersion(_ text: String) -> String? {
        let parts = text.utf8.split(separator: 0x2E, omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(isASCIIDigit) }) else { return nil }
        let trimmed = parts[0].drop { $0 == 0x30 }
        return trimmed.isEmpty ? "0" : String(decoding: trimmed, as: UTF8.self)
    }

    /// `YYYY-MM-DD` shape only, as in the contract. The calendar is not checked.
    private static func isDateOnly(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        return bytes.count == 10 && readASCIIDigits(bytes, at: 0, count: 4) != nil && bytes[4] == 0x2D
            && readASCIIDigits(bytes, at: 5, count: 2) != nil && bytes[7] == 0x2D
            && readASCIIDigits(bytes, at: 8, count: 2) != nil
    }
}
