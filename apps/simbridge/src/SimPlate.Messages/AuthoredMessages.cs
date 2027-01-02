using System.Globalization;
using System.Resources;

namespace SimPlate.Messages;

public static class AuthoredMessages
{
    private static readonly ResourceManager Resources =
        new("SimPlate.Messages.Resources.Messages", typeof(AuthoredMessages).Assembly);

    /// <summary>Looks a key up in Messages.resx. A missing key throws, so a gap fails a test instead of showing other text.</summary>
    internal static string Get(string key) =>
        Resources.GetString(key, CultureInfo.CurrentUICulture)
        ?? throw new KeyNotFoundException($"Messages.resx has no entry for '{key}'.");

    public static string Message(ErrorCode code) => Get($"error.code.{Wire.Name(code)}");

    /// <summary>Text for a code from the wire. A code this client does not know gets the <c>internal</c> message.</summary>
    public static string MessageForWireCode(string? code) =>
        Message(Wire.TryParse<ErrorCode>(code, out var known) ? known : ErrorCode.Internal);

    /// <summary>Label for a remedy, or null for <c>None</c>: there is no action to offer, so nothing is shown.</summary>
    public static string? Label(Remedy remedy) => remedy == Remedy.None ? null : Get($"error.remedy.{Wire.Name(remedy)}");

    /// <summary>Label for a remedy from the wire. <c>none</c> and a remedy this client does not know have no label: null.</summary>
    public static string? LabelForWireRemedy(string? remedy) =>
        Wire.TryParse<Remedy>(remedy, out var known) ? Label(known) : null;

    public static string SupportReference(string supportRef) =>
        string.Format(CultureInfo.CurrentUICulture, Get("error.supportRef"), supportRef);

    /// <summary>Text for live, paused, disconnected or bridge unreachable. Stale needs a measured age, see <see cref="Stale"/>.</summary>
    public static string Telemetry(TelemetryState state) => state switch
    {
        TelemetryState.Live => Get("telemetry.state.live"),
        TelemetryState.Paused => Get("telemetry.state.paused"),
        TelemetryState.Disconnected => Get("telemetry.state.disconnected"),
        TelemetryState.BridgeUnreachable => Get("telemetry.state.bridge_unreachable"),
        TelemetryState.Stale => throw new ArgumentException("Stale text is built from the measured age. Use Stale(ageSeconds).", nameof(state)),
        _ => throw new ArgumentOutOfRangeException(nameof(state)),
    };

    /// <summary>Stale text from the measured age in whole seconds. A negative age is treated as zero.</summary>
    public static string Stale(int ageSeconds)
    {
        var whole = Math.Max(0, ageSeconds);
        var key = whole == 1 ? "telemetry.state.stale.one" : "telemetry.state.stale.other";
        return string.Format(CultureInfo.CurrentUICulture, Get(key), whole);
    }
}
