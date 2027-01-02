using System.Text.Json;
using System.Xml.Linq;
using SimPlate.Messages;

namespace SimPlate.Messages.Tests;

/// <summary>
/// Reads Messages.resx and the contract schemas in place. The contracts directory comes from
/// SIMPLATE_CONTRACTS_DIR or from walking up from the test binary, as in SimPlate.Contracts.Tests.
/// </summary>
internal static class MessageCatalog
{
    public static readonly string ContractsDir = LocateContracts();

    private static readonly string ResxPath = LocateResx();

    private static string LocateContracts()
    {
        var env = Environment.GetEnvironmentVariable("SIMPLATE_CONTRACTS_DIR");
        if (!string.IsNullOrEmpty(env)) return env;
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
        {
            var candidate = Path.Combine(d.FullName, "contracts");
            if (Directory.Exists(Path.Combine(candidate, "schemas"))) return candidate;
        }
        throw new DirectoryNotFoundException("contracts/schemas not found above " + AppContext.BaseDirectory);
    }

    private static string LocateResx()
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
        {
            var candidate = Path.Combine(d.FullName, "src", "SimPlate.Messages", "Resources", "Messages.resx");
            if (File.Exists(candidate)) return candidate;
        }
        throw new FileNotFoundException("src/SimPlate.Messages/Resources/Messages.resx not found above " + AppContext.BaseDirectory);
    }

    /// <summary>Key to English text, in file order. Duplicate keys throw.</summary>
    public static Dictionary<string, string> Entries()
    {
        var doc = XDocument.Load(ResxPath);
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var data in doc.Root!.Elements("data"))
        {
            var name = (string?)data.Attribute("name") ?? throw new InvalidDataException("data element without a name");
            var value = data.Element("value")?.Value ?? "";
            if (!result.TryAdd(name, value)) throw new InvalidDataException($"duplicate key {name}");
        }
        return result;
    }

    private static JsonElement Schema(string name) =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(ContractsDir, "schemas", $"{name}.schema.json"))).RootElement;

    private static string[] EnumValues(string schema, string property)
    {
        var values = Schema(schema).GetProperty("properties").GetProperty(property).GetProperty("enum")
            .EnumerateArray().Select(e => e.GetString()!).ToArray();
        if (values.Length == 0) throw new InvalidDataException($"{schema}.{property} has an empty enum");
        return values;
    }

    public static string[] SchemaErrorCodes() => EnumValues("errors", "code");
    public static string[] SchemaRemedies() => EnumValues("errors", "remedy");

    /// <summary>Display states that clients derive and the wire never carries.</summary>
    public static readonly string[] DerivedTelemetryStates = ["stale", "bridge_unreachable"];

    /// <summary>Wire states in telemetry.schema.json. None of them may be a client-derived state.</summary>
    public static string[] SchemaTelemetryWireStates()
    {
        var wire = EnumValues("telemetry", "state");
        foreach (var derived in DerivedTelemetryStates)
            if (wire.Contains(derived)) throw new InvalidDataException($"telemetry.state must not carry {derived}");
        return wire;
    }

    /// <summary>Wire states plus the derived <c>stale</c> and <c>bridge_unreachable</c>.</summary>
    public static string[] SchemaTelemetryDisplayStates() => [.. SchemaTelemetryWireStates(), .. DerivedTelemetryStates];

    /// <summary>The exact key set Messages.resx must hold, derived from the schemas.</summary>
    public static string[] ExpectedKeys()
    {
        var keys = new List<string>();
        keys.AddRange(SchemaErrorCodes().Select(c => $"error.code.{c}"));
        // The remedy "none" has no label, so it has no resx key.
        keys.AddRange(SchemaRemedies().Where(r => r != "none").Select(r => $"error.remedy.{r}"));
        keys.Add("error.supportRef");
        foreach (var state in SchemaTelemetryDisplayStates())
        {
            if (state == "stale") keys.AddRange(["telemetry.state.stale.one", "telemetry.state.stale.other"]);
            else keys.Add($"telemetry.state.{state}");
        }
        return [.. keys.Order(StringComparer.Ordinal)];
    }

    public static CopyLint.Kind KindOfKey(string key) =>
        key.StartsWith("error.code.", StringComparison.Ordinal) ? CopyLint.Kind.Message : CopyLint.Kind.Label;
}
