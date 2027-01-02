using System.Buffers.Binary;
using System.Text;
using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;
using SimPlate.Contracts;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Adapter.Protocol.Tests;

internal static class Golden
{
    private static readonly string Dir = Locate();

    private static string Locate()
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
        {
            var candidate = Path.Combine(d.FullName, "contracts", "golden");
            if (Directory.Exists(candidate)) return candidate;
        }
        throw new DirectoryNotFoundException("contracts/golden not found above " + AppContext.BaseDirectory);
    }

    public static IEnumerable<string> Files(string schema, string kind) =>
        Directory.GetFiles(Path.Combine(Dir, schema, kind), "*.json").Order(StringComparer.Ordinal);

    public static TheoryData<string> Names(string schema, string kind)
    {
        var data = new TheoryData<string>();
        foreach (var f in Files(schema, kind)) data.Add(Path.GetFileName(f));
        return data;
    }

    public static string Read(string schema, string kind, string file) => File.ReadAllText(Path.Combine(Dir, schema, kind, file));
}

public class TelemetryCodecTests
{
    public static TheoryData<string> Valid() => Golden.Names("telemetry", "valid");

    public static TheoryData<string> Invalid() => Golden.Names("telemetry", "invalid");

    [Theory]
    [MemberData(nameof(Valid))]
    public void Reads_each_valid_golden_document_and_writes_it_back_valid(string file)
    {
        Assert.True(TelemetryCodec.TryParse(Golden.Read("telemetry", "valid", file), out var snapshot, out var result), string.Join("; ", result.Errors));
        var written = TelemetryCodec.Serialize(snapshot!);
        Assert.True(ContractSchemas.Validator.Validate("telemetry", written).IsValid);
        Assert.True(TelemetryCodec.TryParse(written, out var again, out _));
        Assert.Equal(snapshot, again, SnapshotComparer.Instance);
    }

    [Theory]
    [MemberData(nameof(Invalid))]
    public void Rejects_each_invalid_golden_document(string file)
    {
        Assert.False(TelemetryCodec.TryParse(Golden.Read("telemetry", "invalid", file), out var snapshot, out var result));
        Assert.Null(snapshot);
        Assert.Equal(ValidationCodes.InvalidDocument, result.Code);
    }

    [Fact]
    public void Reports_an_unknown_major_version()
    {
        var doc = Golden.Read("telemetry", "valid", "live.json").Replace("\"1.0\"", "\"2.0\"");
        Assert.False(TelemetryCodec.TryParse(doc, out _, out var result));
        Assert.Equal(ValidationCodes.UnsupportedSchemaVersion, result.Code);
    }

    [Fact]
    public void An_integer_beyond_64_bits_is_an_invalid_document_and_does_not_throw()
    {
        var doc = Golden.Read("telemetry", "valid", "live.json").Replace("\"seq\": 10", "\"seq\": 1e30");
        Assert.False(TelemetryCodec.TryParse(doc, out var snapshot, out var result));
        Assert.Null(snapshot);
        Assert.Equal(ValidationCodes.InvalidDocument, result.Code);
    }

    [Theory]
    [InlineData(91, 151, 340)]
    [InlineData(-33, 181, 340)]
    [InlineData(-33, 151, 360)]
    [InlineData(double.NaN, 151, 340)]
    public void Never_writes_a_document_that_fails_the_contract(double lat, double lon, double heading)
    {
        var source = new FakeSimulatorSource(TimeProvider.System).Tick();
        var bad = source with { Position = new Position(lat, lon, 1500, heading) };
        Assert.Throws<ArgumentException>(() => TelemetryCodec.Serialize(bad));
    }

    [Fact]
    public void Writes_times_in_utc_with_milliseconds()
    {
        var snapshot = new FakeSimulatorSource(new ManualTimeProvider(new DateTimeOffset(2026, 12, 30, 20, 0, 1, TimeSpan.FromHours(10)))).Tick();
        var json = JsonNode.Parse(TelemetryCodec.Serialize(snapshot))!;
        Assert.Equal("2026-12-30T10:00:01.000Z", json["bridgeTime"]!.GetValue<string>());
    }

    [Fact]
    public void Stale_is_not_a_state_a_bridge_can_send()
    {
        Assert.DoesNotContain("stale", Enum.GetNames<SimState>().Select(n => n.ToLowerInvariant()));
        Assert.False(TelemetryCodec.TryParse(Golden.Read("telemetry", "invalid", "stale_state_sent.json"), out _, out _));
    }

    private sealed class SnapshotComparer : IEqualityComparer<TelemetrySnapshot?>
    {
        public static readonly SnapshotComparer Instance = new();

        public bool Equals(TelemetrySnapshot? x, TelemetrySnapshot? y) => x == y;

        public int GetHashCode(TelemetrySnapshot? obj) => obj?.GetHashCode() ?? 0;
    }
}

public class AdapterMessageCodecTests
{
    private static TelemetrySnapshot Snapshot() => new FakeSimulatorSource(new ManualTimeProvider()).Tick();

    public static TheoryData<AdapterMessage> AdapterToCore() => new()
    {
        new Hello(1, "fake", Simulator.Msfs2020),
        new Hello(1, "fake", null),
        new Heartbeat(),
        new TelemetryMessage(Snapshot()),
        new AdapterFault("simulator_disconnected", "retry"),
    };

    public static TheoryData<AdapterMessage> CoreToAdapter() => new() { new RequestFull(), new Shutdown() };

    [Theory]
    [MemberData(nameof(AdapterToCore))]
    public void Adapter_messages_round_trip(AdapterMessage message) =>
        Assert.Equal(message, AdapterMessageCodec.Decode(AdapterMessageCodec.Encode(message), AdapterDirection.AdapterToCore));

    [Theory]
    [MemberData(nameof(CoreToAdapter))]
    public void Core_messages_round_trip(AdapterMessage message) =>
        Assert.Equal(message, AdapterMessageCodec.Decode(AdapterMessageCodec.Encode(message), AdapterDirection.CoreToAdapter));

    [Fact]
    public void A_message_is_refused_in_the_wrong_direction()
    {
        var core = AdapterMessageCodec.Encode(new RequestFull());
        var adapter = AdapterMessageCodec.Encode(new Heartbeat());
        Assert.Equal(ProtocolFailure.WrongDirection, Fail(core, AdapterDirection.AdapterToCore));
        Assert.Equal(ProtocolFailure.WrongDirection, Fail(adapter, AdapterDirection.CoreToAdapter));
    }

    [Theory]
    [InlineData("not json", ProtocolFailure.NotJson)]
    [InlineData("[]", ProtocolFailure.NotJson)]
    [InlineData("{}", ProtocolFailure.UnknownType)]
    [InlineData("{\"type\":7}", ProtocolFailure.UnknownType)]
    [InlineData("{\"type\":\"launch\"}", ProtocolFailure.UnknownType)]
    [InlineData("{\"type\":\"hello\",\"protocolVersion\":2,\"adapter\":\"a\"}", ProtocolFailure.UnsupportedVersion)]
    [InlineData("{\"type\":\"hello\",\"adapter\":\"a\"}", ProtocolFailure.InvalidMessage)]
    [InlineData("{\"type\":\"hello\",\"protocolVersion\":1,\"adapter\":\"\"}", ProtocolFailure.InvalidMessage)]
    [InlineData("{\"type\":\"hello\",\"protocolVersion\":1,\"adapter\":\"a\\u0007b\"}", ProtocolFailure.InvalidMessage)]
    [InlineData("{\"type\":\"hello\",\"protocolVersion\":1,\"adapter\":\"a\",\"simulator\":\"xplane\"}", ProtocolFailure.InvalidMessage)]
    [InlineData("{\"type\":\"telemetry\"}", ProtocolFailure.ContractViolation)]
    [InlineData("{\"type\":\"telemetry\",\"telemetry\":{\"state\":\"stale\"}}", ProtocolFailure.ContractViolation)]
    [InlineData("{\"type\":\"fault\",\"error\":{\"schemaVersion\":\"1.0\",\"code\":\"made_up\",\"remedy\":\"retry\"}}", ProtocolFailure.ContractViolation)]
    [InlineData("{\"type\":\"fault\",\"error\":{\"schemaVersion\":\"1.0\",\"code\":\"internal\",\"remedy\":\"retry\",\"message\":\"text\"}}", ProtocolFailure.ContractViolation)]
    public void Malformed_messages_fail_with_a_reason(string payload, ProtocolFailure expected) =>
        Assert.Equal(expected, Fail(Encoding.UTF8.GetBytes(payload), AdapterDirection.AdapterToCore));

    [Fact]
    public void A_hello_name_over_the_limit_is_refused()
    {
        var name = new string('a', AdapterMessageCodec.MaxAdapterNameLength + 1);
        var payload = Encoding.UTF8.GetBytes($"{{\"type\":\"hello\",\"protocolVersion\":1,\"adapter\":\"{name}\"}}");
        Assert.Equal(ProtocolFailure.InvalidMessage, Fail(payload, AdapterDirection.AdapterToCore));
    }

    [Fact]
    public void A_fault_outside_the_errors_contract_cannot_be_encoded()
    {
        Assert.Throws<ArgumentException>(() => AdapterMessageCodec.Encode(new AdapterFault("made_up", "retry")));
        Assert.Throws<ArgumentException>(() => AdapterMessageCodec.Encode(new AdapterFault("internal", "made_up")));
    }

    private static ProtocolFailure Fail(byte[] payload, AdapterDirection from) =>
        Assert.Throws<ProtocolException>(() => AdapterMessageCodec.Decode(payload, from)).Failure;
}

public class AdapterChannelTests
{
    [Fact]
    public async Task Messages_cross_a_real_named_pipe_in_both_directions()
    {
        var (server, client) = await PipePair.CreateAsync();
        await using var core = new AdapterChannel(server, AdapterDirection.AdapterToCore);
        await using var adapter = new AdapterChannel(client, AdapterDirection.CoreToAdapter);
        var snapshot = new FakeSimulatorSource(new ManualTimeProvider()).Tick();

        await adapter.SendAsync(new Hello(1, "fake", Simulator.Msfs2024));
        await adapter.SendAsync(new TelemetryMessage(snapshot));
        await core.SendAsync(new RequestFull());

        Assert.IsType<Hello>(await core.ReceiveAsync());
        Assert.Equal(snapshot, Assert.IsType<TelemetryMessage>(await core.ReceiveAsync()).Snapshot);
        Assert.IsType<RequestFull>(await adapter.ReceiveAsync());
    }

    [Fact]
    public async Task Concurrent_writers_do_not_interleave_frames()
    {
        var (server, client) = await PipePair.CreateAsync();
        await using var core = new AdapterChannel(server, AdapterDirection.AdapterToCore);
        await using var adapter = new AdapterChannel(client, AdapterDirection.CoreToAdapter);
        var writers = Enumerable.Range(0, 4).Select(w => Task.Run(async () =>
        {
            var source = new FakeSimulatorSource(new ManualTimeProvider(), "writer-" + w);
            for (var i = 0; i < 25; i++) await adapter.SendAsync(new TelemetryMessage(source.Tick()));
        })).ToArray();
        var perWriter = new Dictionary<string, long>();
        for (var i = 0; i < 100; i++)
        {
            var snapshot = Assert.IsType<TelemetryMessage>(await core.ReceiveAsync()).Snapshot;
            Assert.Equal(perWriter.GetValueOrDefault(snapshot.SessionId, -1) + 1, snapshot.Seq);
            perWriter[snapshot.SessionId] = snapshot.Seq;
        }
        await Task.WhenAll(writers);
    }

    [Fact]
    public async Task A_closed_stream_between_frames_is_a_clean_end()
    {
        var (server, client) = await PipePair.CreateAsync();
        await using var core = new AdapterChannel(server, AdapterDirection.AdapterToCore);
        await client.DisposeAsync();
        Assert.Null(await core.ReceiveAsync());
    }

    [Fact]
    public async Task A_stream_that_ends_inside_a_frame_is_truncated()
    {
        var bytes = new byte[] { 0, 0, 0, 10, (byte)'{' };
        await using var channel = new AdapterChannel(new MemoryStream(bytes), AdapterDirection.AdapterToCore);
        Assert.Equal(ProtocolFailure.Truncated, (await Assert.ThrowsAsync<ProtocolException>(async () => await channel.ReceiveAsync())).Failure);

        await using var header = new AdapterChannel(new MemoryStream([0, 0]), AdapterDirection.AdapterToCore);
        Assert.Equal(ProtocolFailure.Truncated, (await Assert.ThrowsAsync<ProtocolException>(async () => await header.ReceiveAsync())).Failure);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(AdapterChannel.MaxFrameBytes + 1)]
    [InlineData(int.MaxValue)]
    public async Task A_frame_length_outside_the_limit_is_refused_before_any_allocation(int length)
    {
        var header = new byte[4];
        BinaryPrimitives.WriteInt32BigEndian(header, length);
        await using var channel = new AdapterChannel(new MemoryStream(header), AdapterDirection.AdapterToCore);
        Assert.Equal(ProtocolFailure.FrameSize, (await Assert.ThrowsAsync<ProtocolException>(async () => await channel.ReceiveAsync())).Failure);
    }

    [Fact]
    public async Task A_frame_of_exactly_the_limit_is_read()
    {
        var length = AdapterChannel.MaxFrameBytes;
        var frame = new byte[4 + length];
        BinaryPrimitives.WriteInt32BigEndian(frame, length);
        Array.Fill(frame, (byte)' ', 4, length);
        await using var channel = new AdapterChannel(new MemoryStream(frame), AdapterDirection.AdapterToCore);
        // Blank JSON is not a message, but it is read in full and reaches the decoder.
        Assert.Equal(ProtocolFailure.NotJson, (await Assert.ThrowsAsync<ProtocolException>(async () => await channel.ReceiveAsync())).Failure);
    }

    [Theory]
    [InlineData("--pipe sp-0123abcd", "sp-0123abcd")]
    [InlineData("--flag --pipe a-b", "a-b")]
    [InlineData("--pipe", null)]
    [InlineData("", null)]
    [InlineData("--pipe ../../tmp/x", null)]
    [InlineData("--pipe a/b", null)]
    public void Reads_the_pipe_name_from_the_command_line(string line, string? expected) =>
        Assert.Equal(expected, AdapterPipeClient.PipeNameFrom(line.Split(' ', StringSplitOptions.RemoveEmptyEntries)));
}
