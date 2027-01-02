using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using SimPlate.Host.Relay;

namespace SimPlate.Host.Tests;

/// <summary>
/// TEST ONLY. A stand-in for the cloud relay, written from <c>services/cloud/README.md</c> and <c>src/relay/protocol.ts</c>, on a loopback port. It
/// is not the real Durable Object, so a passing test shows agreement with that description and not with a deployed relay. It keeps every byte
/// it receives (headers, bodies, frames) in <see cref="Captured"/> so tests can scan for plaintext.
/// </summary>
public sealed class FakeRelay : IAsyncDisposable
{
    private readonly WebApplication _app;
    private readonly object _gate = new();
    private readonly List<byte[]> _captured = [];
    private WebSocket? _bridge;
    private string? _bridgeHash;
    private long _frames;
    private DateTime _window = DateTime.UtcNow;
    private readonly ConcurrentQueue<int> _claimStatuses = new();
    private readonly ConcurrentQueue<int> _connectStatuses = new();
    private readonly ConcurrentQueue<int> _revokeStatuses = new();
    private readonly ConcurrentDictionary<string, int> _revokeStatusByDevice = new(StringComparer.Ordinal);

    private FakeRelay(WebApplication app, Uri address)
    {
        _app = app;
        Address = address;
    }

    public Uri Address { get; }

    public int ClaimCount { get; private set; }

    public int ConnectAttempts { get; private set; }

    public List<string> Requests { get; } = [];

    public string? ClaimedHash => _bridgeHash;

    public ConcurrentDictionary<string, string> Devices { get; } = new(StringComparer.Ordinal);

    public ConcurrentQueue<(string? DeviceId, byte[] Payload)> BridgeFrames { get; } = new();

    public ConcurrentQueue<string> BridgeTexts { get; } = new();

    public int? ClosedWith { get; private set; }

    public int BudgetViolations { get; private set; }

    public int MalformedFrames { get; private set; }

    public Func<int>? RelayFramesPerSecond { get; set; }

    public DateTime? LastConnectAt { get; private set; }

    public List<DateTime> ConnectTimes { get; } = [];

    public bool BridgeConnected
    {
        get
        {
            lock (_gate) return _bridge is { State: WebSocketState.Open };
        }
    }

    /// <summary>Every byte the relay received: request lines, headers, bodies and frames.</summary>
    public byte[] Captured
    {
        get
        {
            lock (_gate) return [.. _captured.SelectMany(b => b)];
        }
    }

    public void FailNextClaims(params int[] statuses) => Array.ForEach(statuses, _claimStatuses.Enqueue);

    public void FailNextConnects(params int[] statuses) => Array.ForEach(statuses, _connectStatuses.Enqueue);

    public void FailNextRevokes(params int[] statuses) => Array.ForEach(statuses, _revokeStatuses.Enqueue);

    /// <summary>Answers every revoke of this device with <paramref name="status"/> until <see cref="StopFailingRevokesOf"/>. Other devices are unaffected.</summary>
    public void FailRevokesOf(string deviceId, int status) => _revokeStatusByDevice[deviceId] = status;

    public void StopFailingRevokesOf(string deviceId) => _revokeStatusByDevice.TryRemove(deviceId, out _);

    /// <summary>How many revoke requests the relay received for this device.</summary>
    public int RevokeRequestsFor(string deviceId)
    {
        lock (_gate) return Requests.Count(r => r.StartsWith("DELETE", StringComparison.Ordinal) && r.EndsWith(deviceId, StringComparison.Ordinal));
    }

    public static async Task<FakeRelay> StartAsync()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        // The default lifetime would take SIGTERM away from the test process and leave it running.
        Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions.AddSingleton<Microsoft.Extensions.Hosting.IHostLifetime, SimPlate.Host.Lan.NoSignalLifetime>(builder.Services);
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var app = builder.Build();
        app.UseWebSockets();
        FakeRelay? relay = null;
        app.Run(context => relay!.HandleAsync(context));
        await app.StartAsync();
        var address = new Uri(app.Urls.First());
        relay = new FakeRelay(app, address);
        return relay;
    }

    public async ValueTask DisposeAsync()
    {
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        await _app.StopAsync(stop.Token);
        await _app.DisposeAsync();
    }

    /// <summary>Tells the bridge a device connected or left, as the relay does.</summary>
    public Task SendPresenceAsync(string deviceId, bool online) =>
        SendToBridgeAsync(WebSocketMessageType.Text, Encoding.UTF8.GetBytes(new JsonObject { ["type"] = "device", ["deviceId"] = deviceId, ["online"] = online }.ToJsonString()));

    /// <summary>A frame from a device: one length byte, the device id, then the payload.</summary>
    public Task SendFrameFromDeviceAsync(string deviceId, byte[] payload) =>
        SendToBridgeAsync(WebSocketMessageType.Binary, [(byte)deviceId.Length, .. Encoding.ASCII.GetBytes(deviceId), .. payload]);

    public Task SendRawToBridgeAsync(byte[] frame) => SendToBridgeAsync(WebSocketMessageType.Binary, frame);

    public async Task CloseBridgeAsync(int code, string reason)
    {
        WebSocket? socket;
        lock (_gate) socket = _bridge;
        if (socket is { State: WebSocketState.Open }) await socket.CloseOutputAsync((WebSocketCloseStatus)code, reason, CancellationToken.None);
    }

    private async Task SendToBridgeAsync(WebSocketMessageType type, byte[] data)
    {
        WebSocket? socket;
        lock (_gate) socket = _bridge;
        if (socket is not { State: WebSocketState.Open }) throw new InvalidOperationException("no bridge is connected");
        await socket.SendAsync(data, type, true, CancellationToken.None);
    }

    private async Task HandleAsync(HttpContext context)
    {
        var request = context.Request;
        var line = $"{request.Method} {request.Path}";
        Capture(Encoding.UTF8.GetBytes(line + "\n" + string.Join("\n", request.Headers.Select(h => h.Key + ": " + h.Value))));
        lock (_gate) Requests.Add(line);

        var segments = request.Path.Value!.Split('/', StringSplitOptions.RemoveEmptyEntries);
        // relay / v1 / pairs / {pairId} [/ bridge | / devices / {id}]
        if (segments is not ["relay", "v1", "pairs", var pairId, .. var rest] || pairId.Length < 22)
        {
            context.Response.StatusCode = 404;
            return;
        }
        switch (rest)
        {
            case [] when request.Method == "PUT":
                await ClaimAsync(context);
                break;
            case [] when request.Method == "DELETE":
                await AuthorizedAsync(context, () => { Devices.Clear(); return Task.FromResult(204); });
                break;
            case ["devices", var device] when request.Method == "PUT":
                await EnrollAsync(context, device);
                break;
            case ["devices", var device] when request.Method == "DELETE":
                await RevokeAsync(context, device);
                break;
            case ["bridge"] when request.Method == "GET":
                await ConnectBridgeAsync(context);
                break;
            default:
                context.Response.StatusCode = 405;
                break;
        }
    }

    private async Task ClaimAsync(HttpContext context)
    {
        var body = await ReadBodyAsync(context);
        ClaimCount++;
        if (_claimStatuses.TryDequeue(out var forced))
        {
            await ErrorAsync(context, forced);
            return;
        }
        if (!TryParse(body, out var doc) || doc.Count != 1 || doc["bridgeCredentialHash"]?.GetValue<string>() is not { Length: 64 } hash)
        {
            await ErrorAsync(context, 400);
            return;
        }
        if (_bridgeHash is null)
        {
            _bridgeHash = hash;
            context.Response.StatusCode = 201;
            await context.Response.WriteAsync("""{"created":true}""");
        }
        else if (_bridgeHash == hash)
        {
            context.Response.StatusCode = 200;
            await context.Response.WriteAsync("""{"created":false}""");
        }
        else
        {
            await ErrorAsync(context, 403);
        }
    }

    private async Task EnrollAsync(HttpContext context, string device)
    {
        await AuthorizedAsync(context, async () =>
        {
            var body = await ReadBodyAsync(context);
            if (!TryParse(body, out var doc) || doc["credentialHash"]?.GetValue<string>() is not { Length: 64 } hash
                || doc.Any(p => p.Key is not ("credentialHash" or "ttlSeconds")))
                return 400;
            Devices[device] = hash;
            var ttl = doc["ttlSeconds"]?.GetValue<int>() ?? 30 * 24 * 3600;
            context.Response.StatusCode = 201;
            await context.Response.WriteAsync(new JsonObject { ["expiresAt"] = DateTime.UtcNow.AddSeconds(ttl).ToString("O") }.ToJsonString());
            return 201;
        });
    }

    private async Task RevokeAsync(HttpContext context, string device)
    {
        await AuthorizedAsync(context, () =>
        {
            if (_revokeStatusByDevice.TryGetValue(device, out var perDevice)) return Task.FromResult(perDevice);
            if (_revokeStatuses.TryDequeue(out var forced)) return Task.FromResult(forced);
            Devices.TryRemove(device, out _);
            return Task.FromResult(204);
        });
    }

    private async Task AuthorizedAsync(HttpContext context, Func<Task<int>> action)
    {
        var auth = context.Request.Headers.Authorization.ToString();
        if (!BridgeAuthorized(auth))
        {
            await ErrorAsync(context, 401);
            return;
        }
        var status = await action();
        if (status >= 400) await ErrorAsync(context, status);
        else if (!context.Response.HasStarted) context.Response.StatusCode = status;
    }

    private bool BridgeAuthorized(string authorization) =>
        _bridgeHash is not null && authorization.StartsWith("Bearer ", StringComparison.Ordinal) && RelayIdentity.HashOf(authorization[7..]) == _bridgeHash;

    private static async Task ErrorAsync(HttpContext context, int status)
    {
        context.Response.StatusCode = status;
        if (status == 429) context.Response.Headers.RetryAfter = "1";
        var code = status switch { 401 or 403 => "permission_denied", 429 => "rate_limited", _ => "internal" };
        context.Response.ContentType = "application/json";
        await context.Response.WriteAsync($$"""{"schemaVersion":"1.0","code":"{{code}}","remedy":"none"}""");
    }

    private async Task ConnectBridgeAsync(HttpContext context)
    {
        ConnectAttempts++;
        LastConnectAt = DateTime.UtcNow;
        lock (_gate) ConnectTimes.Add(DateTime.UtcNow);
        if (_connectStatuses.TryDequeue(out var forced))
        {
            await ErrorAsync(context, forced);
            return;
        }
        var offered = context.WebSockets.WebSocketRequestedProtocols;
        if (!context.WebSockets.IsWebSocketRequest || !offered.Contains("simplate-relay.v1"))
        {
            await ErrorAsync(context, 400);
            return;
        }
        if (!BridgeAuthorized(context.Request.Headers.Authorization.ToString()))
        {
            await ErrorAsync(context, 401);
            return;
        }
        using var socket = await context.WebSockets.AcceptWebSocketAsync("simplate-relay.v1");
        lock (_gate) _bridge = socket;
        var buffer = new byte[70_000];
        var tokens = 100.0;
        var stamp = DateTime.UtcNow;
        try
        {
            while (true)
            {
                var length = 0;
                ValueWebSocketReceiveResult result;
                do
                {
                    result = await socket.ReceiveAsync(buffer.AsMemory(length), CancellationToken.None);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        ClosedWith = (int?)socket.CloseStatus;
                        return;
                    }
                    length += result.Count;
                }
                while (!result.EndOfMessage && length < 66_000);
                if (!result.EndOfMessage)
                {
                    await socket.CloseOutputAsync(WebSocketCloseStatus.MessageTooBig, "", CancellationToken.None);
                    return;
                }
                Capture(buffer[..length]);

                // Frame budget of the real relay for the bridge socket: 50 a second, burst 100.
                var now = DateTime.UtcNow;
                tokens = Math.Min(100, tokens + (now - stamp).TotalSeconds * (RelayFramesPerSecond?.Invoke() ?? 50));
                stamp = now;
                if (--tokens < 0)
                {
                    BudgetViolations++;
                    await socket.CloseOutputAsync((WebSocketCloseStatus)4003, "rate_limited", CancellationToken.None);
                    return;
                }

                if (result.MessageType == WebSocketMessageType.Text)
                {
                    var text = Encoding.UTF8.GetString(buffer, 0, length);
                    BridgeTexts.Enqueue(text);
                    if (text == "ping") await socket.SendAsync("pong"u8.ToArray(), WebSocketMessageType.Text, true, CancellationToken.None);
                    else
                    {
                        await socket.CloseOutputAsync(WebSocketCloseStatus.InvalidMessageType, "", CancellationToken.None);
                        return;
                    }
                    continue;
                }

                if (!TryDecodeFromBridge(buffer.AsSpan(0, length), out var target, out var payload))
                {
                    MalformedFrames++;
                    await socket.CloseOutputAsync(WebSocketCloseStatus.ProtocolError, "", CancellationToken.None);
                    return;
                }
                BridgeFrames.Enqueue((target, payload));
                Interlocked.Increment(ref _frames);
            }
        }
        catch (WebSocketException)
        {
            // The bridge went away.
        }
        finally
        {
            lock (_gate)
            {
                if (ReferenceEquals(_bridge, socket)) _bridge = null;
            }
        }
    }

    /// <summary>The relay's rule for a bridge frame: n in 0..64, then n ASCII id characters from the device id set, then at least one payload byte.</summary>
    private static bool TryDecodeFromBridge(ReadOnlySpan<byte> frame, out string? target, out byte[] payload)
    {
        target = null;
        payload = [];
        if (frame.Length < 2) return false;
        int n = frame[0];
        if (n > 64 || frame.Length < 1 + n + 1) return false;
        if (n > 0)
        {
            var id = Encoding.ASCII.GetString(frame.Slice(1, n));
            if (!RelayFrames.IsValidDeviceId(id)) return false;
            target = id;
        }
        payload = frame[(1 + n)..].ToArray();
        return true;
    }

    private void Capture(byte[] data)
    {
        lock (_gate) _captured.Add(data);
    }

    private async Task<string> ReadBodyAsync(HttpContext context)
    {
        using var reader = new StreamReader(context.Request.Body, Encoding.UTF8);
        var text = await reader.ReadToEndAsync();
        Capture(Encoding.UTF8.GetBytes(text));
        return text;
    }

    private static bool TryParse(string text, out JsonObject document)
    {
        document = null!;
        try
        {
            if (JsonNode.Parse(text) is not JsonObject o) return false;
            document = o;
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}
