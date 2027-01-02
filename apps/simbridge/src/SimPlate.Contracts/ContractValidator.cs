using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace SimPlate.Contracts;

public static class ValidationCodes
{
    public const string UnsupportedSchemaVersion = "unsupported_schema_version";
    public const string InvalidDocument = "invalid_document";
}

/// <summary>Result of validating one document. <see cref="Code"/> is null when the document is valid.</summary>
public sealed record ValidationResult(string? Code, IReadOnlyList<string> Errors)
{
    public bool IsValid => Code is null;
    public static readonly ValidationResult Valid = new(null, Array.Empty<string>());
}

public sealed class ContractSchemaException(string message) : Exception(message);

/// <summary>
/// Validates documents against the JSON Schema 2020-12 files in <c>contracts/schemas</c>.
/// This is an interpreter for the keywords those schemas use, not a general validator (DR-0013).
/// Loading throws on any keyword outside that set, on an unresolvable <c>$ref</c>, and on an
/// invalid <c>pattern</c>, so a schema change that needs more cannot pass silently.
/// </summary>
public sealed class ContractValidator
{
    public static readonly IReadOnlyList<string> SchemaNames =
    [
        "telemetry", "pairing", "catalog", "rights", "flight", "annotation", "manifest", "calibration", "errors",
        "pair-redeem", "pair-ticket", "pair-collect", "pair-credential",
        "telemetry-control", "folder-list", "folder-entries",
        "provider-weather", "provider-network",
        "auth-email-start", "auth-challenge", "auth-sign-in", "auth-session", "account", "account-link", "account-unlink", "account-delete",
        "sync-push", "sync-push-result", "sync-changes", "sync-flight", "sync-flight-list", "sync-plates", "sync-export",
    ];

    private const string SupportedMajor = "1";

    private static readonly HashSet<string> Annotations =
        ["$schema", "$id", "$comment", "title", "description", "default"];

    private static readonly HashSet<string> Assertions =
    [
        "type", "enum", "const", "required", "minimum", "maximum", "exclusiveMinimum",
        "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems",
    ];

    private static readonly HashSet<string> Formats = ["date", "date-time"];

    private sealed record Scope(string Id, JsonNode? Root);

    private readonly Dictionary<string, JsonNode?> _documents = new();
    private readonly Dictionary<string, Regex> _patterns = new();

    public ContractValidator(IEnumerable<JsonNode?> schemaDocuments)
    {
        foreach (var d in schemaDocuments)
        {
            if (d is not JsonObject o || AsString(o["$id"]) is not { } id)
                throw new ContractSchemaException("schema without $id");
            _documents[id] = d;
        }
        foreach (var (id, d) in _documents)
            Verify(d, new Scope(id, d), "#");
    }

    public static ContractValidator FromDirectory(string schemasDirectory)
    {
        var docs = Directory.GetFiles(schemasDirectory, "*.schema.json")
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => JsonNode.Parse(File.ReadAllText(p)))
            .ToList();
        return new ContractValidator(docs);
    }

    public static string SchemaId(string name) => $"https://simplate.app/contracts/{name}.schema.json";

    public ValidationResult Validate(string name, string json)
    {
        JsonNode? doc;
        try
        {
            doc = JsonNode.Parse(json);
        }
        catch (JsonException)
        {
            return new ValidationResult(ValidationCodes.InvalidDocument, ["/ is not valid JSON"]);
        }
        return Validate(name, doc);
    }

    /// <summary>An unknown major version is reported before any structural check.</summary>
    public ValidationResult Validate(string name, JsonNode? doc)
    {
        var id = SchemaId(name);
        if (!_documents.TryGetValue(id, out var schema))
            throw new ContractSchemaException($"schema not loaded: {name}");
        var major = MajorOf(doc);
        if (major is not null && major != SupportedMajor)
            return new ValidationResult(ValidationCodes.UnsupportedSchemaVersion, [$"major {major}"]);
        var errors = new List<string>();
        Check(schema, doc, new Scope(id, schema), "", errors);
        return errors.Count == 0 ? ValidationResult.Valid : new ValidationResult(ValidationCodes.InvalidDocument, errors);
    }

    /// <summary>The major version digits without leading zeros, or null when there is no major.minor string.</summary>
    internal static string? MajorOf(JsonNode? doc)
    {
        if (doc is not JsonObject o || AsString(o["schemaVersion"]) is not { } s) return null;
        var parts = s.Split('.');
        if (parts.Length != 2 || parts.Any(p => p.Length == 0 || !p.All(c => c is >= '0' and <= '9')))
            return null;
        var trimmed = parts[0].TrimStart('0');
        return trimmed.Length == 0 ? "0" : trimmed;
    }

    // Schema checks at load time

    private void Verify(JsonNode? schema, Scope scope, string loc)
    {
        if (IsBool(schema)) return;
        if (schema is not JsonObject o) throw new ContractSchemaException($"{loc} is not a schema");
        foreach (var (key, value) in o)
        {
            var here = $"{loc}/{key}";
            if (Annotations.Contains(key) || Assertions.Contains(key)) continue;
            switch (key)
            {
                case "$defs":
                case "properties":
                    if (value is not JsonObject m) throw new ContractSchemaException(here);
                    foreach (var (k, s) in m) Verify(s, scope, $"{here}/{k}");
                    break;
                case "items":
                case "additionalProperties":
                case "if":
                case "then":
                    Verify(value, scope, here);
                    break;
                case "prefixItems":
                case "allOf":
                case "oneOf":
                    if (value is not JsonArray a) throw new ContractSchemaException(here);
                    for (var i = 0; i < a.Count; i++) Verify(a[i], scope, $"{here}/{i}");
                    break;
                case "$ref":
                    if (AsString(value) is not { } r || Resolve(r, scope) is null)
                        throw new ContractSchemaException($"{here} does not resolve");
                    break;
                case "pattern":
                    if (AsString(value) is not { } p) throw new ContractSchemaException($"{here} is not a valid pattern");
                    try
                    {
                        _patterns[p] = new Regex(EcmaAnchored(p), RegexOptions.CultureInvariant);
                    }
                    catch (ArgumentException)
                    {
                        throw new ContractSchemaException($"{here} is not a valid pattern");
                    }
                    break;
                case "format":
                    if (AsString(value) is not { } f || !Formats.Contains(f))
                        throw new ContractSchemaException($"unsupported keyword format {value} at {loc}");
                    break;
                default:
                    throw new ContractSchemaException($"unsupported keyword {key} at {loc}");
            }
        }
    }

    /// <summary>ECMA-262 <c>$</c> matches only at the end of input. .NET also matches before a final newline.</summary>
    private static string EcmaAnchored(string p)
    {
        if (!p.EndsWith('$')) return p;
        var slashes = p[..^1].Reverse().TakeWhile(c => c == '\\').Count();
        return slashes % 2 == 0 ? p[..^1] + "\\z" : p;
    }

    /// <summary>Resolves a reference to the node it names and the id of the document that holds it.</summary>
    private (JsonNode? Node, string DocId)? Resolve(string reference, Scope from)
    {
        var hash = reference.IndexOf('#');
        var file = hash < 0 ? reference : reference[..hash];
        var fragment = hash < 0 ? "" : reference[(hash + 1)..];
        var docId = from.Id;
        if (file.Length > 0)
        {
            if (file.Contains("://")) docId = file;
            else
            {
                var slash = from.Id.LastIndexOf('/');
                docId = slash >= 0 ? from.Id[..(slash + 1)] + file : file;
            }
        }
        if (!_documents.TryGetValue(docId, out var node)) return null;
        if (fragment.Length == 0) return (node, docId);
        if (!fragment.StartsWith('/')) return null;
        foreach (var raw in fragment[1..].Split('/'))
        {
            var seg = Uri.UnescapeDataString(raw).Replace("~1", "/").Replace("~0", "~");
            switch (node)
            {
                case JsonObject o when o.TryGetPropertyValue(seg, out var next):
                    node = next;
                    break;
                case JsonArray arr when int.TryParse(seg, out var i) && i >= 0 && i < arr.Count:
                    node = arr[i];
                    break;
                default:
                    return null;
            }
        }
        return (node, docId);
    }

    // Validation

    private void Check(JsonNode? schema, JsonNode? value, Scope scope, string path, List<string> errors)
    {
        var at = path.Length == 0 ? "/" : path;
        if (IsBool(schema))
        {
            if (IsFalse(schema)) errors.Add($"{at} is not allowed");
            return;
        }
        if (schema is not JsonObject o) return;
        foreach (var (key, arg) in o)
        {
            switch (key)
            {
                case "$ref":
                    if (AsString(arg) is { } r && Resolve(r, scope) is { } target)
                        // The target is checked against the base of the document that holds it.
                        Check(target.Node, value, new Scope(target.DocId, _documents[target.DocId]), path, errors);
                    break;
                case "type":
                    var wanted = arg switch
                    {
                        JsonArray a => a.Select(x => AsString(x) ?? "").ToArray(),
                        _ => new[] { AsString(arg) ?? "" },
                    };
                    if (!wanted.Any(t => IsType(value, t))) errors.Add($"{at} must be {string.Join(" or ", wanted)}");
                    break;
                case "enum":
                    if (arg is JsonArray choices && !choices.Any(c => Equal(c, value)))
                        errors.Add($"{at} must be one of the allowed values");
                    break;
                case "const":
                    if (!Equal(arg, value)) errors.Add($"{at} must equal the constant");
                    break;
                case "required":
                    if (value is JsonObject req && arg is JsonArray names)
                        foreach (var n in names.Select(AsString).OfType<string>().Where(n => !req.ContainsKey(n)))
                            errors.Add($"{at} must have property {n}");
                    break;
                case "properties":
                    if (value is JsonObject obj && arg is JsonObject props)
                        foreach (var (k, sub) in props)
                            if (obj.TryGetPropertyValue(k, out var v)) Check(sub, v, scope, $"{path}/{k}", errors);
                    break;
                case "additionalProperties":
                    if (value is JsonObject extra)
                    {
                        var known = o["properties"] is JsonObject kp ? kp.Select(x => x.Key).ToHashSet() : [];
                        foreach (var (k, v) in extra.Where(x => !known.Contains(x.Key)))
                        {
                            if (IsFalse(arg)) errors.Add($"{at} must not have additional property {k}");
                            else Check(arg, v, scope, $"{path}/{k}", errors);
                        }
                    }
                    break;
                case "prefixItems":
                    if (value is JsonArray pItems && arg is JsonArray subs)
                        for (var i = 0; i < subs.Count && i < pItems.Count; i++)
                            Check(subs[i], pItems[i], scope, $"{path}/{i}", errors);
                    break;
                case "items":
                    if (value is JsonArray items)
                    {
                        var start = o["prefixItems"] is JsonArray pre ? pre.Count : 0;
                        for (var i = start; i < items.Count; i++)
                        {
                            if (IsFalse(arg)) errors.Add($"{path}/{i} is not allowed");
                            else Check(arg, items[i], scope, $"{path}/{i}", errors);
                        }
                    }
                    break;
                case "minItems":
                    if (value is JsonArray mi && Num(arg) is { } minI && mi.Count < minI) errors.Add($"{at} has too few items");
                    break;
                case "maxItems":
                    if (value is JsonArray ma && Num(arg) is { } maxI && ma.Count > maxI) errors.Add($"{at} has too many items");
                    break;
                case "minLength":
                    if (AsString(value) is { } s1 && Num(arg) is { } minL && Length(s1) < minL) errors.Add($"{at} is too short");
                    break;
                case "maxLength":
                    if (AsString(value) is { } s2 && Num(arg) is { } maxL && Length(s2) > maxL) errors.Add($"{at} is too long");
                    break;
                case "pattern":
                    if (AsString(value) is { } s3 && AsString(arg) is { } pat && !_patterns[pat].IsMatch(s3))
                        errors.Add($"{at} does not match the pattern");
                    break;
                case "format":
                    if (AsString(value) is { } s4 && AsString(arg) is { } fmt && !IsFormat(s4, fmt))
                        errors.Add($"{at} is not a valid {fmt}");
                    break;
                case "minimum":
                    if (Num(value) is { } v1 && Num(arg) is { } n1 && v1 < n1) errors.Add($"{at} is below the minimum");
                    break;
                case "maximum":
                    if (Num(value) is { } v2 && Num(arg) is { } n2 && v2 > n2) errors.Add($"{at} is above the maximum");
                    break;
                case "exclusiveMinimum":
                    if (Num(value) is { } v3 && Num(arg) is { } n3 && v3 <= n3) errors.Add($"{at} must be above the exclusive minimum");
                    break;
                case "exclusiveMaximum":
                    if (Num(value) is { } v4 && Num(arg) is { } n4 && v4 >= n4) errors.Add($"{at} must be below the exclusive maximum");
                    break;
                case "allOf":
                    if (arg is JsonArray all)
                        foreach (var sub in all) Check(sub, value, scope, path, errors);
                    break;
                case "oneOf":
                    if (arg is JsonArray one)
                    {
                        var passing = one.Count(sub =>
                        {
                            var e = new List<string>();
                            Check(sub, value, scope, path, e);
                            return e.Count == 0;
                        });
                        if (passing != 1) errors.Add($"{at} must match exactly one alternative, matched {passing}");
                    }
                    break;
                case "if":
                    var cond = new List<string>();
                    Check(arg, value, scope, path, cond);
                    if (cond.Count == 0 && o.TryGetPropertyValue("then", out var then)) Check(then, value, scope, path, errors);
                    break;
            }
        }
    }

    private static string? AsString(JsonNode? n) =>
        n is JsonValue v && v.GetValueKind() == JsonValueKind.String ? v.GetValue<string>() : null;

    /// <summary>
    /// A JSON number as a double. A node parsed from text converts directly. A node built in code holds
    /// the CLR type it was given (long, int, decimal and so on), and <c>GetValue&lt;double&gt;</c> throws
    /// for those, so they are read through their JSON text instead.
    /// </summary>
    private static double? Num(JsonNode? n)
    {
        if (n is not JsonValue v || v.GetValueKind() != JsonValueKind.Number) return null;
        if (v.TryGetValue<double>(out var d)) return d;
        return double.Parse(v.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture);
    }

    private static bool IsFalse(JsonNode? n) => n is JsonValue v && v.GetValueKind() == JsonValueKind.False;

    private static bool IsBool(JsonNode? n) =>
        n is JsonValue v && v.GetValueKind() is JsonValueKind.True or JsonValueKind.False;

    private static int Length(string s) => s.EnumerateRunes().Count();

    private static JsonValueKind KindOf(JsonNode? n) => n is null ? JsonValueKind.Null : n.GetValueKind();

    private static bool IsType(JsonNode? v, string t) => (KindOf(v), t) switch
    {
        (JsonValueKind.Null, "null") => true,
        (JsonValueKind.True or JsonValueKind.False, "boolean") => true,
        (JsonValueKind.String, "string") => true,
        (JsonValueKind.Array, "array") => true,
        (JsonValueKind.Object, "object") => true,
        (JsonValueKind.Number, "number") => true,
        (JsonValueKind.Number, "integer") => Num(v) is { } d && double.IsFinite(d) && d == Math.Floor(d),
        _ => false,
    };

    private static bool Equal(JsonNode? a, JsonNode? b)
    {
        var ka = KindOf(a);
        if (ka != KindOf(b)) return false;
        switch (ka)
        {
            case JsonValueKind.Number: return Num(a) == Num(b);
            case JsonValueKind.String: return AsString(a) == AsString(b);
            case JsonValueKind.Array:
                var x = (JsonArray)a!;
                var y = (JsonArray)b!;
                return x.Count == y.Count && x.Zip(y).All(p => Equal(p.First, p.Second));
            case JsonValueKind.Object:
                var ox = (JsonObject)a!;
                var oy = (JsonObject)b!;
                return ox.Count == oy.Count && ox.All(p => oy.TryGetPropertyValue(p.Key, out var other) && Equal(p.Value, other));
            default: return true;
        }
    }

    // Formats (RFC 3339)

    private static bool IsFormat(string s, string format) => format switch
    {
        "date" => s.Length == 10 && IsDate(s),
        "date-time" => IsDateTime(s),
        _ => false,
    };

    private static int? Digits(string s, int start, int n)
    {
        if (start + n > s.Length) return null;
        var v = 0;
        for (var i = start; i < start + n; i++)
        {
            if (s[i] is < '0' or > '9') return null;
            v = v * 10 + (s[i] - '0');
        }
        return v;
    }

    private static bool IsDate(string s)
    {
        if (s.Length < 10 || s[4] != '-' || s[7] != '-') return false;
        if (Digits(s, 0, 4) is not { } y || Digits(s, 5, 2) is not { } m || Digits(s, 8, 2) is not { } d) return false;
        if (m is < 1 or > 12) return false;
        var leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
        int[] days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        return d >= 1 && d <= days[m - 1];
    }

    private static bool IsDateTime(string s)
    {
        if (s.Length < 20 || !IsDate(s[..10]) || (s[10] != 'T' && s[10] != 't')) return false;
        if (Digits(s, 11, 2) is not { } hh || s[13] != ':' || Digits(s, 14, 2) is not { } mm
            || s[16] != ':' || Digits(s, 17, 2) is not { } ss || hh > 23 || mm > 59 || ss > 60) return false;
        var i = 19;
        if (s[i] == '.')
        {
            i++;
            var start = i;
            while (i < s.Length && s[i] is >= '0' and <= '9') i++;
            if (i == start) return false;
        }
        if (i >= s.Length) return false;
        if (s[i] is 'Z' or 'z') return i + 1 == s.Length;
        if ((s[i] != '+' && s[i] != '-') || s.Length != i + 6 || s[i + 3] != ':') return false;
        return Digits(s, i + 1, 2) is { } oh && Digits(s, i + 4, 2) is { } om && oh <= 23 && om <= 59;
    }
}
