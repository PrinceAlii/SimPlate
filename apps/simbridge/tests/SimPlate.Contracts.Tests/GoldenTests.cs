using System.Text.Json.Nodes;
using SimPlate.Contracts;
using Xunit;

namespace SimPlate.Contracts.Tests;

// VC-CONTRACT-3: the same golden files the TypeScript and Swift suites read.
public class GoldenTests
{
    public static TheoryData<string> Schemas() => new(ContractValidator.SchemaNames);

    public static TheoryData<string, string> Cases(string kind)
    {
        var data = new TheoryData<string, string>();
        foreach (var s in ContractValidator.SchemaNames)
            foreach (var f in ContractFiles.Files(s, kind)) data.Add(s, f);
        return data;
    }

    public static TheoryData<string, string> ValidCases() => Cases("valid");

    public static TheoryData<string, string> InvalidCases() => Cases("invalid");

    [Theory]
    [MemberData(nameof(Schemas))]
    public void Has_valid_and_invalid_examples(string schema)
    {
        Assert.True(ContractFiles.Files(schema, "valid").Length >= 2);
        Assert.True(ContractFiles.Files(schema, "invalid").Length >= 2);
    }

    [Fact]
    public void Golden_folders_match_the_schema_names()
    {
        var folders = Directory.GetDirectories(Path.Combine(ContractFiles.Dir, "golden"))
            .Select(Path.GetFileName).OfType<string>().Where(n => !n.StartsWith('.')).Order(StringComparer.Ordinal);
        Assert.Equal(ContractValidator.SchemaNames.Order(StringComparer.Ordinal), folders);
    }

    [Theory]
    [MemberData(nameof(ValidCases))]
    public void Accepts_valid_golden_document(string schema, string file)
    {
        var result = ContractFiles.Validator.Validate(schema, ContractFiles.Read(schema, "valid", file));
        Assert.True(result.IsValid, string.Join("; ", result.Errors));
    }

    [Theory]
    [MemberData(nameof(InvalidCases))]
    public void Rejects_invalid_golden_document(string schema, string file)
    {
        var result = ContractFiles.Validator.Validate(schema, ContractFiles.Read(schema, "invalid", file));
        Assert.False(result.IsValid);
        Assert.Equal(ValidationCodes.InvalidDocument, result.Code);
    }

    [Theory]
    [MemberData(nameof(Schemas))]
    public void Reports_an_unknown_major_version_as_unsupported_schema_version(string schema)
    {
        var first = ContractFiles.Files(schema, "valid")[0];
        foreach (var version in new[] { "2.0", "0.9", "10.1", "99999999999999999999.0" })
        {
            var doc = JsonNode.Parse(ContractFiles.Read(schema, "valid", first))!.AsObject();
            doc["schemaVersion"] = version;
            var result = ContractFiles.Validator.Validate(schema, doc);
            Assert.False(result.IsValid);
            Assert.Equal(ValidationCodes.UnsupportedSchemaVersion, result.Code);
        }
    }

    [Theory]
    [MemberData(nameof(Schemas))]
    public void Accepts_a_higher_minor_version_of_the_same_major(string schema)
    {
        var first = ContractFiles.Files(schema, "valid")[0];
        var doc = JsonNode.Parse(ContractFiles.Read(schema, "valid", first))!.AsObject();
        doc["schemaVersion"] = "1.7";
        Assert.True(ContractFiles.Validator.Validate(schema, doc).IsValid);
    }
}

public class ValidatorBehaviorTests
{
    private static JsonObject Live() =>
        JsonNode.Parse(ContractFiles.Read("telemetry", "valid", "live.json"))!.AsObject();

    private static bool IsValid(JsonObject doc) => ContractFiles.Validator.Validate("telemetry", doc).IsValid;

    [Fact]
    public void Rejects_a_document_that_is_not_an_object() =>
        Assert.False(ContractFiles.Validator.Validate("telemetry", new JsonArray()).IsValid);

    [Fact]
    public void Rejects_bytes_that_are_not_json() =>
        Assert.False(ContractFiles.Validator.Validate("telemetry", "{").IsValid);

    [Fact]
    public void Accepts_a_whole_number_written_with_a_fraction_as_an_integer()
    {
        var text = ContractFiles.Read("telemetry", "valid", "live.json");
        Assert.Contains("\"seq\": 10,", text);
        var doc = JsonNode.Parse(text.Replace("\"seq\": 10,", "\"seq\": 10.0,"))!.AsObject();
        Assert.True(IsValid(doc));
        doc["seq"] = 10.5;
        Assert.False(IsValid(doc));
    }

    [Fact]
    public void Validates_an_in_memory_number_of_any_numeric_type()
    {
        // Nodes built in code hold the CLR type they were given, not the parsed text.
        JsonNode?[] accepted =
        [
            JsonValue.Create(10L), JsonValue.Create(10), JsonValue.Create((short)10), JsonValue.Create((byte)10),
            JsonValue.Create(10u), JsonValue.Create(10UL), JsonValue.Create(10m), JsonValue.Create(10f),
            JsonValue.Create(10d), JsonValue.Create(0L), JsonValue.Create(long.MaxValue),
        ];
        foreach (var number in accepted)
        {
            var doc = Live();
            doc["seq"] = number!.DeepClone();
            var result = ContractFiles.Validator.Validate("telemetry", doc);
            Assert.True(result.IsValid, $"{number.GetValue<object>().GetType().Name} {number}: {string.Join("; ", result.Errors)}");
        }

        JsonNode?[] rejected =
        [
            JsonValue.Create(-1L), JsonValue.Create(-1), JsonValue.Create(10.5m), JsonValue.Create(10.5f), JsonValue.Create(long.MinValue),
        ];
        foreach (var number in rejected)
        {
            var doc = Live();
            doc["seq"] = number!.DeepClone();
            Assert.False(IsValid(doc), number.ToJsonString());
        }
    }

    [Fact]
    public void Compares_an_in_memory_integer_with_an_enum_value()
    {
        var doc = JsonNode.Parse(ContractFiles.Read("annotation", "valid", "pen_add.json"))!.AsObject();
        doc["rotation"] = JsonValue.Create(90L);
        Assert.True(ContractFiles.Validator.Validate("annotation", doc).IsValid);
        doc["rotation"] = JsonValue.Create(45L);
        Assert.False(ContractFiles.Validator.Validate("annotation", doc).IsValid);
    }

    [Fact]
    public void Does_not_treat_a_boolean_as_a_number()
    {
        var doc = Live();
        doc["seq"] = true;
        Assert.False(IsValid(doc));
    }

    [Fact]
    public void An_anchored_pattern_does_not_match_before_a_trailing_newline()
    {
        var doc = Live();
        doc["sessionId"] = "sess_0001\n";
        Assert.False(IsValid(doc));
    }

    [Fact]
    public void Rejects_an_impossible_calendar_date()
    {
        var doc = Live();
        doc["bridgeTime"] = "2026-02-30T10:00:00Z";
        Assert.False(IsValid(doc));
        doc["bridgeTime"] = "2028-02-29T10:00:00+10:00";
        Assert.True(IsValid(doc));
    }

    [Fact]
    public void Refuses_to_load_a_schema_that_uses_a_keyword_it_does_not_implement()
    {
        var schema = JsonNode.Parse("""{"$id":"https://x.test/a.schema.json","type":"object","patternProperties":{}}""");
        Assert.Throws<ContractSchemaException>(() => new ContractValidator([schema]));
    }

    [Fact]
    public void Refuses_to_load_a_schema_with_an_unresolvable_reference()
    {
        var schema = JsonNode.Parse("""{"$id":"https://x.test/a.schema.json","$ref":"missing.schema.json"}""");
        Assert.Throws<ContractSchemaException>(() => new ContractValidator([schema]));
    }
}
