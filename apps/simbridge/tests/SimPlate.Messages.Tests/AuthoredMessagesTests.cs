using SimPlate.Messages;
using Xunit;

namespace SimPlate.Messages.Tests;

public class ContractCoverageTests
{
    private static string[] Sorted(IEnumerable<string> values) => [.. values.Order(StringComparer.Ordinal)];

    [Fact]
    public void ErrorCodeEnumMatchesSchema() =>
        Assert.Equal(Sorted(MessageCatalog.SchemaErrorCodes()),
            Sorted(Enum.GetValues<ErrorCode>().Select(Wire.Name)));

    [Fact]
    public void RemedyEnumMatchesSchema() =>
        Assert.Equal(Sorted(MessageCatalog.SchemaRemedies()),
            Sorted(Enum.GetValues<Remedy>().Select(Wire.Name)));

    [Fact]
    public void TelemetryStatesMatchSchemaPlusDerivedStates()
    {
        Assert.Equal(Sorted(MessageCatalog.SchemaTelemetryDisplayStates()),
            Sorted(Enum.GetValues<TelemetryState>().Select(Wire.Name)));
        Assert.Equal(["bridge_unreachable", "disconnected", "live", "paused", "stale"],
            Sorted(MessageCatalog.SchemaTelemetryDisplayStates()));
    }

    [Fact]
    public void DerivedTelemetryStatesAreNeverOnTheWire()
    {
        Assert.Equal(["disconnected", "live", "paused"], Sorted(MessageCatalog.SchemaTelemetryWireStates()));
        foreach (var derived in MessageCatalog.DerivedTelemetryStates)
            Assert.DoesNotContain(derived, MessageCatalog.SchemaTelemetryWireStates());
    }

    [Fact]
    public void ResxHoldsExactlyTheDerivedKeys()
    {
        var actual = Sorted(MessageCatalog.Entries().Keys);
        var expected = MessageCatalog.ExpectedKeys();
        Assert.Empty(expected.Except(actual));   // keys missing from Messages.resx
        Assert.Empty(actual.Except(expected));   // extra keys in Messages.resx
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void EveryKeyResolvesThroughTheEmbeddedResource()
    {
        var entries = MessageCatalog.Entries();
        foreach (var code in Enum.GetValues<ErrorCode>())
            Assert.Equal(entries[$"error.code.{Wire.Name(code)}"], AuthoredMessages.Message(code));
        foreach (var remedy in Enum.GetValues<Remedy>().Where(r => r != Remedy.None))
            Assert.Equal(entries[$"error.remedy.{Wire.Name(remedy)}"], AuthoredMessages.Label(remedy));
        Assert.Equal(entries["telemetry.state.live"], AuthoredMessages.Telemetry(TelemetryState.Live));
        Assert.Equal(entries["telemetry.state.paused"], AuthoredMessages.Telemetry(TelemetryState.Paused));
        Assert.Equal(entries["telemetry.state.disconnected"], AuthoredMessages.Telemetry(TelemetryState.Disconnected));
        Assert.Equal(entries["telemetry.state.bridge_unreachable"], AuthoredMessages.Telemetry(TelemetryState.BridgeUnreachable));
    }
}

public class FallbackTests
{
    [Theory]
    [InlineData("brand_new_code")]
    [InlineData("Server said: disk on fire")]
    [InlineData("")]
    [InlineData("constructor")]
    [InlineData(null)]
    public void UnknownCodeGetsTheAuthoredInternalMessage(string? raw) =>
        Assert.Equal(AuthoredMessages.Message(ErrorCode.Internal), AuthoredMessages.MessageForWireCode(raw));

    [Theory]
    [InlineData("none")]
    [InlineData("brand_new_remedy")]
    [InlineData("")]
    [InlineData("constructor")]
    [InlineData("None")]
    [InlineData(null)]
    public void TheRemedyNoneAndUnknownRemediesHaveNoLabel(string? raw) =>
        Assert.Null(AuthoredMessages.LabelForWireRemedy(raw));

    [Fact]
    public void TheRemedyNoneHasNoLabelOrResxEntry()
    {
        Assert.Null(AuthoredMessages.Label(Remedy.None));
        var entries = MessageCatalog.Entries();
        Assert.DoesNotContain("error.remedy.none", entries.Keys);
        Assert.DoesNotContain("No action available", entries.Values);
    }

    [Fact]
    public void EveryOtherRemedyHasItsOwnLabel()
    {
        foreach (var remedy in Enum.GetValues<Remedy>().Where(r => r != Remedy.None))
        {
            Assert.NotNull(AuthoredMessages.Label(remedy));
            Assert.Equal(AuthoredMessages.Label(remedy), AuthoredMessages.LabelForWireRemedy(Wire.Name(remedy)));
        }
    }

    [Fact]
    public void KnownWireValuesMapToTheirOwnText()
    {
        Assert.Equal(AuthoredMessages.Message(ErrorCode.SimulatorPaused), AuthoredMessages.MessageForWireCode("simulator_paused"));
        Assert.Equal(AuthoredMessages.Label(Remedy.LocatePdf), AuthoredMessages.LabelForWireRemedy("locate_pdf"));
    }

    [Fact]
    public void WireParsingIsExact()
    {
        Assert.False(Wire.TryParse<ErrorCode>("SIMULATOR_PAUSED", out _));
        Assert.False(Wire.TryParse<ErrorCode>(" simulator_paused", out _));
    }

    [Fact]
    public void TextNeverContainsTheIdentifier()
    {
        foreach (var code in Enum.GetValues<ErrorCode>())
            Assert.DoesNotContain(Wire.Name(code), AuthoredMessages.Message(code));
        foreach (var remedy in Enum.GetValues<Remedy>())
            Assert.DoesNotContain(Wire.Name(remedy), AuthoredMessages.Label(remedy) ?? "");
    }

    [Fact]
    public void MissingKeyThrowsInsteadOfPrintingOtherText() =>
        Assert.Throws<KeyNotFoundException>(() => AuthoredMessages.Get("error.code.not_in_catalog"));
}

public class TelemetryTextTests
{
    [Fact]
    public void FixedStates()
    {
        Assert.Equal("Live", AuthoredMessages.Telemetry(TelemetryState.Live));
        Assert.Equal("Simulator paused", AuthoredMessages.Telemetry(TelemetryState.Paused));
        Assert.Equal("Simulator disconnected", AuthoredMessages.Telemetry(TelemetryState.Disconnected));
        Assert.Equal("SimBridge is unreachable", AuthoredMessages.Telemetry(TelemetryState.BridgeUnreachable));
    }

    [Theory]
    [InlineData(8, "Aircraft position is 8 seconds old")]
    [InlineData(1, "Aircraft position is 1 second old")]
    [InlineData(0, "Aircraft position is 0 seconds old")]
    [InlineData(2, "Aircraft position is 2 seconds old")]
    [InlineData(11, "Aircraft position is 11 seconds old")]
    [InlineData(-3, "Aircraft position is 0 seconds old")]
    public void StaleTextIsBuiltFromTheMeasuredAge(int age, string expected) =>
        Assert.Equal(expected, AuthoredMessages.Stale(age));

    [Fact]
    public void StaleHasNoFixedString()
    {
        var entries = MessageCatalog.Entries();
        Assert.Contains("{0}", entries["telemetry.state.stale.one"]);
        Assert.Contains("{0}", entries["telemetry.state.stale.other"]);
        Assert.Throws<ArgumentException>(() => AuthoredMessages.Telemetry(TelemetryState.Stale));
        foreach (var text in new[]
        {
            AuthoredMessages.Telemetry(TelemetryState.Live), AuthoredMessages.Telemetry(TelemetryState.Paused),
            AuthoredMessages.Telemetry(TelemetryState.Disconnected), AuthoredMessages.Telemetry(TelemetryState.BridgeUnreachable),
            AuthoredMessages.Stale(5),
        })
            Assert.DoesNotContain("stale", text, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void StatesAreDistinct() =>
        Assert.Equal(5, new[]
        {
            AuthoredMessages.Telemetry(TelemetryState.Live), AuthoredMessages.Telemetry(TelemetryState.Paused),
            AuthoredMessages.Stale(3), AuthoredMessages.Telemetry(TelemetryState.Disconnected),
            AuthoredMessages.Telemetry(TelemetryState.BridgeUnreachable),
        }.Distinct().Count());

    [Fact]
    public void SupportReference() =>
        Assert.Equal("Support reference AB12CD34", AuthoredMessages.SupportReference("AB12CD34"));
}

public class CatalogLintTests
{
    [Fact]
    public void EveryCatalogStringPassesTheLint()
    {
        foreach (var (key, text) in MessageCatalog.Entries())
            Assert.True(CopyLint.Lint(text, MessageCatalog.KindOfKey(key)).Count == 0,
                $"{key}: {text} -> {string.Join(", ", CopyLint.Lint(text, MessageCatalog.KindOfKey(key)))}");
    }

    [Fact]
    public void RenderedStaleTextPassesTheLint()
    {
        foreach (var age in new[] { 0, 1, 2, 8, 10, 59 })
            Assert.Empty(CopyLint.Lint(AuthoredMessages.Stale(age), CopyLint.Kind.Label));
    }

    [Fact]
    public void TextIsUnique()
    {
        var entries = MessageCatalog.Entries();
        foreach (var prefix in new[] { "error.code.", "error.remedy." })
        {
            var values = entries.Where(e => e.Key.StartsWith(prefix, StringComparison.Ordinal)).Select(e => e.Value).ToArray();
            Assert.Equal(values.Length, values.Distinct().Count());
        }
    }

    [Theory]
    [InlineData("", CopyLint.Empty)]
    [InlineData("   ", CopyLint.Empty)]
    [InlineData(" Try again", CopyLint.Padded)]
    [InlineData("Charts ready!", CopyLint.Exclamation)]
    [InlineData("Charts ready\uFF01", CopyLint.Exclamation)]
    [InlineData("Task 1.5a done", CopyLint.InternalId)]
    [InlineData("See R20.3 for details", CopyLint.InternalId)]
    [InlineData("Meets R5", CopyLint.InternalId)]
    [InlineData("Covered by VC-UI-1", CopyLint.InternalId)]
    [InlineData("Per DR-0013", CopyLint.InternalId)]
    [InlineData("Part of WP4", CopyLint.InternalId)]
    [InlineData("Follows UIC", CopyLint.InternalId)]
    [InlineData("AI-powered procedure intelligence", CopyLint.AiClaim)]
    [InlineData("AI powered matching", CopyLint.AiClaim)]
    [InlineData("Procedure intelligence", CopyLint.AiClaim)]
    [InlineData("Smart match", CopyLint.AiClaim)]
    [InlineData("Unlock your chart", CopyLint.AiClaim)]
    [InlineData("Seamless sync", CopyLint.AiClaim)]
    [InlineData("Locate PDF.", CopyLint.TrailingPeriodLabel)]
    [InlineData("Something went wrong", CopyLint.FillerError)]
    [InlineData("Connection degraded", CopyLint.FillerError)]
    [InlineData("Charts ready \u2705", CopyLint.Emoji)]
    [InlineData("Charts ready \U0001F680", CopyLint.Emoji)]
    public void LintFlagsBannedPatterns(string text, string rule) =>
        Assert.Contains(rule, CopyLint.Lint(text));

    [Fact]
    public void LabelKindFlagsATrailingPeriodOnALongerLabel() =>
        Assert.Contains(CopyLint.TrailingPeriodLabel, CopyLint.Lint("Aircraft position is 8 seconds old.", CopyLint.Kind.Label));

    [Fact]
    public void LintAcceptsNormalCopy()
    {
        Assert.Empty(CopyLint.Lint("The simulator is paused.", CopyLint.Kind.Message));
        Assert.Empty(CopyLint.Lint("Notes saved. Locate the original PDF to view them."));
        Assert.Empty(CopyLint.Lint("ILS RWY 34L"));
        Assert.Empty(CopyLint.Lint("Data from 1.5 seconds ago", CopyLint.Kind.Label));
    }
}
