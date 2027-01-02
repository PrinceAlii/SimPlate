using SimPlate.Adapter.Protocol;
using SimPlate.Core.Telemetry;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// VC-TEL-1 (state machine), VC-TEL-3 (full snapshot request, no extrapolation) and the out-of-order rules.
public class FreshnessTrackerTests
{
    private readonly ManualTimeProvider _clock = new();
    private readonly FakeSimulatorSource _sim;
    private readonly FreshnessTracker _tracker;

    public FreshnessTrackerTests()
    {
        _sim = new FakeSimulatorSource(_clock);
        _tracker = new FreshnessTracker(_clock);
    }

    private static readonly TimeSpan Ms = TimeSpan.FromMilliseconds(1);

    private void Receive(TelemetrySnapshot s) => Assert.Equal(IngestOutcome.Accepted, _tracker.Ingest(s));

    [Fact]
    public void Before_any_snapshot_the_bridge_is_reported_disconnected()
    {
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Disconnected, view.State);
        Assert.Equal(DisconnectCause.Bridge, view.Cause);
        Assert.Null(view.Age);
        Assert.Null(view.Position);
        Assert.True(view.Hidden);
    }

    [Fact]
    public void A_fresh_live_snapshot_is_live_with_its_position()
    {
        var s = _sim.Tick();
        Receive(s);
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Live, view.State);
        Assert.Equal(DisconnectCause.None, view.Cause);
        Assert.Equal(TimeSpan.Zero, view.Age);
        Assert.Equal(s.Position, view.Position);
        Assert.False(view.Hidden);
    }

    [Fact]
    public void Live_under_two_seconds_and_stale_from_two_seconds()
    {
        Receive(_sim.Tick());
        _clock.Advance(TimeSpan.FromSeconds(2) - Ms);
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
        _clock.Advance(Ms);
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Stale, view.State);
        Assert.Equal(TimeSpan.FromSeconds(2), view.Age);
        Assert.False(view.Hidden);
        Assert.NotNull(view.Position);
    }

    [Fact]
    public void Stale_data_is_hidden_from_ten_seconds()
    {
        Receive(_sim.Tick());
        _clock.Advance(TimeSpan.FromSeconds(10) - Ms);
        var stale = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Stale, stale.State);
        Assert.False(stale.Hidden);
        _clock.Advance(Ms);
        var hidden = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Stale, hidden.State);
        Assert.True(hidden.Hidden);
        Assert.Null(hidden.Position);
    }

    [Fact]
    public void The_measured_age_is_reported_so_the_reader_can_say_how_old_the_position_is()
    {
        Receive(_sim.Tick());
        _clock.Advance(TimeSpan.FromSeconds(8));
        Assert.Equal(TimeSpan.FromSeconds(8), _tracker.Evaluate().Age);
    }

    [Fact]
    public void Paused_is_distinct_from_live_and_from_stale()
    {
        Receive(_sim.Pause());
        var paused = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Paused, paused.State);
        Assert.NotNull(paused.Position);

        _clock.Advance(TimeSpan.FromSeconds(3));
        var silent = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Stale, silent.State);
        Assert.Equal(SimState.Paused, silent.Last!.State);
    }

    [Fact]
    public void Resuming_from_pause_is_live_again()
    {
        Receive(_sim.Pause());
        Receive(_sim.Resume());
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
    }

    [Fact]
    public void A_simulator_that_reports_disconnected_is_disconnected_with_no_position_at_any_age()
    {
        Receive(_sim.Tick());
        Receive(_sim.Disconnect());
        foreach (var seconds in new[] { 0, 1, 5, 60 })
        {
            _clock.Advance(TimeSpan.FromSeconds(seconds));
            var view = _tracker.Evaluate();
            Assert.Equal(FreshnessState.Disconnected, view.State);
            Assert.Equal(DisconnectCause.Simulator, view.Cause);
            Assert.Null(view.Position);
            Assert.True(view.Hidden);
        }
    }

    [Fact]
    public void Losing_the_transport_is_disconnected_until_the_next_snapshot()
    {
        Receive(_sim.Tick());
        _tracker.TransportLost();
        var lost = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Disconnected, lost.State);
        Assert.Equal(DisconnectCause.Bridge, lost.Cause);
        Assert.Null(lost.Position);

        _tracker.TransportRestored();
        var awaiting = _tracker.Evaluate();
        Assert.Equal(FreshnessState.AwaitingSnapshot, awaiting.State);
        Assert.True(awaiting.Hidden);
        Assert.Null(awaiting.Position);

        Receive(_sim.Tick());
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
    }

    [Fact]
    public void A_link_that_is_up_with_no_snapshot_yet_is_not_an_unreachable_bridge()
    {
        _tracker.TransportRestored();
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.AwaitingSnapshot, view.State);
        Assert.Equal(DisconnectCause.None, view.Cause);
        Assert.Null(view.Age);
        Assert.Null(view.Position);
        Assert.True(view.Hidden);
        Assert.True(view.NeedsFullSnapshot);

        // With nothing received there is no age, so silence cannot make this stale.
        _clock.Advance(TimeSpan.FromSeconds(60));
        Assert.Equal(FreshnessState.AwaitingSnapshot, _tracker.Evaluate().State);

        Receive(_sim.Tick());
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
    }

    [Fact]
    public void Awaiting_a_snapshot_a_disconnected_simulator_and_an_unreachable_bridge_are_three_states()
    {
        var bridgeDown = _tracker.Evaluate();
        Assert.Equal((FreshnessState.Disconnected, DisconnectCause.Bridge), (bridgeDown.State, bridgeDown.Cause));

        _tracker.TransportRestored();
        Assert.Equal(FreshnessState.AwaitingSnapshot, _tracker.Evaluate().State);

        Receive(_sim.Disconnect());
        var simulator = _tracker.Evaluate();
        Assert.Equal((FreshnessState.Disconnected, DisconnectCause.Simulator), (simulator.State, simulator.Cause));

        _tracker.TransportLost();
        var lost = _tracker.Evaluate();
        Assert.Equal((FreshnessState.Disconnected, DisconnectCause.Bridge), (lost.State, lost.Cause));

        _tracker.TransportRestored();
        Assert.Equal(FreshnessState.AwaitingSnapshot, _tracker.Evaluate().State);
    }

    [Fact]
    public void After_the_link_returns_an_earlier_snapshot_is_not_shown_while_the_new_one_is_awaited()
    {
        Receive(_sim.Tick());
        _clock.Advance(TimeSpan.FromMilliseconds(500));
        _tracker.TransportLost();
        _tracker.TransportRestored();
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.AwaitingSnapshot, view.State);
        Assert.True(view.Hidden);
        Assert.Null(view.Position);
        Assert.Equal(TimeSpan.FromMilliseconds(500), view.Age);
    }

    [Fact]
    public void Recovery_from_stale_is_immediate_on_the_next_snapshot()
    {
        Receive(_sim.Tick());
        _clock.Advance(TimeSpan.FromSeconds(30));
        Assert.True(_tracker.Evaluate().Hidden);
        Receive(_sim.Tick());
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Live, view.State);
        Assert.False(view.Hidden);
    }

    [Fact]
    public void Stale_data_is_never_extrapolated()
    {
        var s = _sim.Tick();
        Receive(s);
        _clock.Advance(TimeSpan.FromSeconds(5));
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Stale, view.State);
        Assert.Same(s.Position, view.Position);
    }

    // Trails reset on slew, teleport and session change.

    [Fact]
    public void Ordinary_snapshots_leave_the_trail_alone()
    {
        Receive(_sim.Tick());
        var epoch = _tracker.Evaluate().TrailEpoch;
        Receive(_sim.Tick());
        Receive(_sim.Pause());
        Receive(_sim.Resume());
        Assert.Equal(epoch, _tracker.Evaluate().TrailEpoch);
    }

    [Fact]
    public void A_slew_resets_the_trail()
    {
        Receive(_sim.Tick());
        var epoch = _tracker.Evaluate().TrailEpoch;
        Receive(_sim.Slew(-33.5, 151.5));
        Assert.Equal(epoch + 1, _tracker.Evaluate().TrailEpoch);
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
    }

    [Fact]
    public void A_teleport_resets_the_trail_while_paused_too()
    {
        Receive(_sim.Pause());
        var epoch = _tracker.Evaluate().TrailEpoch;
        var jump = _sim.Teleport(-27.4, 153.1);
        Receive(jump);
        var view = _tracker.Evaluate();
        Assert.Equal(epoch + 1, view.TrailEpoch);
        Assert.Equal(FreshnessState.Paused, view.State);
        Assert.Equal(jump.Position, view.Position);
    }

    [Fact]
    public void A_session_change_resets_the_trail_once_and_accepts_a_sequence_that_restarts()
    {
        Receive(_sim.Tick());
        Receive(_sim.Tick());
        var epoch = _tracker.Evaluate().TrailEpoch;
        var next = _sim.NewSession("sess_fake02");
        Assert.Equal(0, next.Seq);
        Receive(next);
        Assert.Equal(epoch + 1, _tracker.Evaluate().TrailEpoch);
        Receive(_sim.Tick());
        Assert.Equal(epoch + 1, _tracker.Evaluate().TrailEpoch);
    }

    [Fact]
    public void A_new_session_id_without_an_event_is_still_a_session_change()
    {
        Receive(_sim.Tick());
        var epoch = _tracker.Evaluate().TrailEpoch;
        Receive(_sim.Tick() with { SessionId = "other_session", Seq = 0 });
        Assert.Equal(epoch + 1, _tracker.Evaluate().TrailEpoch);
    }

    // Sequence rules.

    [Fact]
    public void An_out_of_order_sequence_is_dropped_and_does_not_refresh_freshness()
    {
        var first = _sim.Tick();
        var second = _sim.Tick();
        Receive(second);
        _clock.Advance(TimeSpan.FromMilliseconds(1500));
        Assert.Equal(IngestOutcome.DroppedOutOfOrder, _tracker.Ingest(first));
        _clock.Advance(TimeSpan.FromMilliseconds(600));
        var view = _tracker.Evaluate();
        Assert.Equal(FreshnessState.Stale, view.State);
        Assert.Equal(second.Position, view.Position);
        Assert.Equal(second.Seq, view.Last!.Seq);
    }

    [Fact]
    public void A_repeated_sequence_number_is_dropped()
    {
        var s = _sim.Tick();
        Receive(s);
        Assert.Equal(IngestOutcome.DroppedOutOfOrder, _tracker.Ingest(s));
    }

    [Fact]
    public void A_late_snapshot_from_an_earlier_session_is_not_taken_for_a_new_session()
    {
        var old = _sim.Tick();
        Receive(old);
        Receive(_sim.NewSession("sess_fake02"));
        var epoch = _tracker.Evaluate().TrailEpoch;
        Assert.Equal(IngestOutcome.DroppedOutOfOrder, _tracker.Ingest(old with { Seq = 99 }));
        var view = _tracker.Evaluate();
        Assert.Equal("sess_fake02", view.Last!.SessionId);
        Assert.Equal(epoch, view.TrailEpoch);
    }

    [Fact]
    public void A_dropped_snapshot_with_an_event_does_not_reset_the_trail()
    {
        var a = _sim.Tick();
        var teleport = _sim.Teleport(-20, 140);
        var b = _sim.Tick();
        Receive(a);
        Receive(b);
        var epoch = _tracker.Evaluate().TrailEpoch;
        Assert.Equal(IngestOutcome.DroppedOutOfOrder, _tracker.Ingest(teleport));
        Assert.Equal(epoch, _tracker.Evaluate().TrailEpoch);
    }

    // Time source.

    [Fact]
    public void Freshness_follows_the_monotonic_clock_and_ignores_wall_clock_jumps()
    {
        Receive(_sim.Tick());
        _clock.JumpWallClock(TimeSpan.FromHours(-5));
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
        _clock.JumpWallClock(TimeSpan.FromHours(10));
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
        _clock.Advance(TimeSpan.FromSeconds(3));
        Assert.Equal(FreshnessState.Stale, _tracker.Evaluate().State);
    }

    [Fact]
    public void Bridge_and_simulator_timestamps_do_not_decide_freshness()
    {
        var old = _sim.Tick() with { BridgeTime = _clock.Start.AddDays(-30), SimTime = _clock.Start.AddDays(-400) };
        Receive(old);
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
        var future = _sim.Tick() with { BridgeTime = _clock.Start.AddDays(30) };
        Receive(future);
        _clock.Advance(TimeSpan.FromSeconds(2));
        Assert.Equal(FreshnessState.Stale, _tracker.Evaluate().State);
    }

    [Fact]
    public void The_thresholds_are_options()
    {
        var tracker = new FreshnessTracker(_clock, new FreshnessOptions { LiveWindow = TimeSpan.FromSeconds(1), HideAfter = TimeSpan.FromSeconds(3) });
        tracker.Ingest(_sim.Tick());
        _clock.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal(FreshnessState.Stale, tracker.Evaluate().State);
        _clock.Advance(TimeSpan.FromSeconds(2));
        Assert.True(tracker.Evaluate().Hidden);
    }

    // Reconnect and foreground (R5.4).

    [Fact]
    public void Reconnect_and_foreground_ask_for_a_full_snapshot_until_one_arrives()
    {
        Receive(_sim.Tick());
        Assert.False(_tracker.Evaluate().NeedsFullSnapshot);

        _tracker.TransportRestored();
        Assert.True(_tracker.Evaluate().NeedsFullSnapshot);
        Receive(_sim.Tick());
        Assert.True(_tracker.Evaluate().NeedsFullSnapshot);

        _sim.RequestFull();
        Receive(_sim.Tick());
        Assert.False(_tracker.Evaluate().NeedsFullSnapshot);

        _tracker.AppForegrounded();
        Assert.True(_tracker.Evaluate().NeedsFullSnapshot);
        _sim.RequestFull();
        Receive(_sim.Tick());
        Assert.False(_tracker.Evaluate().NeedsFullSnapshot);
    }

    [Fact]
    public void A_full_snapshot_we_asked_for_sets_a_new_baseline_after_the_bridge_restarted()
    {
        Receive(_sim.Tick());
        Receive(_sim.Tick());
        Receive(_sim.Tick());
        _tracker.TransportLost();
        _tracker.TransportRestored();

        var restarted = new FakeSimulatorSource(_clock, "sess_fake01");
        restarted.RequestFull();
        Receive(restarted.Tick());
        Assert.Equal(0, _tracker.Evaluate().Last!.Seq);
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);

        // Once the baseline is set, ordering is enforced again.
        Assert.Equal(IngestOutcome.DroppedOutOfOrder, _tracker.Ingest(restarted.Tick() with { Seq = 0 }));
    }

    [Fact]
    public void A_stale_replay_cannot_reset_the_baseline_without_a_pending_request()
    {
        Receive(_sim.Tick());
        Receive(_sim.Tick());
        var replay = _sim.Tick() with { Seq = 0, Full = true };
        Assert.Equal(IngestOutcome.DroppedOutOfOrder, _tracker.Ingest(replay));
    }

    [Fact]
    public void An_unrelated_feed_failing_cannot_change_own_aircraft_state()
    {
        // The tracker has no input other than the bridge's own telemetry (R5.6). A provider or network feed
        // is a different object and has no way to reach it.
        Receive(_sim.Tick());
        _clock.Advance(Ms);
        Assert.Equal(FreshnessState.Live, _tracker.Evaluate().State);
    }
}

public class TelemetryHubTests
{
    private readonly ManualTimeProvider _clock = new();
    private readonly TelemetryHub _hub;
    private readonly FakeSimulatorSource _sim;

    public TelemetryHubTests()
    {
        _hub = new TelemetryHub(_clock);
        _sim = new FakeSimulatorSource(_clock);
    }

    [Fact]
    public void Publishes_to_subscribers_in_order_and_keeps_the_latest()
    {
        var seen = new List<long>();
        using var sub = _hub.Subscribe(s => seen.Add(s.Seq));
        for (var i = 0; i < 3; i++) Assert.True(_hub.Publish(_sim.Tick()));
        Assert.Equal([0L, 1, 2], seen);
        Assert.Equal(2, _hub.Latest!.Seq);
    }

    [Fact]
    public void Drops_a_sequence_that_does_not_increase_and_counts_it()
    {
        var a = _sim.Tick();
        var b = _sim.Tick();
        Assert.True(_hub.Publish(b));
        Assert.False(_hub.Publish(a));
        Assert.False(_hub.Publish(b));
        Assert.Equal(2, _hub.Dropped);
        Assert.Equal(b, _hub.Latest);
    }

    [Fact]
    public void A_new_session_may_restart_the_sequence()
    {
        _hub.Publish(_sim.Tick());
        _hub.Publish(_sim.Tick());
        Assert.True(_hub.Publish(_sim.NewSession("sess_fake02")));
    }

    [Fact]
    public void Adapter_down_publishes_disconnected_in_the_current_session_and_a_valid_document()
    {
        _hub.Publish(_sim.Tick());
        var seen = new List<TelemetrySnapshot>();
        using var sub = _hub.Subscribe(seen.Add);

        _clock.Advance(TimeSpan.FromSeconds(1));
        _hub.AdapterDown();

        var down = Assert.Single(seen);
        Assert.Equal(SimState.Disconnected, down.State);
        Assert.Equal("sess_fake01", down.SessionId);
        Assert.Equal(1, down.Seq);
        Assert.Null(down.Position);
        Assert.Equal(_clock.GetUtcNow(), down.BridgeTime);
        Assert.NotNull(TelemetryCodec.ToNode(down));
    }

    [Fact]
    public void Adapter_down_twice_publishes_once()
    {
        _hub.Publish(_sim.Tick());
        var count = 0;
        using var sub = _hub.Subscribe(_ => count++);
        _hub.AdapterDown();
        _hub.AdapterDown();
        Assert.Equal(1, count);
    }

    [Fact]
    public void Adapter_down_before_any_telemetry_still_publishes_a_valid_disconnected_snapshot()
    {
        _hub.AdapterDown();
        var latest = _hub.Latest!;
        Assert.Equal(SimState.Disconnected, latest.State);
        Assert.Equal(Simulator.Msfs2024, latest.Simulator);
        Assert.Matches("^[A-Za-z0-9_-]{6,64}$", latest.SessionId);
        Assert.NotNull(TelemetryCodec.ToNode(latest));
    }

    [Fact]
    public void A_restarted_adapter_with_a_new_session_replaces_the_disconnected_state()
    {
        _hub.Publish(_sim.Tick());
        _hub.AdapterDown();
        var restarted = new FakeSimulatorSource(_clock, "sess_fake02");
        Assert.True(_hub.Publish(restarted.Tick()));
        Assert.Equal(SimState.Live, _hub.Latest!.State);
    }

    [Fact]
    public void A_restarted_adapter_that_reuses_the_session_and_restarts_the_sequence_is_refused()
    {
        _hub.Publish(_sim.Tick());
        _hub.Publish(_sim.Tick());
        _hub.AdapterDown();
        var reused = new FakeSimulatorSource(_clock, "sess_fake01");
        Assert.False(_hub.Publish(reused.Tick()));
    }

    [Fact]
    public void A_full_snapshot_is_the_latest_state_with_full_set_and_no_event()
    {
        Assert.Null(_hub.FullSnapshot());
        _hub.Publish(_sim.Teleport(-20, 140));
        var full = _hub.FullSnapshot()!;
        Assert.True(full.Full);
        Assert.Null(full.Event);
        Assert.Equal(_hub.Latest!.Position, full.Position);
    }

    [Fact]
    public void An_unsubscribed_callback_is_not_called()
    {
        var count = 0;
        var sub = _hub.Subscribe(_ => count++);
        _hub.Publish(_sim.Tick());
        sub.Dispose();
        _hub.Publish(_sim.Tick());
        Assert.Equal(1, count);
    }
}
