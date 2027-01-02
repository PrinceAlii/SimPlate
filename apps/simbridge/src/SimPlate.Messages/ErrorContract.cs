namespace SimPlate.Messages;

// Authored English strings for every `errors` contract code and remedy, and for every telemetry
// display state (R20.3, design section 8). They live in Resources/Messages.resx under the same
// keys as the TypeScript map and the iOS Localizable.xcstrings. The contract carries codes only,
// so no server text is ever shown. An unknown code maps to the authored `internal` message.

/// <summary>Values of <c>code</c> in errors.schema.json. Tests compare this enum with the schema.</summary>
public enum ErrorCode
{
    UnsupportedSchemaVersion, InviteExpired, InviteUsed, DeviceNotApproved,
    DeviceRevoked, BridgeUnreachable, BridgeCertificateMismatch, SimulatorDisconnected,
    SimulatorPaused, TelemetryStale, PermissionDenied, FirewallBlocked,
    AssetMissing, AssetHashMismatch, AssetRightsDenied, PackUpdateFailed,
    StorageQuotaExceeded, StorageEvicted, CalibrationInvalid, CalibrationEditionMismatch,
    MatchServiceUnavailable, MatchResultInvalid, ProviderUnavailable, ProviderStale,
    SyncAccountMismatch, SyncConflict, SyncOffline, RateLimited, Internal,
}

/// <summary>Values of <c>remedy</c> in errors.schema.json. Tests compare this enum with the schema.</summary>
public enum Remedy
{
    Retry, OpenSettings, RepairPairing, PairAgain, LocatePdf, ImportPdf,
    LinkManually, FreeStorage, Redownload, SignIn, ContactSupport, None,
}

/// <summary>
/// Names of the telemetry states as displayed. <c>Live</c>, <c>Paused</c> and <c>Disconnected</c> come from SimBridge on the wire,
/// and <c>Disconnected</c> means the simulator is disconnected. <c>Stale</c> and <c>BridgeUnreachable</c> are derived by clients
/// (from receipt time and from the connection to SimBridge) and are never on the wire.
/// </summary>
public enum TelemetryState { Live, Paused, Stale, Disconnected, BridgeUnreachable }

public static class Wire
{
    /// <summary>The contract spelling of an enum member, for example <c>BridgeUnreachable</c> to <c>bridge_unreachable</c>.</summary>
    public static string Name<T>(T value) where T : struct, Enum =>
        System.Text.RegularExpressions.Regex.Replace(value.ToString(), "(?<!^)([A-Z])", "_$1").ToLowerInvariant();

    public static bool TryParse<T>(string? wire, out T value) where T : struct, Enum
    {
        foreach (var candidate in Enum.GetValues<T>())
        {
            if (string.Equals(Name(candidate), wire, StringComparison.Ordinal)) { value = candidate; return true; }
        }
        value = default;
        return false;
    }
}
