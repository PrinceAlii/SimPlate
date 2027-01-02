using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using SimPlate.Adapter.Protocol;
using SimPlate.Core;
using SimPlate.Core.Pairing;
using SimPlate.Core.Telemetry;
using SimPlate.Host.Relay;
using SimPlate.TestSupport;
using Xunit;
using static SimPlate.Host.Tests.LanHarness;

namespace SimPlate.Host.Tests;

/// <summary>An uplink wired to <see cref="FakeRelay"/>, a hub and the test-only protector.</summary>
public sealed class RelayHarness : IAsyncDisposable
{
    public const string Device = "device-AAAA-1111";
    public const string Other = "device-BBBB-2222";

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "simplate-relay-tests-" + Guid.NewGuid().ToString("N")[..8]);
    private readonly CancellationTokenSource _stop = new();
    private Task? _run;

    private RelayHarness(FakeRelay relay, RelayOptions options, Func<string, bool> authorized, IRevocationSource? revocations, IPendingRevocationStore pending, Func<string, bool>? known)
    {
        Pending = pending;
        Relay = relay;
        Options = options;
        Authorized = authorized;
        IdentityPath = Path.Combine(_directory, "relay-identity.json");
        Hub = new TelemetryHub(TimeProvider.System);
        Protector = new InsecureTestOnlyPayloadProtector();
        Uplink = new RelayUplink(options, new JsonFileRelayIdentityStore(IdentityPath), pending, Protector, Hub, id => Authorized(id), known ?? (_ => true), TimeProvider.System, revocations);
    }

    public FakeRelay Relay { get; }

    public IPendingRevocationStore Pending { get; }

    public RelayOptions Options { get; }

    public Func<string, bool> Authorized { get; set; }

    public string IdentityPath { get; }

    public TelemetryHub Hub { get; }

    public InsecureTestOnlyPayloadProtector Protector { get; }

    public RelayUplink Uplink { get; }

    public static RelayOptions FastOptions(FakeRelay relay) => new()
    {
        Enabled = true,
        BaseUri = relay.Address,
        ReconnectMin = TimeSpan.FromMilliseconds(50),
        ReconnectMax = TimeSpan.FromMilliseconds(400),
        RateLimitedDelay = TimeSpan.FromMilliseconds(400),
        RequestTimeout = TimeSpan.FromSeconds(5),
    };

    public static Task<RelayHarness> CreateAsync(FakeRelay relay, Func<RelayOptions, RelayOptions>? configure = null, Func<string, bool>? authorized = null, IRevocationSource? revocations = null,
        IPendingRevocationStore? pending = null, Func<string, bool>? known = null)
    {
        var options = FastOptions(relay);
        if (configure is not null) options = configure(options);
        return Task.FromResult(new RelayHarness(relay, options, authorized ?? (_ => true), revocations, pending ?? new InMemoryPendingRevocationStore(), known));
    }

    public void Start() => _run = Uplink.RunAsync(_stop.Token);

    public Task WaitOnlineAsync() => Wait.UntilAsync(() => Uplink.Status.State == RelayState.Online && Relay.BridgeConnected, what: "online");

    public async Task<string> ReadCredentialAsync() =>
        JsonDocument.Parse(await File.ReadAllTextAsync(IdentityPath)).RootElement.GetProperty("bridgeCredential").GetString()!;

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        if (_run is not null)
        {
            try
            {
                await _run.WaitAsync(TimeSpan.FromSeconds(10));
            }
            catch (OperationCanceledException)
            {
                // Stopped.
            }
        }
        Uplink.Dispose();
        if (Directory.Exists(_directory)) Directory.Delete(_directory, recursive: true);
    }
}

// The bridge side of the relay (task 6.2, R13.1), against a stand-in that follows services/cloud/README.md.
public class RelayUplinkTests
{
    private sealed class ForbiddenHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("the disabled uplink made a request");
    }

    [Fact]
    public async Task The_uplink_is_off_by_default_and_makes_no_network_call_or_file()
    {
        Assert.False(new RelayOptions().Enabled);
        var directory = Path.Combine(Path.GetTempPath(), "simplate-relay-off-" + Guid.NewGuid().ToString("N")[..8]);
        var identityPath = Path.Combine(directory, "relay-identity.json");
        using var uplink = new RelayUplink(new RelayOptions(), new JsonFileRelayIdentityStore(identityPath), new InMemoryPendingRevocationStore(), new InsecureTestOnlyPayloadProtector(),
            new TelemetryHub(TimeProvider.System), _ => true, _ => true, TimeProvider.System, handler: new ForbiddenHandler());

        await uplink.RunAsync(CancellationToken.None);
        var enrolled = await uplink.EnrollDeviceAsync("device-AAAA-1111", null, CancellationToken.None);
        var revoked = await uplink.RevokeDeviceAsync("device-AAAA-1111", CancellationToken.None);

        Assert.Equal(RelayState.Off, uplink.Status.State);
        Assert.False(enrolled.IsSuccess);
        Assert.Equal("permission_denied", enrolled.Error!.Code);
        Assert.Equal("permission_denied", revoked!.Code);
        Assert.False(Directory.Exists(directory));
    }

    [Fact]
    public void The_uplink_cannot_be_built_without_a_payload_protector()
    {
        var hub = new TelemetryHub(TimeProvider.System);

        Assert.Throws<ArgumentNullException>(() => new RelayUplink(new RelayOptions(), new JsonFileRelayIdentityStore("x"), new InMemoryPendingRevocationStore(), null!, hub, _ => true, _ => true, TimeProvider.System));
    }

    [Fact]
    public void No_production_type_implements_the_payload_protector()
    {
        var hostAssembly = typeof(RelayUplink).Assembly;

        var implementations = hostAssembly.GetTypes().Where(t => !t.IsInterface && !t.IsAbstract && typeof(IRelayPayloadProtector).IsAssignableFrom(t));

        Assert.Empty(implementations);
        // And the test-only one says what it is.
        Assert.StartsWith("Insecure", nameof(InsecureTestOnlyPayloadProtector));
        Assert.Contains("TestOnly", nameof(InsecureTestOnlyPayloadProtector));
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("https://relay.example", true)]
    [InlineData("https://relay.example/", true)]
    [InlineData("http://127.0.0.1:8787", true)]
    [InlineData("http://localhost:8787", true)]
    [InlineData("http://relay.example", false)]
    [InlineData("http://192.168.1.5:8787", false)]
    [InlineData("https://relay.example/relay", false)]
    [InlineData("https://relay.example/?x=1", false)]
    [InlineData("https://user:pw@relay.example", false)]
    [InlineData("ws://relay.example", false)]
    public void The_relay_address_must_be_an_https_origin_or_a_loopback_http_origin(string? address, bool valid)
    {
        var options = new RelayOptions { Enabled = true, BaseUri = address is null ? null : new Uri(address) };

        if (valid) options.Validate();
        else Assert.Throws<ArgumentException>(options.Validate);
    }

    [Fact]
    public async Task It_claims_the_pair_with_a_hash_and_connects_with_the_credential_in_a_header_and_never_in_a_URL()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);

        h.Start();
        await h.WaitOnlineAsync();

        var credential = await h.ReadCredentialAsync();
        Assert.Equal(1, relay.ClaimCount);
        Assert.Equal(RelayIdentity.HashOf(credential), relay.ClaimedHash);
        Assert.Equal(43, credential.Length);
        Assert.All(relay.Requests, r => Assert.DoesNotContain(credential, r));
        Assert.Contains(relay.Requests, r => r.StartsWith("GET /relay/v1/pairs/") && r.EndsWith("/bridge"));
        // The claim sent the hash, not the credential. The credential appears only in the Authorization header of the socket request.
        var captured = Encoding.UTF8.GetString(relay.Captured);
        Assert.Equal(1, captured.Split(credential).Length - 1);
    }

    [Fact]
    public async Task The_identity_is_kept_so_a_restart_reclaims_the_same_pair_and_the_file_is_private()
    {
        await using var relay = await FakeRelay.StartAsync();
        var directory = Path.Combine(Path.GetTempPath(), "simplate-relay-id-" + Guid.NewGuid().ToString("N")[..8]);
        var path = Path.Combine(directory, "relay-identity.json");
        try
        {
            for (var run = 1; run <= 2; run++)
            {
                using var uplink = new RelayUplink(RelayHarness.FastOptions(relay), new JsonFileRelayIdentityStore(path), new InMemoryPendingRevocationStore(), new InsecureTestOnlyPayloadProtector(),
                    new TelemetryHub(TimeProvider.System), _ => true, _ => true, TimeProvider.System);
                using var stop = new CancellationTokenSource();
                var task = uplink.RunAsync(stop.Token);
                await Wait.UntilAsync(() => uplink.Status.State == RelayState.Online && relay.BridgeConnected);
                await stop.CancelAsync();
                await task.WithinAsync("the uplink stopping");
                await Wait.UntilAsync(() => !relay.BridgeConnected);
                Assert.Equal(run, relay.ClaimCount);
            }

            Assert.Equal(relay.ClaimedHash, new JsonFileRelayIdentityStore(path).LoadOrCreate().CredentialHash);
            if (!OperatingSystem.IsWindows())
            {
                Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
                Assert.Equal(["relay-identity.json"], Directory.GetFiles(directory).Select(Path.GetFileName));
            }
        }
        finally
        {
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public async Task A_broken_identity_file_stops_the_uplink_and_is_not_replaced()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        Directory.CreateDirectory(Path.GetDirectoryName(h.IdentityPath)!);
        File.WriteAllText(h.IdentityPath, "garbage");

        h.Start();
        await Wait.UntilAsync(() => h.Uplink.Status.State == RelayState.Failed);

        Assert.Equal("garbage", File.ReadAllText(h.IdentityPath));
        Assert.Equal(0, relay.ClaimCount);
    }

    [Theory]
    [InlineData("""{"version":1,"pairId":"../../admin/pairs/x0123456789012","bridgeCredential":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}""")]
    [InlineData("""{"version":1,"pairId":"AAAAAAAAAAAAAAAAAAAAAA?x=1","bridgeCredential":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}""")]
    [InlineData("""{"version":1,"pairId":"AAAAAAAAAAAAAAAAAAAAAA","bridgeCredential":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\r\nX: y"}""")]
    public void An_identity_file_with_characters_the_relay_never_issues_is_refused(string json)
    {
        var directory = Path.Combine(Path.GetTempPath(), "simplate-relay-badid-" + Guid.NewGuid().ToString("N")[..8]);
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, "relay-identity.json");
        try
        {
            File.WriteAllText(path, json);

            Assert.Throws<RelayIdentityException>(() => new JsonFileRelayIdentityStore(path).LoadOrCreate());
            Assert.Equal(json, File.ReadAllText(path));
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public async Task Telemetry_leaves_only_as_protector_output_and_the_relay_sees_no_aircraft_state()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, online: true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 1);

        for (var seq = 1; seq <= 5; seq++)
        {
            h.Hub.Publish(new TelemetrySnapshot("sess_SENTINEL_2f9a", seq, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow, Simulator.Msfs2024, SimState.Live, null, false,
                new Position(-12.345678, 130.876543, 4321, 271, 269, 187, -640)));
            await Task.Delay(30);
        }
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload) == 5), what: "frame for seq 5");

        var everything = Encoding.UTF8.GetString(relay.Captured);
        foreach (var sentinel in new[] { "SENTINEL", "12.3456", "130.8765", "4321", "simulator", "msfs", "\"lat\"", "position", "sessionId", "bridgeTime" })
            Assert.DoesNotContain(sentinel, everything);
        Assert.Empty(relay.BridgeTexts);
        Assert.All(relay.BridgeFrames, f => Assert.NotEqual(-1, InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload)));
        Assert.All(relay.BridgeFrames, f => Assert.Null(f.DeviceId));
        // Sequence numbers only go up: latest-wins never reorders.
        var seqs = relay.BridgeFrames.Select(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload)).ToList();
        Assert.Equal(seqs.Order().ToList(), seqs);
    }

    [Fact]
    public async Task A_protector_that_addresses_each_device_gets_one_addressed_frame_per_device()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Protector.PerDevice = true;
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await relay.SendPresenceAsync(RelayHarness.Other, true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 2);

        h.Hub.Publish(Snapshot(1));
        await Wait.UntilAsync(() => relay.BridgeFrames.Select(f => f.DeviceId).Distinct().Count(id => id is not null) == 2, what: "a frame for each device");

        Assert.Contains(relay.BridgeFrames, f => f.DeviceId == RelayHarness.Device);
        Assert.Contains(relay.BridgeFrames, f => f.DeviceId == RelayHarness.Other);
    }

    [Fact]
    public async Task With_no_device_online_the_protector_is_not_called_and_nothing_is_sent()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Start();
        await h.WaitOnlineAsync();

        for (var seq = 1; seq <= 5; seq++) h.Hub.Publish(Snapshot(seq));
        await Task.Delay(300);

        Assert.Equal(0, h.Protector.Calls);
        Assert.Empty(relay.BridgeFrames);
    }

    [Fact]
    public async Task A_device_that_comes_online_gets_the_current_state_at_once()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Hub.Publish(Snapshot(7));
        h.Start();
        await h.WaitOnlineAsync();

        await relay.SendPresenceAsync(RelayHarness.Device, true);

        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload) == 7), what: "current state");
        Assert.True(h.Protector.Snapshots.Last().Full);
    }

    [Fact]
    public async Task A_device_without_remote_access_gets_nothing_and_is_not_listened_to()
    {
        await using var relay = await FakeRelay.StartAsync();
        var allowed = false;
        await using var h = await RelayHarness.CreateAsync(relay, authorized: _ => allowed);
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 1);

        h.Hub.Publish(Snapshot(1));
        await relay.SendFrameFromDeviceAsync(RelayHarness.Device, "hello"u8.ToArray());
        await Task.Delay(300);

        Assert.Equal(0, h.Protector.Calls);
        Assert.Empty(h.Protector.Inbound);
        Assert.Empty(relay.BridgeFrames);

        allowed = true;
        h.Hub.Publish(Snapshot(2));
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload) == 2), what: "frame after remote access is granted");
    }

    [Fact]
    public async Task A_failing_protector_fails_closed_and_the_uplink_keeps_going()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Protector.Throw = true;
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 1);

        h.Hub.Publish(Snapshot(1));
        await Wait.UntilAsync(() => h.Uplink.Stats.ProtectFailures > 0);
        await Task.Delay(100);
        Assert.Empty(relay.BridgeFrames);
        Assert.Empty(relay.BridgeTexts);

        h.Protector.Throw = false;
        h.Hub.Publish(Snapshot(2));
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload) == 2));
        Assert.Equal(RelayState.Online, h.Uplink.Status.State);
    }

    [Fact]
    public async Task Output_the_relay_would_reject_is_dropped_before_it_is_sent()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 1);
        h.Protector.Override = _ =>
        [
            new RelayOutbound(null, Array.Empty<byte>()),
            new RelayOutbound(null, new byte[RelayFrames.MaxPayloadBytes + 1]),
            new RelayOutbound("bad id!", new byte[] { 1 }),
            new RelayOutbound("device-ZZZZ-9999", new byte[] { 1 }),
            new RelayOutbound(RelayHarness.Device, new byte[] { 9 }),
        ];

        h.Hub.Publish(Snapshot(1));
        await Wait.UntilAsync(() => relay.BridgeFrames.Any());

        var frame = Assert.Single(relay.BridgeFrames);
        Assert.Equal(RelayHarness.Device, frame.DeviceId);
        Assert.Equal(new byte[] { 9 }, frame.Payload);
        Assert.Equal(0, relay.MalformedFrames);
        Assert.Equal(4, h.Uplink.Stats.FramesDropped);
    }

    [Fact]
    public async Task The_uplink_stays_inside_its_frame_budget_by_replacing_telemetry_not_queuing_it()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay, o => o with { MaxFramesPerSecond = 10 });
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 1);

        var watch = Stopwatch.StartNew();
        long seq = 0;
        var slowest = TimeSpan.Zero;
        while (watch.Elapsed < TimeSpan.FromSeconds(2))
        {
            var publish = Stopwatch.StartNew();
            h.Hub.Publish(Snapshot(++seq));
            if (publish.Elapsed > slowest) slowest = publish.Elapsed;
            await Task.Delay(1);
        }
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload) >= seq - 2));

        Assert.True(relay.BridgeFrames.Count <= 10 * 2 + 10 + 3, $"{relay.BridgeFrames.Count} frames");
        Assert.True(relay.BridgeFrames.Count < seq);
        Assert.Equal(0, relay.BudgetViolations);
        Assert.True(slowest < TimeSpan.FromMilliseconds(100));
    }

    [Fact]
    public async Task A_relay_that_is_unreachable_never_delays_the_hub()
    {
        var hub = new TelemetryHub(TimeProvider.System);
        var options = new RelayOptions
        {
            Enabled = true,
            BaseUri = new Uri("http://127.0.0.1:1"),
            ReconnectMin = TimeSpan.FromMilliseconds(50),
            ReconnectMax = TimeSpan.FromMilliseconds(200),
            RequestTimeout = TimeSpan.FromSeconds(1),
        };
        var directory = Path.Combine(Path.GetTempPath(), "simplate-relay-down-" + Guid.NewGuid().ToString("N")[..8]);
        using var uplink = new RelayUplink(options, new JsonFileRelayIdentityStore(Path.Combine(directory, "id.json")), new InMemoryPendingRevocationStore(), new InsecureTestOnlyPayloadProtector(), hub, _ => true, _ => true, TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var run = uplink.RunAsync(stop.Token);
        try
        {
            await Wait.UntilAsync(() => uplink.Status.State == RelayState.Waiting);
            var slowest = TimeSpan.Zero;
            for (var seq = 0; seq < 5000; seq++)
            {
                var watch = Stopwatch.StartNew();
                hub.Publish(Snapshot(seq));
                if (watch.Elapsed > slowest) slowest = watch.Elapsed;
            }

            Assert.True(slowest < TimeSpan.FromMilliseconds(100), $"slowest publish {slowest.TotalMilliseconds} ms");
            Assert.Equal("internal", uplink.Status.LastError!.Code);
        }
        finally
        {
            await stop.CancelAsync();
            await run.WithinAsync("the uplink stopping");
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public async Task After_the_relay_drops_the_socket_the_uplink_reconnects_without_claiming_again()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 1);

        await relay.CloseBridgeAsync(1001, "");
        await Wait.UntilAsync(() => relay.ConnectAttempts >= 2 && relay.BridgeConnected && h.Uplink.Status.State == RelayState.Online, what: "reconnect");

        Assert.Equal(1, relay.ClaimCount);
        // A new session starts with nobody present until the relay says so, then sends the current state.
        Assert.Equal(0, h.Uplink.Stats.DevicesPresent);
        h.Hub.Publish(Snapshot(11));
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload) == 11));
        Assert.True(h.Uplink.Stats.Reconnects >= 1);
    }

    [Fact]
    public async Task A_429_on_connect_is_waited_out_for_as_long_as_the_relay_asks()
    {
        await using var relay = await FakeRelay.StartAsync();
        relay.FailNextConnects(429);
        await using var h = await RelayHarness.CreateAsync(relay);

        h.Start();
        await h.WaitOnlineAsync();

        Assert.Equal(2, relay.ConnectAttempts);
        Assert.True(relay.ConnectTimes[1] - relay.ConnectTimes[0] >= TimeSpan.FromMilliseconds(950), "the Retry-After of one second was not honored");
    }

    [Fact]
    public async Task A_401_on_connect_claims_the_pair_again_before_the_next_attempt()
    {
        await using var relay = await FakeRelay.StartAsync();
        relay.FailNextConnects(401);
        await using var h = await RelayHarness.CreateAsync(relay);

        h.Start();
        await h.WaitOnlineAsync();

        Assert.Equal(2, relay.ClaimCount);
        Assert.Equal(2, relay.ConnectAttempts);
    }

    [Fact]
    public async Task A_claim_the_relay_refuses_for_good_stops_the_uplink_instead_of_looping()
    {
        await using var relay = await FakeRelay.StartAsync();
        relay.FailNextClaims(403);
        await using var h = await RelayHarness.CreateAsync(relay);

        h.Start();
        await Wait.UntilAsync(() => h.Uplink.Status.State == RelayState.Failed);
        await Task.Delay(300);

        Assert.Equal("permission_denied", h.Uplink.Status.LastError!.Code);
        Assert.Equal(1, relay.ClaimCount);
        Assert.Equal(0, relay.ConnectAttempts);
    }

    [Fact]
    public async Task A_transient_claim_failure_is_retried_with_a_delay()
    {
        await using var relay = await FakeRelay.StartAsync();
        relay.FailNextClaims(503, 503);
        await using var h = await RelayHarness.CreateAsync(relay);

        h.Start();
        await h.WaitOnlineAsync();

        Assert.Equal(3, relay.ClaimCount);
    }

    [Fact]
    public async Task A_4003_close_backs_off_for_the_rate_limit_delay_and_is_reported_as_rate_limited()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay, o => o with { RateLimitedDelay = TimeSpan.FromMilliseconds(600) });
        h.Start();
        await h.WaitOnlineAsync();

        await relay.CloseBridgeAsync(4003, "rate_limited");
        await Wait.UntilAsync(() => h.Uplink.Status is { State: RelayState.Waiting, LastError.Code: "rate_limited" }, what: "waiting after 4003");
        await Wait.UntilAsync(() => relay.ConnectAttempts == 2);

        Assert.True(relay.ConnectTimes[1] - relay.ConnectTimes[0] >= TimeSpan.FromMilliseconds(500));
    }

    [Fact]
    public async Task Frames_from_a_device_go_to_the_protector_and_its_replies_go_back_addressed()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Hub.Publish(Snapshot(3));
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => relay.BridgeFrames.Any());
        while (relay.BridgeFrames.TryDequeue(out _)) { }

        await relay.SendFrameFromDeviceAsync(RelayHarness.Device, "hello"u8.ToArray());
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => f.DeviceId == RelayHarness.Device && Encoding.ASCII.GetString(f.Payload) == "ack"), what: "reply");
        await relay.SendFrameFromDeviceAsync(RelayHarness.Device, "full"u8.ToArray());
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(f => InsecureTestOnlyPayloadProtector.SequenceOf(f.Payload) == 3), what: "full snapshot on request");

        Assert.Contains(h.Protector.Inbound, i => i.DeviceId == RelayHarness.Device && Encoding.ASCII.GetString(i.Payload) == "hello");
    }

    [Fact]
    public async Task Malformed_frames_from_the_relay_are_dropped_and_the_session_continues()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        h.Start();
        await h.WaitOnlineAsync();

        await relay.SendRawToBridgeAsync([0, 1, 2, 3]); // no sender
        await relay.SendRawToBridgeAsync([200, 1, 2]); // id longer than the frame
        await relay.SendRawToBridgeAsync([3, (byte)'a', (byte)'b', (byte)'c', 1]); // id too short for a device id
        await Wait.UntilAsync(() => h.Uplink.Stats.FramesDropped == 3);

        Assert.Equal(RelayState.Online, h.Uplink.Status.State);
        Assert.Empty(h.Protector.Inbound);
    }

    [Fact]
    public async Task Enrolling_a_device_sends_only_the_hash_and_returns_the_credential_once()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);

        var result = await h.Uplink.EnrollDeviceAsync(RelayHarness.Device, TimeSpan.FromDays(7), CancellationToken.None);

        Assert.True(result.IsSuccess);
        var credential = result.Value!.Credential;
        Assert.Equal(43, credential.Length);
        Assert.Equal(RelayIdentity.HashOf(credential), relay.Devices[RelayHarness.Device]);
        Assert.DoesNotContain(credential, Encoding.UTF8.GetString(relay.Captured));
        Assert.NotNull(result.Value.ExpiresAt);
        Assert.Equal(1, relay.ClaimCount);

        var second = await h.Uplink.EnrollDeviceAsync(RelayHarness.Other, null, CancellationToken.None);
        Assert.NotEqual(credential, second.Value!.Credential);
        Assert.Equal(1, relay.ClaimCount);
        Assert.False((await h.Uplink.EnrollDeviceAsync("bad id", null, CancellationToken.None)).IsSuccess);
    }

    [Fact]
    public async Task Revoking_a_device_deletes_it_at_the_relay_and_stops_sending_to_it()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay);
        await h.Uplink.EnrollDeviceAsync(RelayHarness.Device, null, CancellationToken.None);
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(RelayHarness.Device, true);
        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent == 1);

        var error = await h.Uplink.RevokeDeviceAsync(RelayHarness.Device, CancellationToken.None);

        Assert.Null(error);
        Assert.False(relay.Devices.ContainsKey(RelayHarness.Device));
        Assert.Equal(0, h.Uplink.Stats.DevicesPresent);
    }

    [Fact]
    public async Task A_revoked_pairing_is_removed_at_the_relay_with_retries_and_the_device_gets_nothing_more()
    {
        await using var relay = await FakeRelay.StartAsync();
        var pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), TimeProvider.System);
        var credential = PairingTestFlow.Pair(pairing, remoteAccess: true);
        var deviceId = credential.DeviceId;
        await using var h = await RelayHarness.CreateAsync(relay,
            authorized: id => pairing.Devices.Any(d => d.DeviceId == id && !d.IsRevoked && d.RemoteAccess),
            revocations: pairing);
        await h.Uplink.EnrollDeviceAsync(deviceId, null, CancellationToken.None);
        h.Start();
        await h.WaitOnlineAsync();
        await relay.SendPresenceAsync(deviceId, true);
        h.Hub.Publish(Snapshot(1));
        await Wait.UntilAsync(() => relay.BridgeFrames.Any(), what: "a frame before revocation");

        relay.FailNextRevokes(503, 503);
        pairing.Revoke(deviceId);
        var before = relay.BridgeFrames.Count;
        for (var seq = 2; seq <= 6; seq++) h.Hub.Publish(Snapshot(seq));
        await Wait.UntilAsync(() => !relay.Devices.ContainsKey(deviceId), seconds: 15, what: "device deleted at the relay");

        Assert.Equal(before, relay.BridgeFrames.Count);
        Assert.Equal(3, relay.Requests.Count(r => r.StartsWith("DELETE") && r.EndsWith(deviceId)));
    }

    [Fact]
    public async Task Stopping_closes_the_socket_and_reports_stopped()
    {
        await using var relay = await FakeRelay.StartAsync();
        var h = await RelayHarness.CreateAsync(relay);
        h.Start();
        await h.WaitOnlineAsync();

        await h.DisposeAsync();

        Assert.Equal(RelayState.Stopped, h.Uplink.Status.State);
        await Wait.UntilAsync(() => !relay.BridgeConnected);
    }

    // Security review findings 2, 4 and 5.

    private static PairingService NewPairing() => new(new string('a', 64), new InMemoryPairingStore(), TimeProvider.System);

    private static Func<string, bool> RemoteAuthorized(PairingService pairing) =>
        id => pairing.Devices.Any(d => d.DeviceId == id && !d.IsRevoked && d.RemoteAccess);

    [Fact]
    public async Task A_revocation_made_while_the_relay_is_down_is_sent_after_a_restart()
    {
        await using var relay = await FakeRelay.StartAsync();
        var directory = Path.Combine(Path.GetTempPath(), "simplate-relay-pending-" + Guid.NewGuid().ToString("N")[..8]);
        var pendingPath = Path.Combine(directory, "pending-revocations.json");
        var identityPath = Path.Combine(directory, "relay-identity.json");
        try
        {
            var pairing = NewPairing();
            var deviceId = PairingTestFlow.Pair(pairing, remoteAccess: true).DeviceId;

            // First run: the relay refuses every revoke, then the bridge stops with the revocation unconfirmed.
            using (var first = new RelayUplink(RelayHarness.FastOptions(relay), new JsonFileRelayIdentityStore(identityPath), new JsonFilePendingRevocationStore(pendingPath),
                new InsecureTestOnlyPayloadProtector(), new TelemetryHub(TimeProvider.System), RemoteAuthorized(pairing), _ => true, TimeProvider.System, pairing))
            {
                await first.EnrollDeviceAsync(deviceId, null, CancellationToken.None);
                using var stop = new CancellationTokenSource();
                var run = first.RunAsync(stop.Token);
                await Wait.UntilAsync(() => first.Status.State == RelayState.Online);
                relay.FailRevokesOf(deviceId, 503);
                pairing.Revoke(deviceId);
                await Wait.UntilAsync(() => relay.RevokeRequestsFor(deviceId) >= 2, what: "two failed attempts");
                await stop.CancelAsync();
                await run.WithinAsync("the uplink stopping");
            }
            Assert.True(relay.Devices.ContainsKey(deviceId));
            Assert.Equal([deviceId], new JsonFilePendingRevocationStore(pendingPath).Load());

            // Second run, with the relay working again, sends it without anyone asking.
            relay.StopFailingRevokesOf(deviceId);
            using var second = new RelayUplink(RelayHarness.FastOptions(relay), new JsonFileRelayIdentityStore(identityPath), new JsonFilePendingRevocationStore(pendingPath),
                new InsecureTestOnlyPayloadProtector(), new TelemetryHub(TimeProvider.System), RemoteAuthorized(pairing), _ => true, TimeProvider.System, NewPairing());
            using var stop2 = new CancellationTokenSource();
            var run2 = second.RunAsync(stop2.Token);
            await Wait.UntilAsync(() => !relay.Devices.ContainsKey(deviceId), what: "the revoked device removed at the relay after the restart");
            await Wait.UntilAsync(() => new JsonFilePendingRevocationStore(pendingPath).Load().Count == 0, what: "the pending file emptied");
            await stop2.CancelAsync();
            await run2;
        }
        finally
        {
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public async Task A_revocation_is_recorded_before_the_relay_is_asked_and_cleared_when_the_relay_confirms()
    {
        await using var relay = await FakeRelay.StartAsync();
        var pairing = NewPairing();
        var deviceId = PairingTestFlow.Pair(pairing, remoteAccess: true).DeviceId;
        var pending = new InMemoryPendingRevocationStore();
        await using var h = await RelayHarness.CreateAsync(relay, authorized: RemoteAuthorized(pairing), revocations: pairing, pending: pending);
        await h.Uplink.EnrollDeviceAsync(deviceId, null, CancellationToken.None);
        relay.FailRevokesOf(deviceId, 503);
        h.Start();
        await h.WaitOnlineAsync();

        pairing.Revoke(deviceId);

        Assert.Equal([deviceId], pending.Load()); // written by the revoke call itself, before any answer from the relay
        relay.StopFailingRevokesOf(deviceId);
        await Wait.UntilAsync(() => !relay.Devices.ContainsKey(deviceId), what: "removed at the relay");
        await Wait.UntilAsync(() => pending.Load().Count == 0, what: "pending list cleared");
    }

    [Fact]
    public async Task The_pending_revocation_file_is_private_survives_a_round_trip_and_is_never_replaced_when_unreadable()
    {
        var directory = Path.Combine(Path.GetTempPath(), "simplate-pending-file-" + Guid.NewGuid().ToString("N")[..8]);
        var path = Path.Combine(directory, "pending.json");
        try
        {
            var store = new JsonFilePendingRevocationStore(path);
            Assert.Empty(store.Load());

            store.Save(["device-AAAA-1111", "device-BBBB-2222"]);
            store.Save(["device-BBBB-2222", "device-AAAA-1111", "device-CCCC-3333"]);

            Assert.Equal(["device-BBBB-2222", "device-AAAA-1111", "device-CCCC-3333"], store.Load());
            if (!OperatingSystem.IsWindows())
            {
                Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
                Assert.Equal(["pending.json"], Directory.GetFiles(directory).Select(Path.GetFileName));
            }

            foreach (var bad in new[] { "not json", """{"version":2,"deviceIds":[]}""", """{"version":1,"deviceIds":["bad id"]}""", """{"version":1,"deviceIds":[1]}""" })
            {
                File.WriteAllText(path, bad);
                Assert.Throws<PendingRevocationException>(store.Load);
                Assert.Equal(bad, File.ReadAllText(path));
            }
        }
        finally
        {
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public async Task A_revoke_the_relay_keeps_answering_with_401_does_not_hold_up_the_next_revocation()
    {
        await using var relay = await FakeRelay.StartAsync();
        var pairing = NewPairing();
        var stuck = PairingTestFlow.Pair(pairing, "Stuck", remoteAccess: true, source: "lan-a").DeviceId;
        var next = PairingTestFlow.Pair(pairing, "Next", remoteAccess: true, source: "lan-b").DeviceId;
        await using var h = await RelayHarness.CreateAsync(relay, authorized: RemoteAuthorized(pairing), revocations: pairing);
        await h.Uplink.EnrollDeviceAsync(stuck, null, CancellationToken.None);
        await h.Uplink.EnrollDeviceAsync(next, null, CancellationToken.None);
        h.Start();
        await h.WaitOnlineAsync();
        relay.FailRevokesOf(stuck, 401);

        pairing.Revoke(stuck);
        pairing.Revoke(next);

        await Wait.UntilAsync(() => !relay.Devices.ContainsKey(next), seconds: 5, what: "the second device removed while the first is refused");
        Assert.True(relay.Devices.ContainsKey(stuck));
        Assert.True(relay.ClaimCount >= 2, "a 401 means the relay may have forgotten the pair, so the bridge claims it again");

        // The refused one is not forgotten: once the relay accepts it, it is sent again.
        relay.StopFailingRevokesOf(stuck);
        await Wait.UntilAsync(() => !relay.Devices.ContainsKey(stuck), seconds: 10, what: "the first device removed once the relay recovers");
    }

    [Fact]
    public async Task A_refusal_the_relay_gives_for_a_bad_request_is_not_retried_for_ever()
    {
        await using var relay = await FakeRelay.StartAsync();
        var pairing = NewPairing();
        var deviceId = PairingTestFlow.Pair(pairing, remoteAccess: true).DeviceId;
        var pending = new InMemoryPendingRevocationStore();
        await using var h = await RelayHarness.CreateAsync(relay, authorized: RemoteAuthorized(pairing), revocations: pairing, pending: pending);
        await h.Uplink.EnrollDeviceAsync(deviceId, null, CancellationToken.None);
        relay.FailRevokesOf(deviceId, 409);
        h.Start();
        await h.WaitOnlineAsync();

        pairing.Revoke(deviceId);
        await Task.Delay(1500);

        Assert.InRange(relay.RevokeRequestsFor(deviceId), 1, 12);
        Assert.Equal([deviceId], pending.Load()); // still recorded, so a later run or a recovered relay removes it
    }

    private static async Task SendManyPresenceNoticesAsync(FakeRelay relay, int count)
    {
        for (var i = 0; i < count; i++) await relay.SendPresenceAsync($"junk-{i:D6}", true);
    }

    [Fact]
    public async Task Presence_notices_for_devices_the_bridge_does_not_know_are_ignored()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay, known: id => id == RelayHarness.Device);
        h.Start();
        await h.WaitOnlineAsync();

        await SendManyPresenceNoticesAsync(relay, 3000);
        await relay.SendPresenceAsync(RelayHarness.Device, true);

        await Wait.UntilAsync(() => h.Uplink.Stats.DevicesPresent >= 1, what: "the known device present");
        Assert.Equal(1, h.Uplink.Stats.DevicesPresent);
    }

    [Fact]
    public async Task The_set_of_present_devices_has_a_cap_even_when_every_id_is_acceptable()
    {
        await using var relay = await FakeRelay.StartAsync();
        await using var h = await RelayHarness.CreateAsync(relay, known: _ => true);
        h.Start();
        await h.WaitOnlineAsync();

        await SendManyPresenceNoticesAsync(relay, 3000);
        await relay.SendPresenceAsync(RelayHarness.Device, false); // a notice processed after all the others
        await Task.Delay(500);

        Assert.InRange(h.Uplink.Stats.DevicesPresent, 1, RelayUplink.MaxPresentDevices);
    }
}

public class RelayFramesTests
{
    [Fact]
    public void A_broadcast_frame_has_a_zero_length_and_an_addressed_frame_carries_the_id()
    {
        Assert.Equal(new byte[] { 0, 1, 2, 3 }, RelayFrames.Encode(null, new byte[] { 1, 2, 3 }));
        byte[] expected = [9, .. "device-01"u8.ToArray(), 7];
        Assert.Equal(expected, RelayFrames.Encode("device-01", new byte[] { 7 }));
    }

    [Fact]
    public void A_frame_from_the_relay_names_the_sender()
    {
        byte[] frame = [9, .. "device-01"u8.ToArray(), 1, 2];

        Assert.True(RelayFrames.TryDecode(frame, out var id, out var payload));

        Assert.Equal("device-01", id);
        Assert.Equal(new byte[] { 1, 2 }, payload);
    }

    [Theory]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("has space")]
    [InlineData("caf\u00e9-device")]
    [InlineData("device/../x")]
    public void Ids_the_relay_would_refuse_are_refused_here(string id)
    {
        Assert.False(RelayFrames.IsValidDeviceId(id));
        Assert.Throws<ArgumentException>(() => RelayFrames.Encode(id, new byte[] { 1 }));
    }

    [Fact]
    public void The_frame_size_limits_match_the_relay()
    {
        Assert.Equal(64 * 1024, RelayFrames.MaxFrameBytes);
        Assert.Equal(RelayFrames.MaxFrameBytes, RelayFrames.Encode(null, new byte[RelayFrames.MaxPayloadBytes]).Length);
        Assert.Throws<ArgumentException>(() => RelayFrames.Encode(null, new byte[RelayFrames.MaxPayloadBytes + 1]));
        Assert.Throws<ArgumentException>(() => RelayFrames.Encode(null, []));
        Assert.True(RelayFrames.IsValidDeviceId(new string('a', 64)));
        Assert.False(RelayFrames.IsValidDeviceId(new string('a', 65)));
    }

    [Theory]
    [InlineData(new byte[] { })]
    [InlineData(new byte[] { 0 })]
    [InlineData(new byte[] { 0, 1 })] // no sender
    [InlineData(new byte[] { 65, 1 })] // id longer than 64
    [InlineData(new byte[] { 9, 1, 2 })] // id longer than the frame
    [InlineData(new byte[] { 3, 0xFF, 0xFE, 0xFD, 1 })] // not ASCII
    public void Malformed_frames_from_the_relay_are_not_decoded(byte[] frame)
    {
        Assert.False(RelayFrames.TryDecode(frame, out _, out _));
    }

    [Fact]
    public void A_frame_with_an_id_and_no_payload_is_malformed()
    {
        byte[] frame = [9, .. "device-01"u8.ToArray()];
        Assert.False(RelayFrames.TryDecode(frame, out _, out _));
    }

    [Fact]
    public void The_credential_hash_is_SHA256_hex_of_the_text()
    {
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData("abc"u8)), RelayIdentity.HashOf("abc"));
        var identity = RelayIdentity.Create();
        Assert.Equal(43, identity.BridgeCredential.Length);
        Assert.Equal(22, identity.PairId.Length);
        Assert.Matches("^[0-9a-f]{64}$", identity.CredentialHash);
    }
}
