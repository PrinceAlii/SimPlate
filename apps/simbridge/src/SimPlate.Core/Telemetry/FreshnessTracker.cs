using SimPlate.Adapter.Protocol;

namespace SimPlate.Core.Telemetry;

/// <summary>
/// What a reader shows. Stale is derived here and is never sent on the wire. <see cref="AwaitingSnapshot"/> is the link being up with no
/// snapshot on it yet: the bridge is reachable, and nothing is known about the simulator.
/// </summary>
public enum FreshnessState { Live, Paused, Stale, Disconnected, AwaitingSnapshot }

/// <summary>For <see cref="FreshnessState.Disconnected"/>: which link is down. Simulator and Bridge are different states and stay different.</summary>
public enum DisconnectCause { None, Simulator, Bridge }

public enum IngestOutcome
{
    Accepted,

    /// <summary>The sequence number did not increase within the session, or the session is an earlier one.</summary>
    DroppedOutOfOrder,
}

/// <summary>Indicative test defaults from R5.2. Measure before treating them as final.</summary>
public sealed record FreshnessOptions
{
    /// <summary>Data younger than this is live (or paused). At or above it, the data is stale.</summary>
    public TimeSpan LiveWindow { get; init; } = TimeSpan.FromSeconds(2);

    /// <summary>At or above this age the position is hidden. The state is still stale.</summary>
    public TimeSpan HideAfter { get; init; } = TimeSpan.FromSeconds(10);

    /// <summary>How many earlier session ids are remembered so a late packet from one is not taken for a new session.</summary>
    public int SessionMemory { get; init; } = 16;
}

/// <param name="State">The derived state.</param>
/// <param name="Cause">For disconnected, which link is down. None otherwise.</param>
/// <param name="Age">Time since the last accepted snapshot was received, or null before the first.</param>
/// <param name="Hidden">True when the reader must not draw the aircraft. Always true for disconnected, for awaiting a snapshot and for data at or past <see cref="FreshnessOptions.HideAfter"/>.</param>
/// <param name="Position">The last reported position, exactly as received, or null when hidden. Never extrapolated.</param>
/// <param name="Last">The last accepted snapshot.</param>
/// <param name="TrailEpoch">Increases on slew, teleport and session change. A reader clears its trail when this changes.</param>
/// <param name="NeedsFullSnapshot">True after a reconnect or foreground, until a snapshot with <c>full</c> set is accepted.</param>
public sealed record FreshnessView(
    FreshnessState State,
    DisconnectCause Cause,
    TimeSpan? Age,
    bool Hidden,
    Position? Position,
    TelemetrySnapshot? Last,
    int TrailEpoch,
    bool NeedsFullSnapshot);

/// <summary>
/// The reader-side freshness state machine (R5). Age comes from the injected <see cref="TimeProvider"/>
/// monotonic timestamp at receipt. The <c>bridgeTime</c> and <c>simTime</c> fields are never used for freshness.
/// </summary>
/// <remarks>
/// Assumption: the bridge keeps sending snapshots while the simulator is paused, so a paused simulator
/// that goes quiet is stale like any other silence. A snapshot that is dropped as out of order does not
/// refresh freshness and does not reset the trail.
/// </remarks>
public sealed class FreshnessTracker(TimeProvider clock, FreshnessOptions? options = null)
{
    private readonly FreshnessOptions _options = options ?? new FreshnessOptions();
    private readonly object _gate = new();
    private readonly Queue<string> _earlierSessions = new();

    private TelemetrySnapshot? _last;
    private long _receivedAt;
    private long _lastSeq = -1;
    private Link _link = Link.Down;
    private bool _needsFull;
    private int _trailEpoch;

    private enum Link
    {
        /// <summary>No link yet, or it dropped.</summary>
        Down,

        /// <summary>The link is up and no snapshot has arrived on it.</summary>
        Awaiting,

        /// <summary>A snapshot arrived on this link.</summary>
        Receiving,
    }

    public IngestOutcome Ingest(TelemetrySnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        lock (_gate)
        {
            var sessionChanged = false;
            if (_last is not null && snapshot.SessionId != _last.SessionId)
            {
                if (_earlierSessions.Contains(snapshot.SessionId)) return IngestOutcome.DroppedOutOfOrder;
                _earlierSessions.Enqueue(_last.SessionId);
                while (_earlierSessions.Count > _options.SessionMemory) _earlierSessions.Dequeue();
                sessionChanged = true;
            }
            else if (_last is not null && snapshot.Seq <= _lastSeq)
            {
                // After a reconnect the bridge may have restarted, so a full snapshot we asked for sets a new baseline.
                if (!(_needsFull && snapshot.Full)) return IngestOutcome.DroppedOutOfOrder;
            }

            _last = snapshot;
            _lastSeq = snapshot.Seq;
            _receivedAt = clock.GetTimestamp();
            _link = Link.Receiving;
            if (snapshot.Full) _needsFull = false;
            if (sessionChanged || snapshot.Event is not null) _trailEpoch++;
            return IngestOutcome.Accepted;
        }
    }

    /// <summary>The link to the bridge dropped. The state is disconnected (bridge) until the link is restored.</summary>
    public void TransportLost()
    {
        lock (_gate) _link = Link.Down;
    }

    /// <summary>
    /// The link is up. The reader asks for a full snapshot. Until one arrives the state is <see cref="FreshnessState.AwaitingSnapshot"/>:
    /// the bridge is reachable, and an earlier snapshot says nothing about the simulator now.
    /// </summary>
    public void TransportRestored()
    {
        lock (_gate)
        {
            _needsFull = true;
            if (_link == Link.Down) _link = Link.Awaiting;
        }
    }

    /// <summary>The app returned to the foreground. The reader asks for a full snapshot.</summary>
    public void AppForegrounded()
    {
        lock (_gate) _needsFull = true;
    }

    public FreshnessView Evaluate()
    {
        lock (_gate)
        {
            if (_link == Link.Down)
                return new FreshnessView(FreshnessState.Disconnected, DisconnectCause.Bridge, Age(), true, null, _last, _trailEpoch, _needsFull);
            if (_link == Link.Awaiting || _last is null)
                return new FreshnessView(FreshnessState.AwaitingSnapshot, DisconnectCause.None, Age(), true, null, _last, _trailEpoch, _needsFull);
            if (_last.State == SimState.Disconnected)
                return new FreshnessView(FreshnessState.Disconnected, DisconnectCause.Simulator, Age(), true, null, _last, _trailEpoch, _needsFull);

            var age = clock.GetElapsedTime(_receivedAt);
            if (age >= _options.LiveWindow)
            {
                var hidden = age >= _options.HideAfter;
                return new FreshnessView(FreshnessState.Stale, DisconnectCause.None, age, hidden, hidden ? null : _last.Position, _last, _trailEpoch, _needsFull);
            }
            var state = _last.State == SimState.Paused ? FreshnessState.Paused : FreshnessState.Live;
            return new FreshnessView(state, DisconnectCause.None, age, false, _last.Position, _last, _trailEpoch, _needsFull);
        }

        TimeSpan? Age() => _last is null ? null : clock.GetElapsedTime(_receivedAt);
    }
}
