using System.Diagnostics;
using System.Net.WebSockets;
using System.Text;
using SimPlate.Adapter.Protocol;
using SimPlate.Host.Lan;
using Xunit;
using static SimPlate.Host.Tests.LanHarness;

namespace SimPlate.Host.Tests;

// The authenticated telemetry WebSocket over real sockets (R4, R5, R12.1).
public class LanServerTelemetryTests
{
    [Fact]
    public async Task A_device_gets_the_latest_snapshot_on_connect_and_each_later_one_as_a_contract_document()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));

        using var socket = await lan.ConnectTelemetryAsync(credential);
        var first = await ReceiveSnapshotAsync(socket);
        lan.Hub.Publish(Snapshot(1, lat: -33.9));
        var second = await ReceiveSnapshotAsync(socket, atLeastSeq: 1);

        Assert.Equal(0, first.Seq);
        Assert.True(first.Full);
        Assert.Equal(1, second.Seq);
        Assert.Equal(-33.9, second.Position!.Lat);
        Assert.Equal(SimState.Live, second.State);
    }

    [Fact]
    public async Task The_disconnected_state_reaches_clients_unchanged()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        using var socket = await lan.ConnectTelemetryAsync(credential);
        await ReceiveSnapshotAsync(socket);

        lan.Hub.AdapterDown();

        var down = await ReceiveSnapshotAsync(socket, atLeastSeq: 1);
        Assert.Equal(SimState.Disconnected, down.State);
        Assert.Null(down.Position);
    }

    [Fact]
    public async Task A_browser_style_client_sends_the_credential_as_a_subprotocol_and_the_server_never_echoes_it()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));

        using var socket = await lan.ConnectTelemetryAsync(credential, viaSubprotocol: true);

        Assert.Equal(BridgeServer.TelemetrySubprotocol, socket.SubProtocol);
        Assert.Equal(0, (await ReceiveSnapshotAsync(socket)).Seq);
    }

    [Fact]
    public async Task A_bearer_subprotocol_without_the_telemetry_subprotocol_is_refused()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        using var socket = new ClientWebSocket();
        socket.Options.AddSubProtocol("bearer." + credential);

        using var bound = new CancellationTokenSource(Bounded.Limit);
        var refused = await Assert.ThrowsAsync<WebSocketException>(() => socket.ConnectAsync(new Uri($"wss://127.0.0.1:{lan.EndPoint.Port}/v1/telemetry"), new HttpMessageInvoker(lan.NewHandler()), bound.Token));

        Assert.Contains("400", refused.Message);
    }

    [Theory]
    [InlineData(null, "401")]
    [InlineData("nobody.wrong-secret", "401")]
    [InlineData("garbage", "401")]
    public async Task A_socket_without_a_valid_credential_is_refused_before_the_upgrade(string? credential, string status)
    {
        await using var lan = await LanHarness.StartAsync();

        var refused = await Assert.ThrowsAsync<WebSocketException>(() => lan.ConnectTelemetryAsync(credential));

        Assert.Contains(status, refused.Message);
        Assert.Equal(0, lan.Server.Stats.TelemetryOpened);
    }

    [Fact]
    public async Task A_revoked_credential_cannot_open_a_socket()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Pairing.Revoke(lan.Pairing.Devices.Single().DeviceId);

        var refused = await Assert.ThrowsAsync<WebSocketException>(() => lan.ConnectTelemetryAsync(credential));

        Assert.Contains("403", refused.Message);
    }

    [Fact]
    public async Task Revoking_a_device_closes_its_socket_with_4001_and_it_reads_nothing_after()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        var other = await lan.PairOverHttpAsync(name: "Second device");
        lan.Hub.Publish(Snapshot(0));
        using var socket = await lan.ConnectTelemetryAsync(credential);
        using var unaffected = await lan.ConnectTelemetryAsync(other);
        await ReceiveSnapshotAsync(socket);
        await ReceiveSnapshotAsync(unaffected);

        lan.Pairing.Revoke(credential[..credential.IndexOf('.')]);
        for (var seq = 1; seq <= 5; seq++) lan.Hub.Publish(Snapshot(seq));

        var after = new List<long>();
        int? code = null;
        string? reason = null;
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var buffer = new byte[8192];
        while (code is null)
        {
            var result = await socket.ReceiveAsync(buffer, cts.Token);
            if (result.MessageType == WebSocketMessageType.Close)
            {
                code = (int?)socket.CloseStatus;
                reason = socket.CloseStatusDescription;
            }
            else
            {
                after.Add(System.Text.Json.Nodes.JsonNode.Parse(Encoding.UTF8.GetString(buffer, 0, result.Count))!["seq"]!.GetValue<long>());
            }
        }

        Assert.Equal(BridgeServer.CloseDeviceRevoked, code);
        Assert.Equal("device_revoked", reason);
        Assert.Empty(after);
        Assert.Equal(5, (await ReceiveSnapshotAsync(unaffected, atLeastSeq: 5)).Seq);
        Assert.Equal(1, lan.Server.Stats.TelemetryRevokedClosed);
    }

    [Fact]
    public async Task A_client_can_ask_for_a_full_snapshot_and_gets_it_again_with_the_full_flag()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        lan.Hub.Publish(Snapshot(1));
        using var socket = await lan.ConnectTelemetryAsync(credential);
        Assert.Equal(1, (await ReceiveSnapshotAsync(socket)).Seq);

        await SendTextAsync(socket, """{"type":"requestFull"}""");

        var again = await ReceiveSnapshotAsync(socket);
        Assert.Equal(1, again.Seq);
        Assert.True(again.Full);
    }

    [Fact]
    public async Task Unknown_control_messages_are_ignored_and_bad_ones_close_the_socket_with_a_standard_code()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { MaxTelemetryClientsPerDevice = 10 });
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));

        using var tolerant = await lan.ConnectTelemetryAsync(credential);
        await ReceiveSnapshotAsync(tolerant);
        await SendTextAsync(tolerant, """{"type":"somethingNew","x":1}""");
        lan.Hub.Publish(Snapshot(1));
        Assert.Equal(1, (await ReceiveSnapshotAsync(tolerant, atLeastSeq: 1)).Seq);

        using var garbage = await lan.ConnectTelemetryAsync(credential);
        await SendTextAsync(garbage, "{not json");
        Assert.Equal(1007, (await WaitForCloseAsync(garbage)).Code);

        using var duplicate = await lan.ConnectTelemetryAsync(credential);
        await SendTextAsync(duplicate, """{"type":"requestFull","type":"requestFull"}""");
        Assert.Equal(1007, (await WaitForCloseAsync(duplicate)).Code);

        using var binary = await lan.ConnectTelemetryAsync(credential);
        using var sendBound = new CancellationTokenSource(Bounded.Limit);
        await binary.SendAsync(new byte[] { 1, 2, 3 }, WebSocketMessageType.Binary, true, sendBound.Token);
        Assert.Equal(1003, (await WaitForCloseAsync(binary)).Code);

        using var large = await lan.ConnectTelemetryAsync(credential);
        await SendTextAsync(large, new string('x', 2000));
        Assert.Equal(1009, (await WaitForCloseAsync(large)).Code);
    }

    [Fact]
    public async Task A_client_that_floods_control_messages_is_closed_with_4003()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { TelemetryControlMessages = new RateLimit(3, TimeSpan.FromHours(1)) });
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        using var socket = await lan.ConnectTelemetryAsync(credential);

        for (var i = 0; i < 6; i++)
        {
            try
            {
                await SendTextAsync(socket, """{"type":"requestFull"}""");
            }
            catch (WebSocketException)
            {
                break;
            }
        }

        var (code, reason) = await WaitForCloseAsync(socket);
        Assert.Equal(BridgeServer.CloseRateLimited, code);
        Assert.Equal("rate_limited", reason);
    }

    [Theory]
    [InlineData("""{"type":"somethingElse","payload":"x"}""")]
    [InlineData("""{"no":"type"}""")]
    [InlineData("""{"type":"requestFull","extra":[1,2,3]}""")]
    public async Task A_client_that_floods_messages_of_an_unknown_type_is_closed_with_4003_too(string message)
    {
        await using var lan = await LanHarness.StartAsync(o => o with { TelemetryControlMessages = new RateLimit(3, TimeSpan.FromHours(1)) });
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        using var socket = await lan.ConnectTelemetryAsync(credential);

        for (var i = 0; i < 8; i++)
        {
            try
            {
                await SendTextAsync(socket, message);
            }
            catch (WebSocketException)
            {
                break;
            }
        }

        var (code, reason) = await WaitForCloseAsync(socket);
        Assert.Equal(BridgeServer.CloseRateLimited, code);
        Assert.Equal("rate_limited", reason);
    }

    [Fact]
    public async Task Sockets_per_device_and_in_all_are_capped()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { MaxTelemetryClientsPerDevice = 2, MaxTelemetryClients = 3 });
        var a = await lan.PairOverHttpAsync(name: "A");
        var b = await lan.PairOverHttpAsync(name: "B");
        using var a1 = await lan.ConnectTelemetryAsync(a);
        using var a2 = await lan.ConnectTelemetryAsync(a);

        var third = await Assert.ThrowsAsync<WebSocketException>(() => lan.ConnectTelemetryAsync(a));
        using var b1 = await lan.ConnectTelemetryAsync(b);
        var fourth = await Assert.ThrowsAsync<WebSocketException>(() => lan.ConnectTelemetryAsync(b));

        Assert.Contains("429", third.Message);
        Assert.Contains("429", fourth.Message);
        Assert.Equal(3, lan.Server.Stats.TelemetryActive);
    }

    [Fact]
    public async Task Socket_connects_are_rate_limited_per_source()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { SocketConnectLimit = new RateLimit(2, TimeSpan.FromHours(1)) });
        var credential = await lan.PairOverHttpAsync();
        using var first = await lan.ConnectTelemetryAsync(credential);
        using var second = await lan.ConnectTelemetryAsync(credential);

        var third = await Assert.ThrowsAsync<WebSocketException>(() => lan.ConnectTelemetryAsync(credential));

        Assert.Contains("429", third.Message);
    }

    [Fact]
    public async Task A_client_that_drops_the_connection_does_not_disturb_the_others()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        using var healthy = await lan.ConnectTelemetryAsync(credential);
        var vanishing = await lan.ConnectTelemetryAsync(credential);
        await ReceiveSnapshotAsync(vanishing);

        vanishing.Abort();
        for (var seq = 1; seq <= 20; seq++) lan.Hub.Publish(Snapshot(seq));

        Assert.Equal(20, (await ReceiveSnapshotAsync(healthy, atLeastSeq: 20)).Seq);
        await WaitUntilAsync(() => lan.Server.Stats.TelemetryActive == 1);
    }

    // Security finding H1: one slow or broken client must not stall the hub or the other clients.
    [Fact]
    public async Task A_client_that_stops_reading_never_delays_the_hub_or_another_client()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { TelemetrySendTimeout = TimeSpan.FromSeconds(30), SocketSendBufferBytes = 16 * 1024 });
        var stuckCredential = await lan.PairOverHttpAsync(name: "Stuck");
        var healthyCredential = await lan.PairOverHttpAsync(name: "Healthy");
        lan.Hub.Publish(Snapshot(0));
        using var stuck = await lan.ConnectNonReadingTelemetryAsync(stuckCredential);
        using var healthy = await lan.ConnectTelemetryAsync(healthyCredential);
        await ReceiveSnapshotAsync(healthy);

        var healthyLast = 0L;
        var reader = Task.Run(async () =>
        {
            try
            {
                while (true) Volatile.Write(ref healthyLast, (await ReceiveSnapshotAsync(healthy, 0, TimeSpan.FromSeconds(30))).Seq);
            }
            catch (Exception e) when (e is WebSocketException or OperationCanceledException or TimeoutException)
            {
                // The test ended.
            }
        });

        // Publish about every 100 microseconds for a few seconds. The non-reading client's socket fills at some point. The hub must never wait for it.
        long lastSeq = 0;
        var slowest = TimeSpan.Zero;
        var until = DateTime.UtcNow + TimeSpan.FromSeconds(6);
        await Task.Run(() =>
        {
            while (DateTime.UtcNow < until)
            {
                var watch = Stopwatch.StartNew();
                lan.Hub.Publish(Snapshot(++lastSeq));
                watch.Stop();
                if (watch.Elapsed > slowest) slowest = watch.Elapsed;
                var pause = Stopwatch.StartNew();
                while (pause.Elapsed < TimeSpan.FromTicks(1000)) Thread.SpinWait(20);
            }
        });

        Assert.True(slowest < TimeSpan.FromMilliseconds(250), $"slowest publish {slowest.TotalMilliseconds} ms");
        // The healthy client is up to date, and it did not wait for the stuck one.
        await WaitUntilAsync(() => Volatile.Read(ref healthyLast) >= lastSeq);
        Assert.Equal(lastSeq, Volatile.Read(ref healthyLast));
        Assert.Equal(2, lan.Server.Stats.TelemetryActive);
        healthy.Abort();
        await reader.WithinAsync("the healthy client's reader");
    }

    private static async Task WaitUntilAsync(Func<bool> condition, int seconds = 15)
    {
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(seconds);
        while (!condition())
        {
            if (DateTime.UtcNow > deadline) throw new TimeoutException("the condition did not hold in time");
            await Task.Delay(20);
        }
    }
}
