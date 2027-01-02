using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using SimPlate.Core;
using SimPlate.Core.Pairing;
using SimPlate.Core.Telemetry;
using SimPlate.Host.Lan;

namespace SimPlate.Host.Relay;

public enum RelayState
{
    /// <summary>The uplink is disabled. It made no network call.</summary>
    Off,
    Starting,
    Connecting,
    Online,

    /// <summary>Not connected. Waiting to try again.</summary>
    Waiting,

    /// <summary>Stopped for a reason a retry will not fix. <see cref="RelayStatus.LastError"/> says which.</summary>
    Failed,
    Stopped,
}

/// <summary>The uplink's state and the last failure as an errors-contract code and remedy. It carries no text and no payload.</summary>
public sealed record RelayStatus(RelayState State, BridgeError? LastError);

/// <summary>Counters for diagnostics. They hold no payload, address or credential.</summary>
public sealed record RelayStats(long FramesSent, long BytesSent, long SnapshotsReplaced, long ProtectFailures, long FramesDropped, long Reconnects, int DevicesPresent);

/// <summary>
/// The bridge side of the relay (task 6.2): claims the pair, holds an outbound WebSocket to the relay, and moves opaque frames. It is off
/// unless <see cref="RelayOptions.Enabled"/> is set, and it cannot be built without an <see cref="IRelayPayloadProtector"/>, so aircraft
/// state leaves only as bytes that protector returned. It never reads a payload. It does not decide who may have remote access: the caller
/// passes <c>isRemoteAuthorized</c>, and a device that is not authorized gets nothing and is not listened to.
/// </summary>
/// <remarks>
/// Telemetry reaches the uplink through a <see cref="SnapshotMailbox"/>, so a relay that is slow or unreachable never delays the hub, and
/// the uplink sends at most <see cref="RelayOptions.MaxFramesPerSecond"/> frames a second, so it does not earn a 4003 close. Reconnects back off
/// with jitter and honor <c>Retry-After</c>. The bridge credential is sent in <c>Authorization</c>, never in a URL. Revocations of paired
/// devices are forwarded to the relay with retries. Each is written to the <see cref="IPendingRevocationStore"/> before the relay is asked and
/// removed when the relay confirms or refuses the bridge for good, and a run starts by sending what an earlier run left, so a restart or an
/// unreachable relay does not leave a revoked device's relay credential valid until it expires (30 days by default). A revocation the relay
/// keeps refusing for another reason is retried a few times, then set aside and tried again later, so it does not hold up the ones behind it.
/// </remarks>
public sealed class RelayUplink : IDisposable
{
    public const string Subprotocol = "simplate-relay.v1";

    /// <summary>
    /// Most devices the uplink tracks as present. The relay enrolls at most 16, so this leaves room. It bounds what a relay that sends
    /// presence notices for invented ids can make the bridge hold and scan.
    /// </summary>
    public const int MaxPresentDevices = 64;

    /// <summary>Tries for one revocation that the relay refuses with a status a retry is unlikely to change, before it is set aside.</summary>
    private const int RefusedAttempts = 3;

    private readonly RelayOptions _options;
    private readonly IRelayIdentityStore _store;
    private readonly IRelayPayloadProtector _protector;
    private readonly TelemetryHub _hub;
    private readonly Func<string, bool> _isRemoteAuthorized;
    private readonly TimeProvider _clock;
    private readonly HttpClient? _http;
    private readonly RelayRateGate _rate;
    private readonly SemaphoreSlim _claimGate = new(1, 1);
    private readonly SemaphoreSlim _sendGate = new(1, 1);
    private readonly object _gate = new();
    private readonly HashSet<string> _present = new(StringComparer.Ordinal);
    private readonly Channel<string> _revocations = Channel.CreateUnbounded<string>();
    private readonly IPendingRevocationStore _pending;
    private readonly List<string> _pendingIds = [];
    private readonly Func<string, bool> _isKnownDevice;
    private RelayIdentity? _identity;
    private RelayControlClient? _control;
    private volatile bool _claimed;
    private RelayStatus _status = new(RelayState.Off, null);
    private long _framesSent;
    private long _bytesSent;
    private long _replaced;
    private long _protectFailures;
    private long _framesDropped;
    private long _reconnects;

    /// <param name="pendingRevocations">Where revocations wait until the relay confirms them. It must outlive the process.</param>
    /// <param name="isRemoteAuthorized">True when the paired device with this id is not revoked and has remote access on.</param>
    /// <param name="isKnownDevice">
    /// True for a device this bridge paired and has not revoked, whether or not remote access is on. A presence notice from the relay for any
    /// other id is ignored, because the relay is not trusted. A device whose remote access is off must still count, so that it is found at once
    /// when remote access is turned on.
    /// </param>
    /// <param name="revocations">When given, a revoked device is removed at the relay too.</param>
    /// <param name="handler">Test seam for the HTTP calls. The WebSocket uses its own connection.</param>

    public RelayUplink(
        RelayOptions options,
        IRelayIdentityStore store,
        IPendingRevocationStore pendingRevocations,
        IRelayPayloadProtector protector,
        TelemetryHub hub,
        Func<string, bool> isRemoteAuthorized,
        Func<string, bool> isKnownDevice,
        TimeProvider clock,
        IRevocationSource? revocations = null,
        HttpMessageHandler? handler = null)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.Validate();
        _options = options;
        _store = store ?? throw new ArgumentNullException(nameof(store));
        _pending = pendingRevocations ?? throw new ArgumentNullException(nameof(pendingRevocations));
        _protector = protector ?? throw new ArgumentNullException(nameof(protector));
        _hub = hub ?? throw new ArgumentNullException(nameof(hub));
        _isRemoteAuthorized = isRemoteAuthorized ?? throw new ArgumentNullException(nameof(isRemoteAuthorized));
        _isKnownDevice = isKnownDevice ?? throw new ArgumentNullException(nameof(isKnownDevice));
        _clock = clock;
        _rate = new RelayRateGate(options.MaxFramesPerSecond, options.MaxBytesPerSecond, clock);
        if (!options.Enabled) return;
        _http = new HttpClient(handler ?? new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = options.RequestTimeout };
        if (revocations is not null)
        {
            revocations.DeviceRevoked += id =>
            {
                lock (_gate) _present.Remove(id);
                if (!RelayFrames.IsValidDeviceId(id)) return;
                // Recorded first, so the revocation survives a restart even if the relay is never reached.
                AddPending(id);
                _revocations.Writer.TryWrite(id);
            };
        }
    }

    public RelayStatus Status
    {
        get
        {
            lock (_gate) return _status;
        }
    }

    /// <summary>Raised when <see cref="Status"/> changes, on the thread that changed it.</summary>
    public event Action<RelayStatus>? StatusChanged;

    public RelayStats Stats
    {
        get
        {
            int present;
            lock (_gate) present = _present.Count;
            return new RelayStats(
                Interlocked.Read(ref _framesSent), Interlocked.Read(ref _bytesSent), Interlocked.Read(ref _replaced),
                Interlocked.Read(ref _protectFailures), Interlocked.Read(ref _framesDropped), Interlocked.Read(ref _reconnects), present);
        }
    }

    /// <summary>
    /// Enrolls a device at the relay with a credential made here, and returns the credential for the caller to give to that device. The relay
    /// keeps only its hash. Claims the pair first if that has not happened. Fails without a network call when the uplink is disabled.
    /// </summary>
    public async Task<BridgeResult<RelayDeviceCredential>> EnrollDeviceAsync(string deviceId, TimeSpan? ttl, CancellationToken cancellationToken)
    {
        if (!_options.Enabled) return BridgeResult<RelayDeviceCredential>.Fail(BridgeError.PermissionDenied);
        if (!RelayFrames.IsValidDeviceId(deviceId)) return BridgeResult<RelayDeviceCredential>.Fail(HttpBad);
        var claim = await EnsureClaimedAsync(cancellationToken).ConfigureAwait(false);
        if (!claim.IsSuccess) return BridgeResult<RelayDeviceCredential>.Fail(claim.Error ?? BridgeError.Internal);
        var credential = RelayDeviceCredential.NewCredential();
        var call = await _control!.EnrollDeviceAsync(deviceId, RelayIdentity.HashOf(credential), ttl, cancellationToken).ConfigureAwait(false);
        return call.IsSuccess
            ? BridgeResult<RelayDeviceCredential>.Ok(new RelayDeviceCredential(deviceId, credential, call.ExpiresAt))
            : BridgeResult<RelayDeviceCredential>.Fail(call.Error ?? BridgeError.Internal);
    }

    /// <summary>Revokes a device at the relay once, without retries. Revocations of paired devices are also forwarded automatically when the uplink was given the revocation source.</summary>
    public async Task<BridgeError?> RevokeDeviceAsync(string deviceId, CancellationToken cancellationToken)
    {
        if (!_options.Enabled) return BridgeError.PermissionDenied;
        if (!RelayFrames.IsValidDeviceId(deviceId)) return HttpBad;
        lock (_gate) _present.Remove(deviceId);
        var claim = await EnsureClaimedAsync(cancellationToken).ConfigureAwait(false);
        if (!claim.IsSuccess) return claim.Error ?? BridgeError.Internal;
        var call = await _control!.RevokeDeviceAsync(deviceId, cancellationToken).ConfigureAwait(false);
        return call.IsSuccess ? null : call.Error ?? BridgeError.Internal;
    }

    /// <summary>
    /// Runs until cancelled or until the relay refuses the bridge for good. Returns at once, with state <see cref="RelayState.Off"/> and no
    /// network call, when the options leave it disabled.
    /// </summary>
    public async Task RunAsync(CancellationToken cancellationToken)
    {
        if (!_options.Enabled)
        {
            SetStatus(RelayState.Off, null);
            return;
        }
        SetStatus(RelayState.Starting, null);
        try
        {
            EnsureIdentity();
        }
        catch (RelayIdentityException)
        {
            SetStatus(RelayState.Failed, BridgeError.Internal);
            return;
        }

        try
        {
            // Whatever an earlier run left is sent first, before the uplink connects.
            foreach (var id in LoadPending())
                _revocations.Writer.TryWrite(id);
        }
        catch (PendingRevocationException)
        {
            SetStatus(RelayState.Failed, BridgeError.Internal);
            return;
        }

        var revoker = RevokeForwardedAsync(cancellationToken);
        var delay = _options.ReconnectMin;
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                var started = _clock.GetTimestamp();
                var end = await RunSessionAsync(cancellationToken).ConfigureAwait(false);
                if (end.Fatal)
                {
                    SetStatus(RelayState.Failed, end.Error);
                    return;
                }
                if (end.WasOnline && _clock.GetElapsedTime(started) >= _options.HealthySession) delay = _options.ReconnectMin;
                var wait = end.RetryAfter is { } asked ? Max(asked, delay) : Jitter(delay);
                delay = Min(delay * 2, _options.ReconnectMax);
                Interlocked.Increment(ref _reconnects);
                SetStatus(RelayState.Waiting, end.Error);
                await Task.Delay(wait, _clock, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // Stopping.
        }
        finally
        {
            try
            {
                await revoker.ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                // Stopping.
            }
            SetStatus(RelayState.Stopped, null);
        }
    }

    public void Dispose() => _http?.Dispose();

    private static readonly BridgeError HttpBad = new("internal", "none");

    private readonly record struct SessionEnd(bool WasOnline, bool Fatal, BridgeError? Error, TimeSpan? RetryAfter);

    private async Task<SessionEnd> RunSessionAsync(CancellationToken cancellationToken)
    {
        SetStatus(RelayState.Connecting, null);
        var claim = await EnsureClaimedAsync(cancellationToken).ConfigureAwait(false);
        if (!claim.IsSuccess)
        {
            // 403: the pair exists with another credential, which a retry cannot fix. The identity file and the relay disagree.
            var fatal = claim.Status is 400 or 403;
            return new SessionEnd(false, fatal, claim.Error, claim.RetryAfter);
        }

        using var socket = new ClientWebSocket();
        socket.Options.CollectHttpResponseDetails = true;
        socket.Options.AddSubProtocol(Subprotocol);
        socket.Options.SetRequestHeader("Authorization", "Bearer " + _identity!.BridgeCredential);
        socket.Options.KeepAliveInterval = _options.KeepAlive;
        socket.Options.KeepAliveTimeout = _options.KeepAliveTimeout;
        try
        {
            using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            connectTimeout.CancelAfter(_options.RequestTimeout);
            await socket.ConnectAsync(SocketUri(), connectTimeout.Token).ConfigureAwait(false);
        }
        catch (Exception e) when (e is WebSocketException or HttpRequestException or OperationCanceledException && !cancellationToken.IsCancellationRequested)
        {
            return ConnectFailure(socket);
        }

        lock (_gate) _present.Clear();
        SetStatus(RelayState.Online, null);
        return await ServeAsync(socket, cancellationToken).ConfigureAwait(false);
    }

    private SessionEnd ConnectFailure(ClientWebSocket socket)
    {
        TimeSpan? retryAfter = null;
        var header = socket.HttpResponseHeaders?.FirstOrDefault(h => h.Key.Equals("Retry-After", StringComparison.OrdinalIgnoreCase));
        if (header is { Value: { } values } && int.TryParse(values.FirstOrDefault(), out var seconds) && seconds > 0)
            retryAfter = TimeSpan.FromSeconds(Math.Min(seconds, 3600));
        switch (socket.HttpStatusCode)
        {
            case HttpStatusCode.TooManyRequests:
                return new SessionEnd(false, false, BridgeError.RateLimited, retryAfter ?? _options.RateLimitedDelay);
            case HttpStatusCode.Unauthorized:
                // The relay does not know this pair or credential. Claim again before the next attempt.
                _claimed = false;
                return new SessionEnd(false, false, BridgeError.PermissionDenied, null);
            default:
                return new SessionEnd(false, false, BridgeError.Internal, retryAfter);
        }
    }

    private Uri SocketUri()
    {
        var builder = new UriBuilder(new Uri(_options.BaseUri!, $"relay/v1/pairs/{_identity!.PairId}/bridge"))
        {
            Scheme = _options.BaseUri!.Scheme == "https" ? "wss" : "ws",
        };
        return builder.Uri;
    }

    private async Task<SessionEnd> ServeAsync(ClientWebSocket socket, CancellationToken cancellationToken)
    {
        using var feed = new TelemetryClientFeed(_hub, null);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var pump = PumpAsync(socket, feed, linked.Token);
        var receive = ReceiveAsync(socket, feed, linked.Token);
        var first = await Task.WhenAny(pump, receive).ConfigureAwait(false);
        var end = await first.ConfigureAwait(false);
        await linked.CancelAsync().ConfigureAwait(false);
        await Task.WhenAll(Quietly(pump), Quietly(receive)).ConfigureAwait(false);
        Interlocked.Add(ref _replaced, feed.Mailbox.Replaced);

        if (cancellationToken.IsCancellationRequested && socket.State == WebSocketState.Open)
        {
            using var closing = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            try
            {
                await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", closing.Token).ConfigureAwait(false);
            }
            catch (Exception e) when (e is WebSocketException or OperationCanceledException or ObjectDisposedException)
            {
                // Closing is a courtesy.
            }
        }
        socket.Abort();
        return end;
    }

    private static async Task Quietly(Task<SessionEnd> task)
    {
        try
        {
            await task.ConfigureAwait(false);
        }
        catch (Exception e) when (e is OperationCanceledException or WebSocketException or ObjectDisposedException or InvalidOperationException)
        {
            // The other task already decided how the session ended.
        }
    }

    private async Task<SessionEnd> PumpAsync(ClientWebSocket socket, TelemetryClientFeed feed, CancellationToken cancellationToken)
    {
        try
        {
            while (true)
            {
                var read = await feed.Mailbox.ReadAsync(cancellationToken).ConfigureAwait(false);
                if (read.Snapshot is not { } snapshot) return new SessionEnd(true, false, null, null);

                var recipients = AuthorizedPresent();
                if (recipients.Count == 0) continue;
                IReadOnlyList<RelayOutbound> outbound;
                try
                {
                    outbound = await _protector.ProtectAsync(snapshot, recipients, cancellationToken).ConfigureAwait(false);
                }
                catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
                {
                    // Fail closed: this snapshot is not sent in any form.
                    Interlocked.Increment(ref _protectFailures);
                    continue;
                }
                foreach (var item in outbound)
                {
                    if (item.DeviceId is not null && !recipients.Contains(item.DeviceId))
                    {
                        Interlocked.Increment(ref _framesDropped);
                        continue;
                    }
                    await SendAsync(socket, item, cancellationToken).ConfigureAwait(false);
                }
            }
        }
        catch (OperationCanceledException)
        {
            return new SessionEnd(true, false, null, null);
        }
        catch (TimeoutException)
        {
            return new SessionEnd(true, false, BridgeError.Internal, null);
        }
        catch (Exception e) when (e is WebSocketException or ObjectDisposedException or InvalidOperationException or IOException)
        {
            return new SessionEnd(true, false, BridgeError.Internal, null);
        }
    }

    private async Task<SessionEnd> ReceiveAsync(ClientWebSocket socket, TelemetryClientFeed feed, CancellationToken cancellationToken)
    {
        var buffer = new byte[RelayFrames.MaxFrameBytes + 1];
        try
        {
            while (true)
            {
                var length = 0;
                ValueWebSocketReceiveResult result;
                do
                {
                    result = await socket.ReceiveAsync(buffer.AsMemory(length), cancellationToken).ConfigureAwait(false);
                    if (result.MessageType == WebSocketMessageType.Close) return Closed(socket);
                    length += result.Count;
                    if (!result.EndOfMessage && length == buffer.Length) return new SessionEnd(true, false, BridgeError.Internal, null);
                }
                while (!result.EndOfMessage);

                if (result.MessageType == WebSocketMessageType.Text)
                {
                    HandleNotice(buffer.AsSpan(0, length), feed);
                    continue;
                }
                if (!RelayFrames.TryDecode(buffer.AsSpan(0, length), out var deviceId, out var payload))
                {
                    Interlocked.Increment(ref _framesDropped);
                    continue;
                }
                if (!_isRemoteAuthorized(deviceId))
                {
                    Interlocked.Increment(ref _framesDropped);
                    continue;
                }
                RelayInboundResult inbound;
                try
                {
                    inbound = await _protector.ReceiveAsync(deviceId, payload, cancellationToken).ConfigureAwait(false);
                }
                catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
                {
                    Interlocked.Increment(ref _protectFailures);
                    continue;
                }
                foreach (var reply in inbound.Replies)
                {
                    if (reply.DeviceId is null || !_isRemoteAuthorized(reply.DeviceId))
                    {
                        Interlocked.Increment(ref _framesDropped);
                        continue;
                    }
                    await SendAsync(socket, reply, cancellationToken).ConfigureAwait(false);
                }
                if (inbound.RequestFullSnapshot) feed.RequestFull();
            }
        }
        catch (OperationCanceledException)
        {
            return new SessionEnd(true, false, null, null);
        }
        catch (TimeoutException)
        {
            return new SessionEnd(true, false, BridgeError.Internal, null);
        }
        catch (Exception e) when (e is WebSocketException or ObjectDisposedException or InvalidOperationException or IOException)
        {
            return new SessionEnd(true, false, BridgeError.Internal, null);
        }
    }

    private SessionEnd Closed(ClientWebSocket socket)
    {
        switch ((int?)socket.CloseStatus)
        {
            case 4003:
                return new SessionEnd(true, false, BridgeError.RateLimited, _options.RateLimitedDelay);
            case 4002:
                // The relay no longer accepts this bridge credential. Claim again, which is refused if the pair holds another hash.
                _claimed = false;
                return new SessionEnd(true, false, BridgeError.PermissionDenied, null);
            case 1002 or 1003 or 1009:
                return new SessionEnd(true, false, BridgeError.Internal, null);
            default:
                return new SessionEnd(true, false, null, null);
        }
    }

    /// <summary>Presence notices are JSON text from the relay: <c>{"type":"device","deviceId":"...","online":true}</c>. Anything else is ignored.</summary>
    private void HandleNotice(ReadOnlySpan<byte> text, TelemetryClientFeed feed)
    {
        if (text.Length > 1024 || text.SequenceEqual("pong"u8)) return;
        try
        {
            if (JsonNode.Parse(text, null, new JsonDocumentOptions { MaxDepth = 4 }) is not JsonObject notice
                || notice["type"]?.GetValue<string>() != "device"
                || notice["deviceId"]?.GetValue<string>() is not { } deviceId
                || !RelayFrames.IsValidDeviceId(deviceId)
                || notice["online"]?.GetValue<bool>() is not { } online)
                return;
            if (!online)
            {
                lock (_gate) _present.Remove(deviceId);
                return;
            }
            // The relay is not trusted: a notice for an id this bridge never paired is ignored, and the set has a cap.
            if (!_isKnownDevice(deviceId)) return;
            bool added;
            lock (_gate) added = _present.Count < MaxPresentDevices && _present.Add(deviceId);
            // A device that just came online has no state yet. The next snapshot goes out to it now, not at the next change.
            if (added) feed.RequestFull();
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or FormatException)
        {
            // Not a notice.
        }
    }

    private List<string> AuthorizedPresent()
    {
        string[] present;
        lock (_gate) present = [.. _present];
        return [.. present.Where(_isRemoteAuthorized)];
    }

    private async Task SendAsync(ClientWebSocket socket, RelayOutbound item, CancellationToken cancellationToken)
    {
        byte[] frame;
        try
        {
            frame = RelayFrames.Encode(item.DeviceId, item.Payload.Span);
        }
        catch (ArgumentException)
        {
            Interlocked.Increment(ref _framesDropped);
            return;
        }
        await _rate.WaitAsync(frame.Length, cancellationToken).ConfigureAwait(false);
        await _sendGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var outcome = await DeadlineSend.RunAsync(
                token => socket.SendAsync(frame, WebSocketMessageType.Binary, endOfMessage: true, token),
                _options.SendTimeout,
                socket.Abort,
                cancellationToken).ConfigureAwait(false);
            switch (outcome)
            {
                case SendOutcome.Cancelled:
                    cancellationToken.ThrowIfCancellationRequested();
                    throw new IOException("the relay socket was cancelled");
                case SendOutcome.Stalled:
                    throw new TimeoutException("the relay did not accept a frame in time");
                case SendOutcome.Failed:
                    throw new IOException("the relay socket failed");
            }
        }
        finally
        {
            _sendGate.Release();
        }
        Interlocked.Increment(ref _framesSent);
        Interlocked.Add(ref _bytesSent, frame.Length);
    }

    // Claim and identity

    private void EnsureIdentity()
    {
        if (_identity is not null) return;
        lock (_gate)
        {
            if (_identity is not null) return;
            var identity = _store.LoadOrCreate();
            _control = new RelayControlClient(_http!, _options.BaseUri!, identity);
            _identity = identity;
        }
    }

    private async Task<RelayCall> EnsureClaimedAsync(CancellationToken cancellationToken)
    {
        try
        {
            EnsureIdentity();
        }
        catch (RelayIdentityException)
        {
            return new RelayCall(0, BridgeError.Internal, null);
        }
        if (_claimed) return new RelayCall(200, null, null);
        await _claimGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_claimed) return new RelayCall(200, null, null);
            var call = await _control!.ClaimPairAsync(cancellationToken).ConfigureAwait(false);
            if (call.IsSuccess) _claimed = true;
            return call;
        }
        finally
        {
            _claimGate.Release();
        }
    }

    /// <summary>
    /// Removes revoked devices at the relay. A transient failure (no answer, 5xx, 429) is retried with a growing delay. A 401 means the
    /// relay may not know the pair, so the bridge claims it again and retries. The relay refusing the bridge (400, 403) ends the attempt.
    /// Any other answer is retried a few times and then the device is set aside for a later try, so it does not block the ones behind it.
    /// </summary>
    private async Task RevokeForwardedAsync(CancellationToken cancellationToken)
    {
        try
        {
            await foreach (var deviceId in _revocations.Reader.ReadAllAsync(cancellationToken).ConfigureAwait(false))
            {
                var delay = _options.ReconnectMin;
                var refused = 0;
                while (true)
                {
                    var claim = await EnsureClaimedAsync(cancellationToken).ConfigureAwait(false);
                    var call = claim.IsSuccess ? await _control!.RevokeDeviceAsync(deviceId, cancellationToken).ConfigureAwait(false) : claim;
                    if (call.IsSuccess || call.Status is 400 or 403)
                    {
                        RemovePending(deviceId);
                        break;
                    }
                    if (call.Status == 401 && claim.IsSuccess) _claimed = false;
                    if (!call.IsTransient && ++refused >= RefusedAttempts)
                    {
                        SetAside(deviceId, cancellationToken);
                        break;
                    }
                    await Task.Delay(call.RetryAfter ?? Jitter(delay), _clock, cancellationToken).ConfigureAwait(false);
                    delay = Min(delay * 2, _options.ReconnectMax);
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // Stopping. What the relay has not confirmed stays in the pending store for the next run.
        }
    }

    /// <summary>Queues the device again after a pause, without holding up the devices queued behind it.</summary>
    private void SetAside(string deviceId, CancellationToken cancellationToken)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(_options.ReconnectMax * 2, _clock, cancellationToken).ConfigureAwait(false);
                _revocations.Writer.TryWrite(deviceId);
            }
            catch (OperationCanceledException)
            {
                // Stopping. The device is still in the pending store.
            }
        }, CancellationToken.None);
    }

    // Pending revocations

    private IReadOnlyList<string> LoadPending()
    {
        var loaded = _pending.Load();
        lock (_gate)
        {
            foreach (var id in loaded)
                if (RelayFrames.IsValidDeviceId(id) && !_pendingIds.Contains(id)) _pendingIds.Add(id);
            return [.. _pendingIds];
        }
    }

    private void AddPending(string deviceId)
    {
        lock (_gate)
        {
            if (!_pendingIds.Contains(deviceId)) _pendingIds.Add(deviceId);
            SavePendingLocked();
        }
    }

    private void RemovePending(string deviceId)
    {
        lock (_gate)
        {
            if (_pendingIds.Remove(deviceId)) SavePendingLocked();
        }
    }

    /// <summary>Writes the list. A write that fails leaves it in memory, and the next change writes it again. Caller holds the lock.</summary>
    private void SavePendingLocked()
    {
        try
        {
            _pending.Save([.. _pendingIds]);
        }
        catch (PendingRevocationException)
        {
            // The revocation is still forwarded from memory while this run lasts.
        }
    }

    private void SetStatus(RelayState state, BridgeError? error)
    {
        var next = new RelayStatus(state, error);
        lock (_gate)
        {
            if (_status == next) return;
            _status = next;
        }
        StatusChanged?.Invoke(next);
    }

    private static TimeSpan Jitter(TimeSpan delay) => delay * (0.8 + Random.Shared.NextDouble() * 0.4);

    private static TimeSpan Min(TimeSpan a, TimeSpan b) => a < b ? a : b;

    private static TimeSpan Max(TimeSpan a, TimeSpan b) => a > b ? a : b;
}
