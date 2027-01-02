using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Unicode;
using SimPlate.Contracts;

namespace SimPlate.Adapter.Protocol;

public static class AdapterMessageCodec
{
    public const int ProtocolVersion = 1;
    public const int MaxAdapterNameLength = 64;

    public static byte[] Encode(AdapterMessage message)
    {
        var o = message switch
        {
            Hello h => new JsonObject
            {
                ["type"] = "hello",
                ["protocolVersion"] = h.ProtocolVersion,
                ["adapter"] = h.AdapterName,
                ["simulator"] = h.Simulator is { } s ? TelemetryCodec.Name(s) : null,
            },
            Heartbeat => new JsonObject { ["type"] = "heartbeat" },
            TelemetryMessage t => new JsonObject { ["type"] = "telemetry", ["telemetry"] = TelemetryCodec.ToNode(t.Snapshot) },
            AdapterFault f => new JsonObject { ["type"] = "fault", ["error"] = ErrorDocument(f.Code, f.Remedy) },
            RequestFull => new JsonObject { ["type"] = "requestFull" },
            Shutdown => new JsonObject { ["type"] = "shutdown" },
            _ => throw new ArgumentException("unknown message", nameof(message)),
        };
        return Encoding.UTF8.GetBytes(o.ToJsonString());
    }

    /// <summary>
    /// Decodes one payload. Every way a peer can malform it ends as a <see cref="ProtocolException"/>, including the ones
    /// the JSON library reports as other exception types (duplicate keys, invalid UTF-8).
    /// </summary>
    public static AdapterMessage Decode(ReadOnlySpan<byte> payload, AdapterDirection from)
    {
        if (!Utf8.IsValid(payload)) throw new ProtocolException(ProtocolFailure.NotJson, "not UTF-8");
        try
        {
            return DecodeObject(payload, from);
        }
        catch (Exception e) when (e is JsonException or ArgumentException or InvalidOperationException or FormatException)
        {
            throw new ProtocolException(ProtocolFailure.NotJson, "not JSON");
        }
    }

    private static AdapterMessage DecodeObject(ReadOnlySpan<byte> payload, AdapterDirection from)
    {
        var o = JsonNode.Parse(payload) as JsonObject ?? throw new ProtocolException(ProtocolFailure.NotJson, "not an object");
        var type = o["type"] is JsonValue v && v.TryGetValue<string>(out var t) ? t : null;
        var message = type switch
        {
            "hello" => DecodeHello(o),
            "heartbeat" => new Heartbeat(),
            "telemetry" => DecodeTelemetry(o),
            "fault" => DecodeFault(o),
            "requestFull" => new RequestFull(),
            "shutdown" => (AdapterMessage)new Shutdown(),
            _ => throw new ProtocolException(ProtocolFailure.UnknownType, "unknown message type"),
        };
        var allowed = message is RequestFull or Shutdown ? AdapterDirection.CoreToAdapter : AdapterDirection.AdapterToCore;
        return allowed == from ? message : throw new ProtocolException(ProtocolFailure.WrongDirection, type!);
    }

    /// <summary>An errors-contract document for a code and remedy, validated before it is returned.</summary>
    public static JsonObject ErrorDocument(string code, string remedy)
    {
        var doc = new JsonObject { ["schemaVersion"] = "1.0", ["code"] = code, ["remedy"] = remedy };
        var result = ContractSchemas.Validator.Validate("errors", doc);
        return result.IsValid ? doc : throw new ArgumentException("code or remedy is not in the errors contract");
    }

    private static Hello DecodeHello(JsonObject o)
    {
        if (o["protocolVersion"] is not JsonValue pv || !pv.TryGetValue<int>(out var version))
            throw new ProtocolException(ProtocolFailure.InvalidMessage, "hello without protocolVersion");
        if (version != ProtocolVersion)
            throw new ProtocolException(ProtocolFailure.UnsupportedVersion, $"version {version}");
        if (o["adapter"] is not JsonValue av || !av.TryGetValue<string>(out var name)
            || name.Length is 0 or > MaxAdapterNameLength || name.Any(char.IsControl))
            throw new ProtocolException(ProtocolFailure.InvalidMessage, "hello adapter name");
        Simulator? simulator = null;
        if (o["simulator"] is { } sn)
        {
            simulator = sn is JsonValue sv && sv.TryGetValue<string>(out var text)
                ? text switch { "msfs2020" => Simulator.Msfs2020, "msfs2024" => Simulator.Msfs2024, _ => null }
                : null;
            if (simulator is null) throw new ProtocolException(ProtocolFailure.InvalidMessage, "hello simulator");
        }
        return new Hello(version, name, simulator);
    }

    private static TelemetryMessage DecodeTelemetry(JsonObject o)
    {
        if (!TelemetryCodec.TryFromNode(o["telemetry"], out var snapshot, out var result))
            throw new ProtocolException(ProtocolFailure.ContractViolation, "telemetry: " + result.Code);
        return new TelemetryMessage(snapshot!);
    }

    private static AdapterFault DecodeFault(JsonObject o)
    {
        var result = ContractSchemas.Validator.Validate("errors", o["error"]);
        if (!result.IsValid) throw new ProtocolException(ProtocolFailure.ContractViolation, "error: " + result.Code);
        var doc = (JsonObject)o["error"]!;
        return new AdapterFault(doc["code"]!.GetValue<string>(), doc["remedy"]!.GetValue<string>());
    }
}
