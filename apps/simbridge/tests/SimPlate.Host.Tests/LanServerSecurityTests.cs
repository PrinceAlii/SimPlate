using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using SimPlate.Host.Lan;
using Xunit;
using static SimPlate.Host.Tests.LanHarness;

namespace SimPlate.Host.Tests;

// Strict origin and host checks, size limits, and rate limits by real source address (R4.3).
public class LanServerSecurityTests
{
    private const string AppOrigin = "https://app.simplate.test";

    [Fact]
    public async Task A_request_for_a_host_name_the_bridge_was_not_given_is_refused()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();

        var rebound = await GetAsync(client, "v1/bridge", configure: r => r.Headers.Host = "attacker.example:47651");
        var byName = await GetAsync(client, "v1/bridge", configure: r => r.Headers.Host = "localhost");
        var byAddress = await GetAsync(client, "v1/bridge", configure: r => r.Headers.Host = "192.168.1.20:47651");
        var byV6 = await GetAsync(client, "v1/bridge", configure: r => r.Headers.Host = "[::1]:47651");

        Assert.Equal(HttpStatusCode.Forbidden, rebound.Status);
        Assert.Equal("permission_denied", ErrorCode(rebound.Text));
        Assert.Equal(HttpStatusCode.OK, byName.Status);
        Assert.Equal(HttpStatusCode.OK, byAddress.Status);
        Assert.Equal(HttpStatusCode.OK, byV6.Status);
        Assert.Equal(1, lan.Server.Stats.HostsRefused);
    }

    [Fact]
    public async Task A_configured_host_name_is_accepted()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { AllowedHostNames = ["Flight-PC"] });
        using var client = lan.NewHttpClient();

        var named = await GetAsync(client, "v1/bridge", configure: r => r.Headers.Host = "flight-pc.:47651");

        Assert.Equal(HttpStatusCode.OK, named.Status);
    }

    [Fact]
    public async Task By_default_no_browser_origin_is_accepted_but_a_native_client_is()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var credential = await lan.PairOverHttpAsync(client);

        var native = await GetAsync(client, "v1/folders", credential);
        var browser = await GetAsync(client, "v1/folders", credential, r => r.Headers.TryAddWithoutValidation("Origin", AppOrigin));
        var nullOrigin = await GetAsync(client, "v1/folders", credential, r => r.Headers.TryAddWithoutValidation("Origin", "null"));

        Assert.Equal(HttpStatusCode.OK, native.Status);
        Assert.Equal(HttpStatusCode.Forbidden, browser.Status);
        Assert.Equal(HttpStatusCode.Forbidden, nullOrigin.Status);
        Assert.False(browser.Response.Headers.Contains("Access-Control-Allow-Origin"));
        Assert.Equal("permission_denied", ErrorCode(browser.Text));
    }

    [Fact]
    public async Task A_WebSocket_from_an_unlisted_origin_is_refused_even_with_a_valid_credential()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();

        var refused = await Assert.ThrowsAsync<WebSocketException>(() => lan.ConnectTelemetryAsync(credential, origin: AppOrigin));

        Assert.Contains("403", refused.Message);
        Assert.Equal(0, lan.Server.Stats.TelemetryOpened);
        Assert.Equal(1, lan.Server.Stats.OriginsRefused);
    }

    [Theory]
    [InlineData("https://app.simplate.test")]
    [InlineData("HTTPS://APP.SIMPLATE.TEST")]
    [InlineData("https://app.simplate.test:443")]
    public async Task A_listed_origin_is_accepted_in_any_spelling_and_gets_exact_CORS_headers(string sent)
    {
        await using var lan = await LanHarness.StartAsync(o => o with { AllowedOrigins = [AppOrigin] });
        using var client = lan.NewHttpClient();
        var credential = await lan.PairOverHttpAsync(client);

        var response = await GetAsync(client, "v1/folders", credential, r => r.Headers.TryAddWithoutValidation("Origin", sent));

        Assert.Equal(HttpStatusCode.OK, response.Status);
        Assert.Equal(AppOrigin, response.Response.Headers.GetValues("Access-Control-Allow-Origin").Single());
        Assert.Equal("Origin", response.Response.Headers.GetValues("Vary").Single());
    }

    [Theory]
    [InlineData("https://app.simplate.test.evil.example")]
    [InlineData("http://app.simplate.test")]
    [InlineData("https://app.simplate.test:8443")]
    [InlineData("https://evil.example")]
    [InlineData("null")]
    [InlineData("https://app.simplate.test/")]
    public async Task Origins_that_are_not_exactly_listed_are_refused(string sent)
    {
        await using var lan = await LanHarness.StartAsync(o => o with { AllowedOrigins = [AppOrigin] });
        using var client = lan.NewHttpClient();

        var response = await GetAsync(client, "v1/bridge", configure: r => r.Headers.TryAddWithoutValidation("Origin", sent));

        Assert.Equal(HttpStatusCode.Forbidden, response.Status);
    }

    [Fact]
    public async Task Two_Origin_headers_are_refused()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { AllowedOrigins = [AppOrigin] });
        using var client = lan.NewHttpClient();

        var response = await GetAsync(client, "v1/bridge", configure: r =>
        {
            r.Headers.TryAddWithoutValidation("Origin", AppOrigin);
            r.Headers.TryAddWithoutValidation("Origin", AppOrigin);
        });

        Assert.Equal(HttpStatusCode.Forbidden, response.Status);
    }

    [Fact]
    public async Task A_preflight_from_a_listed_origin_is_answered_and_from_any_other_it_is_not()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { AllowedOrigins = [AppOrigin] });
        using var client = lan.NewHttpClient();

        HttpRequestMessage Preflight(string origin) => new(HttpMethod.Options, "v1/folders")
        {
            Headers =
            {
                { "Origin", origin },
                { "Access-Control-Request-Method", "GET" },
                { "Access-Control-Request-Headers", "authorization" },
                { "Access-Control-Request-Private-Network", "true" },
            },
        };

        using var allowed = await client.SendAsync(Preflight(AppOrigin));
        using var refused = await client.SendAsync(Preflight("https://evil.example"));
        using var bare = await client.SendAsync(new HttpRequestMessage(HttpMethod.Options, "v1/folders"));

        Assert.Equal(HttpStatusCode.NoContent, allowed.StatusCode);
        Assert.Equal(AppOrigin, allowed.Headers.GetValues("Access-Control-Allow-Origin").Single());
        Assert.Equal("true", allowed.Headers.GetValues("Access-Control-Allow-Private-Network").Single());
        Assert.Contains("authorization", allowed.Headers.GetValues("Access-Control-Allow-Headers").Single());
        Assert.DoesNotContain("PUT", allowed.Headers.GetValues("Access-Control-Allow-Methods").Single());
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.False(refused.Headers.Contains("Access-Control-Allow-Private-Network"));
        Assert.Equal(HttpStatusCode.MethodNotAllowed, bare.StatusCode);
    }

    [Fact]
    public async Task A_credential_in_the_URL_is_not_read()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var credential = await lan.PairOverHttpAsync(client);

        var response = await GetAsync(client, $"v1/folders?access_token={credential}&credential={credential}");

        Assert.Equal(HttpStatusCode.Unauthorized, response.Status);
    }

    [Fact]
    public async Task Unknown_routes_and_methods_get_an_error_document_and_safe_headers()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();

        var unknown = await GetAsync(client, "v1/admin");
        var root = await GetAsync(client, "");
        var wrongMethod = await client.PutAsync("v1/bridge", new StringContent("{}"));

        Assert.Equal(HttpStatusCode.NotFound, unknown.Status);
        Assert.Equal("internal", ErrorCode(unknown.Text));
        Assert.Equal(HttpStatusCode.NotFound, root.Status);
        Assert.Equal(HttpStatusCode.MethodNotAllowed, wrongMethod.StatusCode);
        Assert.Contains("GET", wrongMethod.Content.Headers.Allow);
        Assert.Equal("nosniff", unknown.Response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.False(unknown.Response.Headers.Contains("Server"));
        Assert.Equal("no-store", unknown.Response.Headers.CacheControl!.ToString());
    }

    [Fact]
    public async Task Every_request_over_the_per_source_limit_gets_429_with_Retry_After()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { GeneralLimit = new RateLimit(4, TimeSpan.FromHours(1)) });
        using var client = lan.NewHttpClient();

        var statuses = new List<HttpStatusCode>();
        HttpResponseMessage? last = null;
        for (var i = 0; i < 6; i++)
        {
            last = (await GetAsync(client, "v1/bridge")).Response;
            statuses.Add(last.StatusCode);
        }

        Assert.Equal(4, statuses.Count(s => s == HttpStatusCode.OK));
        Assert.Equal(2, statuses.Count(s => s == HttpStatusCode.TooManyRequests));
        Assert.Equal("rate_limited", ErrorCode(await last!.Content.ReadAsStringAsync()));
        Assert.NotNull(last.Headers.RetryAfter);
    }

    [Fact]
    public async Task Headers_over_the_limit_are_refused()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();

        var response = await GetAsync(client, "v1/bridge", configure: r => r.Headers.TryAddWithoutValidation("X-Padding", new string('a', 20_000)));

        Assert.Equal(HttpStatusCode.RequestHeaderFieldsTooLarge, response.Status);
    }

    [Fact]
    public async Task One_source_cannot_hold_more_connections_than_the_cap_and_others_are_unaffected()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { MaxConnectionsPerSource = 3 });
        var held = new List<TcpClient>();
        try
        {
            for (var i = 0; i < 3; i++)
            {
                var c = new TcpClient();
                await c.ConnectAsync(IPAddress.Loopback, lan.EndPoint.Port);
                held.Add(c);
            }
            await Task.Delay(200);

            // The fourth is accepted by the operating system and closed by the server before the TLS handshake.
            using var fourth = new TcpClient();
            await fourth.ConnectAsync(IPAddress.Loopback, lan.EndPoint.Port);
            var stream = fourth.GetStream();
            var buffer = new byte[1];
            var closed = false;
            try
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                closed = await stream.ReadAsync(buffer, cts.Token) == 0;
            }
            catch (IOException)
            {
                closed = true;
            }

            Assert.True(closed);
            Assert.True(lan.Server.Stats.ConnectionsRefused >= 1);
        }
        finally
        {
            foreach (var c in held) c.Dispose();
        }

        // Once the held connections end, the source can connect again.
        await Task.Delay(300);
        using var client = lan.NewHttpClient();
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(client, "v1/bridge")).Status);
    }

    [Fact]
    public async Task A_connection_that_idles_before_the_handshake_holds_its_slot_against_its_source()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { MaxConnectionsPerSource = 1 });
        using var idle = new TcpClient();
        await idle.ConnectAsync(IPAddress.Loopback, lan.EndPoint.Port);

        // While the idle connection is open, this source has no room for a second one.
        using var second = new TcpClient();
        await second.ConnectAsync(IPAddress.Loopback, lan.EndPoint.Port);
        var buffer = new byte[1];
        var closed = false;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            closed = await second.GetStream().ReadAsync(buffer, cts.Token) == 0;
        }
        catch (IOException)
        {
            closed = true;
        }
        Assert.True(closed);
    }

    private static async Task<TcpClient> OpenIdleAsync(int port)
    {
        var idle = new TcpClient();
        await idle.ConnectAsync(IPAddress.Loopback, port);
        return idle;
    }

    // Security review finding 6.

    [Fact]
    public async Task A_full_server_still_admits_a_device_because_idle_connections_are_dropped_to_make_room()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { MaxConcurrentConnections = 4, MaxConnectionsPerSource = 64 });
        var idle = new List<TcpClient>();
        try
        {
            for (var i = 0; i < 4; i++) idle.Add(await OpenIdleAsync(lan.EndPoint.Port));
            await Task.Delay(300);

            using var client = lan.NewHttpClient();
            var info = await GetAsync(client, "v1/bridge");

            Assert.Equal(HttpStatusCode.OK, info.Status);
            Assert.True(lan.Server.Stats.ConnectionsEvicted >= 1);
            Assert.Equal(0, lan.Server.Stats.ConnectionsRefused);
        }
        finally
        {
            foreach (var c in idle) c.Dispose();
        }
    }

    [Fact]
    public async Task A_flood_of_idle_connections_does_not_drop_a_paired_device_that_is_connected()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { MaxConcurrentConnections = 6, MaxConnectionsPerSource = 64 });
        var credential = await lan.PairOverHttpAsync();
        using var socket = await lan.ConnectTelemetryAsync(credential);
        lan.Hub.Publish(Snapshot(0));
        await ReceiveSnapshotAsync(socket);
        var idle = new List<TcpClient>();
        try
        {
            for (var i = 0; i < 20; i++)
            {
                idle.Add(await OpenIdleAsync(lan.EndPoint.Port));
                await Task.Delay(20);
            }
            await Task.Delay(300);

            Assert.Equal(WebSocketState.Open, socket.State);
            lan.Hub.Publish(Snapshot(1));
            Assert.Equal(1, (await ReceiveSnapshotAsync(socket, atLeastSeq: 1)).Seq);
            Assert.True(lan.Server.Stats.ConnectionsEvicted >= 10);
        }
        finally
        {
            foreach (var c in idle) c.Dispose();
        }
    }

    [Fact]
    public async Task The_server_stops_cleanly_with_an_open_telemetry_socket()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        using var socket = await lan.ConnectTelemetryAsync(credential);

        await lan.Server.StopAsync();

        var (code, _) = await WaitForCloseAsync(socket);
        Assert.True(code is null or 1001, $"close code {code}");
        Assert.Equal(0, lan.Server.Stats.TelemetryActive);
    }
}
