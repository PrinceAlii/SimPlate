using SimPlate.Adapter.Protocol;

namespace SimPlate.Core.Telemetry;

/// <summary>Why a <see cref="SnapshotMailbox"/> stopped delivering.</summary>
public enum MailboxClosure { Disposed, DeviceRevoked }

/// <summary>What <see cref="SnapshotMailbox.ReadAsync"/> returned: a snapshot, or the reason no more will come.</summary>
public readonly record struct MailboxRead(TelemetrySnapshot? Snapshot, MailboxClosure? Closed);

/// <summary>
/// A one-slot, latest-wins mailbox for one client. The hub calls <see cref="Offer"/> on the adapter's thread. Offer takes a
/// lock for a few assignments, never waits for the client, and never runs the reader's continuation inline, so a client that
/// reads slowly or not at all cannot delay the hub or any other client (design section 3, security finding H1).
/// Memory is one snapshot per client, however long the client stalls.
/// </summary>
/// <remarks>
/// A newer snapshot replaces an unread one. Replacing must not lose what a client needs to act on, so the snapshot that
/// survives carries the strongest <see cref="TelemetryEvent"/> of the two when both are in one session (a slew or teleport
/// that was never delivered still resets the client's trail), and <c>Full</c> when either had it. Its sequence, times and
/// position are its own: nothing is extrapolated or merged. A snapshot that is not newer than the pending one (same
/// session, sequence not higher) is not delivered again, but it can still set <c>Full</c>.
/// Closing clears the pending snapshot, so a revoked device gets nothing after the revocation.
/// There is one reader.
/// </remarks>
public sealed class SnapshotMailbox
{
    private readonly object _gate = new();
    private TelemetrySnapshot? _pending;
    private TaskCompletionSource? _signal;
    private MailboxClosure? _closed;
    private long _replaced;

    /// <summary>Snapshots that were replaced before the client read them.</summary>
    public long Replaced => Interlocked.Read(ref _replaced);

    public bool IsClosed
    {
        get
        {
            lock (_gate) return _closed is not null;
        }
    }

    /// <summary>Stores <paramref name="snapshot"/> for the reader. Ignored once the mailbox is closed.</summary>
    public void Offer(TelemetrySnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        TaskCompletionSource? wake;
        lock (_gate)
        {
            if (_closed is not null) return;
            if (_pending is null)
            {
                _pending = snapshot;
            }
            else
            {
                _pending = Merge(_pending, snapshot);
                Interlocked.Increment(ref _replaced);
            }
            wake = _signal;
            _signal = null;
        }
        wake?.TrySetResult();
    }

    /// <summary>Stops delivery and drops the pending snapshot. The first closure wins.</summary>
    public void Close(MailboxClosure reason)
    {
        TaskCompletionSource? wake;
        lock (_gate)
        {
            if (_closed is not null) return;
            _closed = reason;
            _pending = null;
            wake = _signal;
            _signal = null;
        }
        wake?.TrySetResult();
    }

    /// <summary>Waits for the next snapshot, or for the mailbox to close.</summary>
    public async ValueTask<MailboxRead> ReadAsync(CancellationToken cancellationToken)
    {
        while (true)
        {
            TaskCompletionSource signal;
            lock (_gate)
            {
                if (_closed is { } closed) return new MailboxRead(null, closed);
                if (_pending is { } ready)
                {
                    _pending = null;
                    return new MailboxRead(ready, null);
                }
                signal = _signal ??= new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            }
            await signal.Task.WaitAsync(cancellationToken).ConfigureAwait(false);
        }
    }

    private static TelemetrySnapshot Merge(TelemetrySnapshot pending, TelemetrySnapshot offered)
    {
        var sameSession = pending.SessionId == offered.SessionId;
        var full = pending.Full || offered.Full;
        if (sameSession && offered.Seq <= pending.Seq) return full == pending.Full ? pending : pending with { Full = full };

        var ev = offered.Event;
        if (sameSession && Rank(pending.Event) > Rank(offered.Event)) ev = pending.Event;
        return ev == offered.Event && full == offered.Full ? offered : offered with { Event = ev, Full = full };
    }

    private static int Rank(TelemetryEvent? e) => e switch
    {
        TelemetryEvent.SessionChange => 3,
        TelemetryEvent.Teleport => 2,
        TelemetryEvent.Slew => 1,
        _ => 0,
    };
}

/// <summary>
/// One client's view of the hub: a <see cref="SnapshotMailbox"/> fed by a hub subscription. The first snapshot is the hub's
/// full snapshot, so a client that joins or reconnects starts from the latest state (R5.4). For a paired device, revocation
/// closes the mailbox with <see cref="MailboxClosure.DeviceRevoked"/> and clears what it held.
/// </summary>
public sealed class TelemetryClientFeed : IDisposable
{
    private readonly TelemetryHub _hub;
    private readonly IDisposable _subscription;

    /// <param name="hub">The hub to read.</param>
    /// <param name="deviceId">The paired device this feed belongs to, or null for a bridge-internal reader such as the relay uplink.</param>
    public TelemetryClientFeed(TelemetryHub hub, string? deviceId)
    {
        _hub = hub;
        _subscription = deviceId is null
            ? hub.Subscribe(Mailbox.Offer)
            : hub.Subscribe(deviceId, Mailbox.Offer, () => Mailbox.Close(MailboxClosure.DeviceRevoked));
        RequestFull();
    }

    public SnapshotMailbox Mailbox { get; } = new();

    /// <summary>Queues the hub's latest snapshot with <c>Full</c> set, as for a client that asked for one. Does nothing when the hub has none.</summary>
    public void RequestFull()
    {
        if (_hub.FullSnapshot() is { } full) Mailbox.Offer(full);
    }

    public void Dispose()
    {
        _subscription.Dispose();
        Mailbox.Close(MailboxClosure.Disposed);
    }
}
