import Foundation

// Authored English strings for every `errors` contract code and remedy, and for every telemetry
// display state (R20.3, design section 8). They live in Resources/Localizable.xcstrings under the
// same keys as the TypeScript map and the Windows Messages.resx. The contract carries codes only,
// so no server text is ever shown. An unknown code maps to the authored `internal` message.

/// Values of `code` in errors.schema.json. Tests compare this list with the schema.
public enum ErrorCode: String, CaseIterable, Sendable {
    case unsupportedSchemaVersion = "unsupported_schema_version"
    case inviteExpired = "invite_expired"
    case inviteUsed = "invite_used"
    case deviceNotApproved = "device_not_approved"
    case deviceRevoked = "device_revoked"
    case bridgeUnreachable = "bridge_unreachable"
    case bridgeCertificateMismatch = "bridge_certificate_mismatch"
    case simulatorDisconnected = "simulator_disconnected"
    case simulatorPaused = "simulator_paused"
    case telemetryStale = "telemetry_stale"
    case permissionDenied = "permission_denied"
    case firewallBlocked = "firewall_blocked"
    case assetMissing = "asset_missing"
    case assetHashMismatch = "asset_hash_mismatch"
    case assetRightsDenied = "asset_rights_denied"
    case packUpdateFailed = "pack_update_failed"
    case storageQuotaExceeded = "storage_quota_exceeded"
    case storageEvicted = "storage_evicted"
    case calibrationInvalid = "calibration_invalid"
    case calibrationEditionMismatch = "calibration_edition_mismatch"
    case matchServiceUnavailable = "match_service_unavailable"
    case matchResultInvalid = "match_result_invalid"
    case providerUnavailable = "provider_unavailable"
    case providerStale = "provider_stale"
    case syncAccountMismatch = "sync_account_mismatch"
    case syncConflict = "sync_conflict"
    case syncOffline = "sync_offline"
    case rateLimited = "rate_limited"
    case `internal` = "internal"
}

/// Values of `remedy` in errors.schema.json. Tests compare this list with the schema.
public enum Remedy: String, CaseIterable, Sendable {
    case retry
    case openSettings = "open_settings"
    case repairPairing = "repair_pairing"
    case pairAgain = "pair_again"
    case locatePDF = "locate_pdf"
    case importPDF = "import_pdf"
    case linkManually = "link_manually"
    case freeStorage = "free_storage"
    case redownload
    case signIn = "sign_in"
    case contactSupport = "contact_support"
    case none
}

/// Telemetry as displayed. `live`, `paused` and `disconnected` come from SimBridge on the wire, and
/// `disconnected` means the simulator is disconnected. `stale` and `bridgeUnreachable` are derived by
/// clients (from receipt time and from the connection to SimBridge) and are never on the wire.
public enum TelemetryDisplay: Equatable, Sendable {
    case live
    case paused
    case disconnected
    case bridgeUnreachable
    /// The measured age of the last position, in whole seconds.
    case stale(ageSeconds: Int)

    /// Names of the display states. Tests compare this list with telemetry.schema.json plus `stale` and `bridge_unreachable`.
    public static let stateNames: [String] = ["live", "paused", "stale", "disconnected", "bridge_unreachable"]

    public var stateName: String {
        switch self {
        case .live: "live"
        case .paused: "paused"
        case .stale: "stale"
        case .disconnected: "disconnected"
        case .bridgeUnreachable: "bridge_unreachable"
        }
    }
}

public enum AuthoredMessages {
    /// Returned only when the catalog cannot supply even the `internal` message. Tests assert that it
    /// equals the catalog text for `error.code.internal`.
    static let lastResortMessage = "SimPlate ran into an unexpected problem."

    /// Marks a missing entry. `Bundle.localizedString` returns this value instead of the key.
    private static let missingMarker = "\u{1}missing-catalog-entry"

    /// The catalog entry for a key, or nil when the entry is missing or empty.
    static func entry(_ key: String, in bundle: Bundle = .module) -> String? {
        let text = bundle.localizedString(forKey: key, value: missingMarker, table: nil)
        return text == missingMarker || text.isEmpty ? nil : text
    }

    /// Looks a key up in the string catalog. A missing entry never shows as a raw key: it returns the
    /// authored `internal` message, and the catalog tests fail on the gap.
    static func string(_ key: String, in bundle: Bundle = .module) -> String {
        entry(key, in: bundle)
            ?? entry("error.code.\(ErrorCode.internal.rawValue)", in: bundle)
            ?? lastResortMessage
    }

    /// The locale used to format numbers and to pick plural forms. Only English text exists, and the
    /// bundle resolves to it whatever the device language is. The device locale must not decide the
    /// plural form, because English text has to follow English rules (fr_FR treats 0 as singular, and
    /// ja_JP has no plural). en_US_POSIX applies English plural rules and prints plain Latin digits
    /// without grouping, as the web and Windows catalogs do. A test fails when a second localization
    /// is added, so this choice is revisited then.
    static let catalogLocale = Locale(identifier: "en_US_POSIX")

    public static func message(for code: ErrorCode) -> String {
        string("error.code.\(code.rawValue)")
    }

    /// Text for a code from the wire. A code this client does not know gets the `internal` message.
    public static func message(forWireCode code: String) -> String {
        message(for: ErrorCode(rawValue: code) ?? .internal)
    }

    /// Label for a remedy, or nil for `none`: there is no action to offer, so nothing is shown.
    public static func label(for remedy: Remedy) -> String? {
        remedy == .none ? nil : string("error.remedy.\(remedy.rawValue)")
    }

    /// Label for a remedy from the wire. `none` and a remedy this client does not know have no label: nil.
    public static func label(forWireRemedy remedy: String) -> String? {
        Remedy(rawValue: remedy).flatMap { label(for: $0) }
    }

    public static func supportReference(_ ref: String) -> String {
        String(format: string("error.supportRef"), locale: catalogLocale, ref)
    }

    /// Text for a telemetry display state. Stale text is built from the measured age.
    /// A negative age is treated as zero.
    public static func text(for display: TelemetryDisplay) -> String {
        switch display {
        case .live, .paused, .disconnected, .bridgeUnreachable:
            return string("telemetry.state.\(display.stateName)")
        case .stale(let ageSeconds):
            // The catalog entry has plural variations, resolved from the integer argument.
            return String(format: string("telemetry.state.stale"), locale: catalogLocale, max(0, ageSeconds))
        }
    }
}
