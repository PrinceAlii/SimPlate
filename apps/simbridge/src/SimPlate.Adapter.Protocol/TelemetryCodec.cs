using System.Text.Json;
using System.Text.Json.Nodes;
using SimPlate.Contracts;

namespace SimPlate.Adapter.Protocol;

/// <summary>Converts between <see cref="TelemetrySnapshot"/> and the telemetry contract. Every document in either direction is validated against the schema.</summary>
public static class TelemetryCodec
{
    public const string SchemaVersion = "1.0";

    /// <summary>Builds the contract document. Throws <see cref="ArgumentException"/> when the snapshot would not validate, so an invalid document is never sent.</summary>
    public static JsonObject ToNode(TelemetrySnapshot s)
    {
        var o = new JsonObject
        {
            ["schemaVersion"] = SchemaVersion,
            ["sessionId"] = s.SessionId,
            ["seq"] = s.Seq,
            ["bridgeTime"] = FormatTime(s.BridgeTime),
        };
        if (s.SimTime is { } sim) o["simTime"] = FormatTime(sim);
        o["simulator"] = Name(s.Simulator);
        o["state"] = Name(s.State);
        if (s.Event is { } e) o["event"] = Name(e);
        if (s.Full) o["full"] = true;
        if (s.Position is { } p)
        {
            var pos = new JsonObject { ["lat"] = Finite(p.Lat), ["lon"] = Finite(p.Lon) };
            Put(pos, "altitudeFtMsl", p.AltitudeFtMsl);
            Put(pos, "headingDegTrue", p.HeadingDegTrue);
            Put(pos, "trackDegTrue", p.TrackDegTrue);
            Put(pos, "groundSpeedKt", p.GroundSpeedKt);
            Put(pos, "verticalSpeedFpm", p.VerticalSpeedFpm);
            o["position"] = pos;
        }
        // Validate the text that goes on the wire. The validator reads numbers from parsed nodes, not from
        // nodes built in memory, so a long such as seq must be round-tripped first.
        var result = ContractSchemas.Validator.Validate("telemetry", o.ToJsonString());
        if (!result.IsValid)
            throw new ArgumentException("telemetry snapshot does not satisfy the contract: " + string.Join("; ", result.Errors), nameof(s));
        return o;
    }

    public static string Serialize(TelemetrySnapshot s) => ToNode(s).ToJsonString();

    /// <summary>Validates <paramref name="doc"/> and maps it. On failure <paramref name="result"/> carries the contract error code.</summary>
    public static bool TryFromNode(JsonNode? doc, out TelemetrySnapshot? snapshot, out ValidationResult result)
    {
        snapshot = null;
        result = ContractSchemas.Validator.Validate("telemetry", doc);
        if (!result.IsValid) return false;
        var o = (JsonObject)doc!;
        if (!TryTime(o["bridgeTime"], out var bridge) || !TryTimeOptional(o["simTime"], out var simTime))
        {
            result = new ValidationResult(ValidationCodes.InvalidDocument, ["/ has a time that cannot be read"]);
            return false;
        }
        try
        {
            Position? position = null;
            if (o["position"] is JsonObject po)
                position = new Position(
                    po["lat"]!.GetValue<double>(), po["lon"]!.GetValue<double>(),
                    Opt(po, "altitudeFtMsl"), Opt(po, "headingDegTrue"), Opt(po, "trackDegTrue"),
                    Opt(po, "groundSpeedKt"), Opt(po, "verticalSpeedFpm"));
            snapshot = new TelemetrySnapshot(
                o["sessionId"]!.GetValue<string>(), o["seq"]!.GetValue<long>(), bridge, simTime,
                ParseSimulator(o["simulator"]!.GetValue<string>()), ParseState(o["state"]!.GetValue<string>()),
                o["event"] is { } ev ? ParseEvent(ev.GetValue<string>()) : null,
                o["full"] is { } f && f.GetValue<bool>(), position);
            return true;
        }
        catch (Exception e) when (e is FormatException or InvalidOperationException or OverflowException)
        {
            // Valid by the schema but not representable, such as a sequence number beyond 64 bits.
            result = new ValidationResult(ValidationCodes.InvalidDocument, ["/ has a number that cannot be read"]);
            return false;
        }
    }

    public static bool TryParse(string json, out TelemetrySnapshot? snapshot, out ValidationResult result)
    {
        JsonNode? doc;
        try
        {
            doc = JsonNode.Parse(json);
        }
        catch (JsonException)
        {
            snapshot = null;
            result = new ValidationResult(ValidationCodes.InvalidDocument, ["/ is not valid JSON"]);
            return false;
        }
        return TryFromNode(doc, out snapshot, out result);
    }

    public static string Name(Simulator s) => s switch
    {
        Simulator.Msfs2020 => "msfs2020",
        Simulator.Msfs2024 => "msfs2024",
        _ => throw new ArgumentOutOfRangeException(nameof(s)),
    };

    public static string Name(SimState s) => s switch
    {
        SimState.Live => "live",
        SimState.Paused => "paused",
        SimState.Disconnected => "disconnected",
        _ => throw new ArgumentOutOfRangeException(nameof(s)),
    };

    public static string Name(TelemetryEvent e) => e switch
    {
        TelemetryEvent.Slew => "slew",
        TelemetryEvent.Teleport => "teleport",
        TelemetryEvent.SessionChange => "session_change",
        _ => throw new ArgumentOutOfRangeException(nameof(e)),
    };

    private static Simulator ParseSimulator(string s) => s == "msfs2020" ? Simulator.Msfs2020 : Simulator.Msfs2024;

    private static SimState ParseState(string s) => s switch
    {
        "live" => SimState.Live,
        "paused" => SimState.Paused,
        _ => SimState.Disconnected,
    };

    private static TelemetryEvent ParseEvent(string s) => s switch
    {
        "slew" => TelemetryEvent.Slew,
        "teleport" => TelemetryEvent.Teleport,
        _ => TelemetryEvent.SessionChange,
    };

    private static string FormatTime(DateTimeOffset t) => WireTime.Format(t);

    private static bool TryTime(JsonNode? n, out DateTimeOffset t)
    {
        t = default;
        return n is JsonValue v && v.TryGetValue<string>(out var s) && WireTime.TryParse(s, out t);
    }

    private static bool TryTimeOptional(JsonNode? n, out DateTimeOffset? t)
    {
        t = null;
        if (n is null) return true;
        if (!TryTime(n, out var parsed)) return false;
        t = parsed;
        return true;
    }

    private static double Finite(double d) =>
        double.IsFinite(d) ? d : throw new ArgumentException("telemetry values must be finite numbers");

    private static void Put(JsonObject o, string key, double? v)
    {
        if (v is { } d) o[key] = Finite(d);
    }

    private static double? Opt(JsonObject o, string key) => o[key] is { } n ? n.GetValue<double>() : null;
}
