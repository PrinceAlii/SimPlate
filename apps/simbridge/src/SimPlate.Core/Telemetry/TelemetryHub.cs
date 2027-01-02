using SimPlate.Adapter.Protocol;
using SimPlate.Core.Pairing;

namespace SimPlate.Core.Telemetry;

public sealed record TelemetryHubOptions
{
    /// <summary>Simulator named in a disconnected snapshot when no adapter has reported one yet.</summary>
    public Simulator DefaultSimulator { get; init; } = Simulator.Msfs2024;
}

/// <summary>
/// Bridge side fan-out of telemetry. It keeps the latest snapshot for clients that join or ask for a full
/// snapshot, drops documents whose sequence does not increase, and publishes <c>disconnected</c> when the
/// adapter is down, so a missing adapter never looks like a quiet simulator (design section 3).
/// </summary>
/// <remarks>
/// A subscription made for a device id is closed when the revocation source given to the constructor reports that device revoked,
/// so a revoked device gets no further snapshot even if its socket is still open. A subscription for a device that
/// was already revoked is closed as it is made.
/// </remarks>
public sealed class TelemetryHub
{
    private sealed class Subscriber(string? deviceId, Action<TelemetrySnapshot> onSnapshot, Action? onClosed)
    {
        public string? DeviceId { get; } = deviceId;

        public Action<TelemetrySnapshot> OnSnapshot { get; } = onSnapshot;

        public Action? OnClosed { get; } = onClosed;
    }

    private readonly TimeProvider _clock;
    private readonly TelemetryHubOptions _options;
    private readonly object _gate = new();
    private readonly List<Subscriber> _subscribers = [];
    private readonly HashSet<string> _revoked = new(StringComparer.Ordinal);
    private TelemetrySnapshot? _latest;
    private long _dropped;

    /// <param name="clock">Time source for the disconnected snapshot.</param>
    /// <param name="options">Hub options.</param>
    /// <param name="revocations">Closes a device's subscriptions when the device is revoked. Pass the pairing service.</param>
    public TelemetryHub(TimeProvider clock, TelemetryHubOptions? options = null, IRevocationSource? revocations = null)
    {
        _clock = clock;
        _options = options ?? new TelemetryHubOptions();
        if (revocations is not null) revocations.DeviceRevoked += id => CloseDevice(id);
    }

    public TelemetrySnapshot? Latest
    {
        get
        {
            lock (_gate) return _latest;
        }
    }

    /// <summary>Documents dropped because the sequence did not increase within a session.</summary>
    public long Dropped => Interlocked.Read(ref _dropped);

    /// <summary>
    /// Registers a bridge-internal subscriber that belongs to no device, such as diagnostics. It is called outside the hub's
    /// lock, in publish order per caller. An exception it throws is contained: the other subscribers still get the snapshot,
    /// and the publisher never sees it. A client that connects over the network must use the overload that names its device.
    /// </summary>
    public IDisposable Subscribe(Action<TelemetrySnapshot> onSnapshot) => Add(new Subscriber(null, onSnapshot, null));

    /// <summary>
    /// Registers a subscriber for a paired device. When that device is revoked the subscription is removed and
    /// <paramref name="onClosed"/> runs once, so the caller can close the socket. Disposing the subscription first skips
    /// <paramref name="onClosed"/>. A device that is already revoked gets <paramref name="onClosed"/> at once and no snapshots.
    /// </summary>
    public IDisposable Subscribe(string deviceId, Action<TelemetrySnapshot> onSnapshot, Action? onClosed = null)
    {
        ArgumentException.ThrowIfNullOrEmpty(deviceId);
        return Add(new Subscriber(deviceId, onSnapshot, onClosed));
    }

    /// <summary>Removes every subscription of a device and tells each one it was closed. Called on revocation. Returns how many were closed.</summary>
    public int CloseDevice(string deviceId)
    {
        Subscriber[] closing;
        lock (_gate)
        {
            _revoked.Add(deviceId);
            closing = [.. _subscribers.Where(s => s.DeviceId == deviceId)];
            _subscribers.RemoveAll(s => s.DeviceId == deviceId);
        }
        foreach (var subscriber in closing) NotifyClosed(subscriber);
        return closing.Length;
    }

    private Subscription Add(Subscriber subscriber)
    {
        bool revoked;
        lock (_gate)
        {
            revoked = subscriber.DeviceId is not null && _revoked.Contains(subscriber.DeviceId);
            if (!revoked) _subscribers.Add(subscriber);
        }
        if (revoked) NotifyClosed(subscriber);
        return new Subscription(this, subscriber);
    }

    private static void NotifyClosed(Subscriber subscriber)
    {
        try
        {
            subscriber.OnClosed?.Invoke();
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            // A socket that is already gone must not keep the device's other subscriptions open.
        }
    }

    /// <summary>Accepts a snapshot from the adapter. Returns false when it is dropped.</summary>
    public bool Publish(TelemetrySnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        Subscriber[] targets;
        lock (_gate)
        {
            if (_latest is not null && _latest.SessionId == snapshot.SessionId && snapshot.Seq <= _latest.Seq)
            {
                Interlocked.Increment(ref _dropped);
                return false;
            }
            _latest = snapshot;
            targets = [.. _subscribers];
        }
        foreach (var t in targets)
        {
            try
            {
                t.OnSnapshot(snapshot);
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                // A client that went away mid-write must not stop telemetry for the others, or end the adapter loop.
            }
        }
        return true;
    }

    /// <summary>The adapter is gone. Publishes one disconnected snapshot in the current session, unless that is already the latest.</summary>
    public void AdapterDown()
    {
        TelemetrySnapshot next;
        lock (_gate)
        {
            if (_latest?.State == SimState.Disconnected) return;
            next = new TelemetrySnapshot(
                _latest?.SessionId ?? "bridge-" + Guid.NewGuid().ToString("N")[..12],
                (_latest?.Seq ?? -1) + 1,
                _clock.GetUtcNow(),
                SimTime: null,
                _latest?.Simulator ?? _options.DefaultSimulator,
                SimState.Disconnected,
                Full: true);
        }
        Publish(next);
    }

    /// <summary>The snapshot to send a client that asked for a full one. Position data is returned as last reported, with no extrapolation.</summary>
    public TelemetrySnapshot? FullSnapshot()
    {
        lock (_gate) return _latest is null ? null : _latest with { Full = true, Event = null };
    }

    private sealed class Subscription(TelemetryHub hub, Subscriber target) : IDisposable
    {
        public void Dispose()
        {
            lock (hub._gate) hub._subscribers.Remove(target);
        }
    }
}
