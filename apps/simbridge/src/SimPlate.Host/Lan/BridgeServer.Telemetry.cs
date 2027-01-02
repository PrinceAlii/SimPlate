using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using SimPlate.Adapter.Protocol;
using SimPlate.Contracts;
using SimPlate.Core;
using SimPlate.Core.Telemetry;

namespace SimPlate.Host.Lan;

public sealed partial class BridgeServer
{
    /// <summary>Subprotocol the server selects. A browser sends its credential as a second subprotocol, <c>bearer.&lt;credential&gt;</c>.</summary>
    public const string TelemetrySubprotocol = "simplate-telemetry.v1";

    private const string BearerPrefix = "bearer.";
    private const int MaxControlMessageBytes = 256;

    /// <summary>Close codes. The reason is the error code from the errors contract, as on the relay.</summary>
    public const int CloseDeviceRevoked = 4001;

    public const int CloseRateLimited = 4003;

    private enum SocketEnd { ClientClosed, Revoked, Stalled, Failed, RateLimited, NotText, Unreadable, TooBig, Stopping }

    private readonly object _socketGate = new();
    private readonly Dictionary<string, int> _socketsPerDevice = new(StringComparer.Ordinal);
    private int _telemetryActive;
    private long _telemetryOpened;
    private long _telemetryStalled;
    private long _telemetryRevoked;
    private long _snapshotsReplaced;

    private async Task ServeTelemetryAsync(HttpContext context, RequestSource source)
    {
        if (!context.WebSockets.IsWebSocketRequest)
        {
            await HttpErrors.Write(context, StatusCodes.Status400BadRequest, HttpErrors.BadRequest);
            return;
        }
        if (!_socketConnect.TryAcquire(source.Group, out var wait))
        {
            Interlocked.Increment(ref _requestsRateLimited);
            await HttpErrors.Write(context, BridgeError.RateLimited, retryAfter: wait);
            return;
        }

        var offered = context.WebSockets.WebSocketRequestedProtocols;
        var speaksProtocol = offered.Contains(TelemetrySubprotocol);
        var fromProtocol = offered.FirstOrDefault(p => p.StartsWith(BearerPrefix, StringComparison.Ordinal));
        if (fromProtocol is not null && !speaksProtocol)
        {
            await HttpErrors.Write(context, StatusCodes.Status400BadRequest, HttpErrors.BadRequest);
            return;
        }
        var credential = fromProtocol is not null ? fromProtocol[BearerPrefix.Length..] : BearerCredential(context);

        var auth = _pairing.Authenticate(credential, source.Address);
        if (!auth.IsAuthorized)
        {
            await HttpErrors.Write(context, auth.Error!, bearerProtected: true);
            return;
        }
        MarkAuthenticated(context);
        var deviceId = auth.Device!.DeviceId;
        if (!TryReserveSocket(deviceId))
        {
            await HttpErrors.Write(context, BridgeError.RateLimited, retryAfter: TimeSpan.FromSeconds(5));
            return;
        }

        try
        {
            using var socket = await context.WebSockets.AcceptWebSocketAsync(new WebSocketAcceptContext
            {
                SubProtocol = speaksProtocol ? TelemetrySubprotocol : null,
                KeepAliveInterval = _options.TelemetryKeepAlive,
                KeepAliveTimeout = _options.TelemetryKeepAliveTimeout,
            });
            Interlocked.Increment(ref _telemetryOpened);
            await RunTelemetrySocketAsync(context, socket, deviceId);
        }
        finally
        {
            ReleaseSocket(deviceId);
        }
    }

    private bool TryReserveSocket(string deviceId)
    {
        lock (_socketGate)
        {
            _socketsPerDevice.TryGetValue(deviceId, out var mine);
            if (_telemetryActive >= _options.MaxTelemetryClients || mine >= _options.MaxTelemetryClientsPerDevice) return false;
            _socketsPerDevice[deviceId] = mine + 1;
            _telemetryActive++;
            return true;
        }
    }

    private void ReleaseSocket(string deviceId)
    {
        lock (_socketGate)
        {
            if (!_socketsPerDevice.TryGetValue(deviceId, out var mine)) return;
            if (mine <= 1) _socketsPerDevice.Remove(deviceId);
            else _socketsPerDevice[deviceId] = mine - 1;
            _telemetryActive--;
        }
    }

    private async Task RunTelemetrySocketAsync(HttpContext context, WebSocket socket, string deviceId)
    {
        using var feed = new TelemetryClientFeed(_hub, deviceId);
        var stopping = context.RequestServices.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping;
        using var hostCancelled = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, stopping);
        using var pumpCts = CancellationTokenSource.CreateLinkedTokenSource(hostCancelled.Token);
        using var receiveCts = CancellationTokenSource.CreateLinkedTokenSource(hostCancelled.Token);

        var pump = PumpAsync(socket, feed, pumpCts.Token);
        var receive = ReceiveAsync(socket, feed, receiveCts.Token);
        try
        {
            var first = await Task.WhenAny(pump, receive);
            var end = await first;

            // Stop the sender before anything else writes to the socket.
            await pumpCts.CancelAsync();
            // Aborting a stalled socket also ends the reader, which may finish first. The sender knows why it was aborted.
            if (await pump == SocketEnd.Stalled) end = SocketEnd.Stalled;
            Interlocked.Add(ref _snapshotsReplaced, feed.Mailbox.Replaced);

            switch (end)
            {
                case SocketEnd.Stalled:
                    Interlocked.Increment(ref _telemetryStalled);
                    socket.Abort();
                    break;
                case SocketEnd.Failed:
                    socket.Abort();
                    break;
                case SocketEnd.Revoked:
                    Interlocked.Increment(ref _telemetryRevoked);
                    await CloseAsync(socket, (WebSocketCloseStatus)CloseDeviceRevoked, BridgeError.DeviceRevoked.Code);
                    break;
                case SocketEnd.RateLimited:
                    await CloseAsync(socket, (WebSocketCloseStatus)CloseRateLimited, BridgeError.RateLimited.Code);
                    break;
                case SocketEnd.NotText:
                    await CloseAsync(socket, WebSocketCloseStatus.InvalidMessageType, "");
                    break;
                case SocketEnd.Unreadable:
                    await CloseAsync(socket, WebSocketCloseStatus.InvalidPayloadData, "");
                    break;
                case SocketEnd.TooBig:
                    await CloseAsync(socket, WebSocketCloseStatus.MessageTooBig, "");
                    break;
                case SocketEnd.Stopping:
                    await CloseAsync(socket, WebSocketCloseStatus.EndpointUnavailable, "");
                    break;
                default:
                    await CloseAsync(socket, WebSocketCloseStatus.NormalClosure, "");
                    break;
            }
        }
        finally
        {
            // Give the peer a moment to answer the close, then end the reader. Nothing waits on a peer for longer.
            if (receive.IsCompleted) await DrainUntilClosedAsync(socket);
            else await Task.WhenAny(receive, Task.Delay(TimeSpan.FromSeconds(1), CancellationToken.None));
            await receiveCts.CancelAsync();
            try
            {
                await receive;
            }
            catch (Exception e) when (e is OperationCanceledException or WebSocketException or IOException or ObjectDisposedException)
            {
                // The socket is already gone.
            }
            socket.Abort();
        }
    }

    /// <summary>Sends each snapshot the mailbox yields. It never sends for longer than the send timeout: a client that does not read is cut off.</summary>
    private async Task<SocketEnd> PumpAsync(WebSocket socket, TelemetryClientFeed feed, CancellationToken cancellationToken)
    {
        while (true)
        {
            MailboxRead read;
            try
            {
                read = await feed.Mailbox.ReadAsync(cancellationToken);
            }
            catch (OperationCanceledException)
            {
                return SocketEnd.Stopping;
            }
            if (read.Closed is { } closed) return closed == MailboxClosure.DeviceRevoked ? SocketEnd.Revoked : SocketEnd.Stopping;

            byte[] bytes;
            try
            {
                bytes = Encoding.UTF8.GetBytes(TelemetryCodec.Serialize(read.Snapshot!));
            }
            catch (ArgumentException)
            {
                // A snapshot that would not satisfy the contract is never sent. The adapter protocol validates first, so this is a guard.
                continue;
            }

            var outcome = await DeadlineSend.RunAsync(
                token => socket.SendAsync(bytes, WebSocketMessageType.Text, endOfMessage: true, token),
                _options.TelemetrySendTimeout,
                socket.Abort,
                cancellationToken);
            if (outcome != SendOutcome.Sent) return outcome switch
            {
                SendOutcome.Stalled => SocketEnd.Stalled,
                SendOutcome.Cancelled => SocketEnd.Stopping,
                _ => SocketEnd.Failed,
            };
        }
    }

    /// <summary>Reads the client's control messages. The only one is <c>{"type":"requestFull"}</c>. Unknown types are ignored so the protocol can grow.</summary>
    private async Task<SocketEnd> ReceiveAsync(WebSocket socket, TelemetryClientFeed feed, CancellationToken cancellationToken)
    {
        var buffer = new byte[MaxControlMessageBytes];
        var controls = new SourceRateLimiter(_options.TelemetryControlMessages, 1, _clock);
        try
        {
            while (true)
            {
                var length = 0;
                ValueWebSocketReceiveResult result;
                do
                {
                    result = await socket.ReceiveAsync(buffer.AsMemory(length), cancellationToken);
                    if (result.MessageType == WebSocketMessageType.Close) return SocketEnd.ClientClosed;
                    if (result.MessageType != WebSocketMessageType.Text) return SocketEnd.NotText;
                    length += result.Count;
                    if (!result.EndOfMessage && length == buffer.Length) return SocketEnd.TooBig;
                }
                while (!result.EndOfMessage);

                // Every message costs a parse and a schema check, so every message counts against the limit, not only the ones that do something.
                if (!controls.TryAcquire("control", out _)) return SocketEnd.RateLimited;
                if (!HttpErrors.TryParseObject(buffer.AsSpan(0, length), 4, out var document)) return SocketEnd.Unreadable;
                if (IsRequestFull(document)) feed.RequestFull();
            }
        }
        catch (OperationCanceledException)
        {
            return SocketEnd.Stopping;
        }
        catch (Exception e) when (e is WebSocketException or IOException or ObjectDisposedException or InvalidOperationException)
        {
            return SocketEnd.Failed;
        }
    }

    /// <summary>
    /// True when the message is a <c>requestFull</c> control message as <c>telemetry-control.schema.json</c> describes it. Anything else is ignored.
    /// The version of this protocol is in the subprotocol, so a <c>schemaVersion</c> member is not read: the contract validator would refuse a message
    /// that this server has always honored.
    /// </summary>
    private static bool IsRequestFull(JsonObject message)
    {
        message.Remove("schemaVersion");
        return ContractSchemas.Validator.Validate("telemetry-control", message).IsValid;
    }

    /// <summary>After this side sent a close frame, reads and discards until the peer's close arrives, for at most a second, so the frame is not lost to an abort.</summary>
    private static async Task DrainUntilClosedAsync(WebSocket socket)
    {
        if (socket.State != WebSocketState.CloseSent) return;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
        var buffer = new byte[256];
        try
        {
            while (socket.State == WebSocketState.CloseSent) await socket.ReceiveAsync(buffer, timeout.Token);
        }
        catch (Exception e) when (e is WebSocketException or IOException or ObjectDisposedException or OperationCanceledException or InvalidOperationException)
        {
            // The peer is gone or did not answer. The socket is aborted next.
        }
    }

    private static async Task CloseAsync(WebSocket socket, WebSocketCloseStatus status, string reason)
    {
        if (socket.State is not (WebSocketState.Open or WebSocketState.CloseReceived)) return;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        try
        {
            await socket.CloseOutputAsync(status, reason, timeout.Token);
        }
        catch (Exception e) when (e is WebSocketException or IOException or ObjectDisposedException or OperationCanceledException or InvalidOperationException)
        {
            socket.Abort();
        }
    }
}
