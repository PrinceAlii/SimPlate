using System.Text.Json;
using SimPlate.Adapter.Protocol;
using SimPlate.Core.Telemetry;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// The shared tracker vectors in contracts/testdata/freshness/tracker-vectors.synthetic.json. The Swift BridgeTelemetryTracker reads the
// same file, so both trackers agree on which state each link and snapshot history is.
public class FreshnessTrackerVectorTests
{
    private static readonly JsonElement Document = JsonDocument.Parse(GoldenFiles.ReadTestData("freshness/tracker-vectors.synthetic.json")).RootElement;

    public static TheoryData<string> SequenceIds()
    {
        var data = new TheoryData<string>();
        foreach (var sequence in Document.GetProperty("sequences").EnumerateArray()) data.Add(sequence.GetProperty("id").GetString()!);
        return data;
    }

    [Theory]
    [MemberData(nameof(SequenceIds))]
    public void The_sequence_gives_the_expected_states(string id)
    {
        var sequence = Document.GetProperty("sequences").EnumerateArray().Single(s => s.GetProperty("id").GetString() == id);
        var clock = new ManualTimeProvider();
        var tracker = new FreshnessTracker(clock);
        var index = 0;
        foreach (var step in sequence.GetProperty("steps").EnumerateArray())
        {
            index++;
            var where = $"{id} step {index}";
            if (step.TryGetProperty("expect", out var expected))
            {
                Check(where, tracker.Evaluate(), expected);
                continue;
            }
            switch (step.GetProperty("do").GetString())
            {
                case "advance": clock.Advance(TimeSpan.FromMilliseconds(step.GetProperty("ms").GetInt64())); break;
                case "transportRestored": tracker.TransportRestored(); break;
                case "transportLost": tracker.TransportLost(); break;
                case "foreground": tracker.AppForegrounded(); break;
                case "ingest":
                    var outcome = tracker.Ingest(Snapshot(clock, step));
                    Assert.True(
                        (outcome == IngestOutcome.Accepted ? "accepted" : "dropped_out_of_order") == step.GetProperty("result").GetString(), where);
                    break;
                default: Assert.Fail("unknown action in " + where); break;
            }
        }
    }

    [Fact]
    public void The_file_holds_every_state_the_readers_distinguish()
    {
        var named = Document.GetProperty("sequences").EnumerateArray()
            .SelectMany(s => s.GetProperty("steps").EnumerateArray())
            .Where(step => step.TryGetProperty("expect", out _))
            .Select(step => step.GetProperty("expect").GetProperty("display").GetString()!)
            .ToHashSet();
        Assert.Equal(
            new[] { "awaiting_snapshot", "bridge_unreachable", "live", "paused", "simulator_disconnected", "stale" },
            named.Order(StringComparer.Ordinal));
    }

    private static TelemetrySnapshot Snapshot(TimeProvider clock, JsonElement step)
    {
        var state = step.GetProperty("state").GetString() switch
        {
            "live" => SimState.Live,
            "paused" => SimState.Paused,
            "disconnected" => SimState.Disconnected,
            var other => throw new InvalidDataException(other),
        };
        TelemetryEvent? ev = step.TryGetProperty("event", out var e)
            ? e.GetString() switch
            {
                "slew" => TelemetryEvent.Slew,
                "teleport" => TelemetryEvent.Teleport,
                "session_change" => TelemetryEvent.SessionChange,
                var other => throw new InvalidDataException(other),
            }
            : null;
        var now = clock.GetUtcNow();
        var full = step.TryGetProperty("full", out var f) && f.GetBoolean();
        return new TelemetrySnapshot(
            step.GetProperty("session").GetString()!, step.GetProperty("seq").GetInt64(), now,
            state == SimState.Disconnected ? null : now.AddHours(-9), Simulator.Msfs2024, state, ev, full,
            state == SimState.Disconnected ? null : new Position(-33.9, 151.1, 1500, 340, 338, 120, 0));
    }

    private static string Name(FreshnessView view) => (view.State, view.Cause) switch
    {
        (FreshnessState.Live, _) => "live",
        (FreshnessState.Paused, _) => "paused",
        (FreshnessState.Stale, _) => "stale",
        (FreshnessState.AwaitingSnapshot, _) => "awaiting_snapshot",
        (FreshnessState.Disconnected, DisconnectCause.Simulator) => "simulator_disconnected",
        (FreshnessState.Disconnected, DisconnectCause.Bridge) => "bridge_unreachable",
        _ => "unknown",
    };

    private static void Check(string where, FreshnessView view, JsonElement expected)
    {
        Assert.True(expected.GetProperty("display").GetString() == Name(view), $"{where}: display {Name(view)}");
        Assert.True(expected.GetProperty("hidden").GetBoolean() == view.Hidden, $"{where}: hidden");
        Assert.True(expected.GetProperty("hasPosition").GetBoolean() == (view.Position is not null), $"{where}: hasPosition");
        Assert.True(expected.GetProperty("needsFullSnapshot").GetBoolean() == view.NeedsFullSnapshot, $"{where}: needsFullSnapshot");
        Assert.True(expected.GetProperty("trailEpoch").GetInt32() == view.TrailEpoch, $"{where}: trailEpoch");
        var age = expected.GetProperty("ageMs");
        if (age.ValueKind == JsonValueKind.Null) Assert.True(view.Age is null, $"{where}: age");
        else Assert.True(view.Age is { } measured && (long)measured.TotalMilliseconds == age.GetInt64(), $"{where}: age {view.Age}");
        if (expected.TryGetProperty("ageSeconds", out var seconds))
            Assert.True(view.Age is { } measured && (int)measured.TotalSeconds == seconds.GetInt32(), $"{where}: ageSeconds");
    }
}
