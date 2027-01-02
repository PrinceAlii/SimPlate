using SimPlate.Adapter.Protocol;

namespace SimPlate.TestSupport;

/// <summary>
/// A scripted simulator for tests. Each call returns the next snapshot the bridge would send, with a
/// sequence number that increases within a session. Positions are synthetic, near Sydney.
/// </summary>
public sealed class FakeSimulatorSource(TimeProvider clock, string sessionId = "sess_fake01", Simulator simulator = Simulator.Msfs2024)
{
    private long _seq = -1;
    private bool _paused;
    private double _lat = -33.9461;
    private double _lon = 151.1772;
    private bool _nextFull;

    public string SessionId { get; private set; } = sessionId;

    /// <summary>The next snapshot in the current state. A live simulator moves a little each call.</summary>
    public TelemetrySnapshot Tick()
    {
        if (!_paused) _lat += 0.0001;
        return Build(_paused ? SimState.Paused : SimState.Live, null);
    }

    public TelemetrySnapshot Pause()
    {
        _paused = true;
        return Build(SimState.Paused, null);
    }

    public TelemetrySnapshot Resume()
    {
        _paused = false;
        return Build(SimState.Live, null);
    }

    /// <summary>A position jump the simulator reports as a slew.</summary>
    public TelemetrySnapshot Slew(double lat, double lon)
    {
        (_lat, _lon) = (lat, lon);
        return Build(_paused ? SimState.Paused : SimState.Live, TelemetryEvent.Slew);
    }

    public TelemetrySnapshot Teleport(double lat, double lon)
    {
        (_lat, _lon) = (lat, lon);
        return Build(_paused ? SimState.Paused : SimState.Live, TelemetryEvent.Teleport);
    }

    /// <summary>A new flight: a new session id, sequence restarting at 0, and a session_change event.</summary>
    public TelemetrySnapshot NewSession(string newSessionId)
    {
        SessionId = newSessionId;
        _seq = -1;
        _paused = false;
        return Build(SimState.Live, TelemetryEvent.SessionChange);
    }

    public TelemetrySnapshot Disconnect() => Build(SimState.Disconnected, null);

    /// <summary>The next snapshot sent will have <c>full</c> set, as after a request from Core.</summary>
    public void RequestFull() => _nextFull = true;

    private TelemetrySnapshot Build(SimState state, TelemetryEvent? ev)
    {
        _seq++;
        var full = _nextFull || ev == TelemetryEvent.SessionChange;
        _nextFull = false;
        var now = clock.GetUtcNow();
        if (state == SimState.Disconnected)
            return new TelemetrySnapshot(SessionId, _seq, now, null, simulator, state, ev, full, null);
        return new TelemetrySnapshot(
            SessionId, _seq, now, now.AddHours(-9), simulator, state, ev, full,
            new Position(_lat, _lon, 1500, 340, 338, _paused ? 0 : 120, 0));
    }
}
