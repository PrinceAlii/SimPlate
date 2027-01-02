using SimPlate.Adapter.Protocol;
using SimPlate.Core.Pairing;
using SimPlate.Core.Telemetry;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// Security finding H1, open half: one slow or stopped client must not stall the hub or hold unbounded memory.
public class SnapshotMailboxTests
{
    private static TelemetrySnapshot S(long seq, string session = "sess_a", TelemetryEvent? ev = null, bool full = false, SimState state = SimState.Live) =>
        new(session, seq, DateTimeOffset.UnixEpoch.AddSeconds(seq), null, Simulator.Msfs2024, state, ev, full);

    private static async Task<TelemetrySnapshot> Read(SnapshotMailbox box) =>
        (await box.ReadAsync(new CancellationTokenSource(TimeSpan.FromSeconds(5)).Token)).Snapshot!;

    [Fact]
    public async Task The_newest_snapshot_replaces_an_unread_one()
    {
        var box = new SnapshotMailbox();
        box.Offer(S(1));
        box.Offer(S(2));
        box.Offer(S(3));

        Assert.Equal(3, (await Read(box)).Seq);
        Assert.Equal(2, box.Replaced);
    }

    [Fact]
    public async Task A_reader_waiting_on_an_empty_mailbox_gets_the_next_offer()
    {
        var box = new SnapshotMailbox();
        var read = box.ReadAsync(CancellationToken.None).AsTask();
        Assert.False(read.IsCompleted);

        box.Offer(S(5));

        Assert.Equal(5, (await read.WaitAsync(TimeSpan.FromSeconds(5))).Snapshot!.Seq);
    }

    [Fact]
    public async Task Offer_does_not_run_the_readers_continuation_on_the_publishers_thread()
    {
        var box = new SnapshotMailbox();
        var publisher = Environment.CurrentManagedThreadId;
        var readerThread = new TaskCompletionSource<int>();
        _ = Task.Run(async () =>
        {
            await box.ReadAsync(CancellationToken.None);
            readerThread.SetResult(Environment.CurrentManagedThreadId);
            Thread.Sleep(200); // A reader that is slow after it wakes must not hold the publisher.
        });
        await Task.Delay(100);

        var watch = System.Diagnostics.Stopwatch.StartNew();
        box.Offer(S(1));
        watch.Stop();

        Assert.True(watch.Elapsed < TimeSpan.FromMilliseconds(100));
        Assert.NotEqual(publisher, await readerThread.Task.WaitAsync(TimeSpan.FromSeconds(5)));
    }

    [Fact]
    public async Task A_replaced_slew_teleport_or_session_change_is_not_lost()
    {
        var box = new SnapshotMailbox();
        box.Offer(S(1, ev: TelemetryEvent.Slew));
        box.Offer(S(2));
        box.Offer(S(3, ev: TelemetryEvent.Teleport));
        box.Offer(S(4));

        var delivered = await Read(box);

        Assert.Equal(4, delivered.Seq);
        Assert.Equal(TelemetryEvent.Teleport, delivered.Event);
    }

    [Fact]
    public async Task A_session_change_outranks_a_later_slew_and_a_later_event_of_the_same_rank_is_kept()
    {
        var box = new SnapshotMailbox();
        box.Offer(S(1, ev: TelemetryEvent.SessionChange));
        box.Offer(S(2, ev: TelemetryEvent.Slew));
        Assert.Equal(TelemetryEvent.SessionChange, (await Read(box)).Event);

        box.Offer(S(3, ev: TelemetryEvent.Slew));
        box.Offer(S(4, ev: TelemetryEvent.Slew));
        Assert.Equal(TelemetryEvent.Slew, (await Read(box)).Event);
    }

    [Fact]
    public async Task An_event_does_not_carry_over_into_another_session()
    {
        var box = new SnapshotMailbox();
        box.Offer(S(9, "sess_a", TelemetryEvent.Slew));
        box.Offer(S(0, "sess_b"));

        var delivered = await Read(box);

        Assert.Equal("sess_b", delivered.SessionId);
        Assert.Null(delivered.Event);
    }

    [Fact]
    public async Task The_full_flag_survives_replacement_and_the_snapshot_keeps_its_own_values()
    {
        var box = new SnapshotMailbox();
        box.Offer(S(1, full: true));
        box.Offer(S(2, state: SimState.Paused));

        var delivered = await Read(box);

        Assert.True(delivered.Full);
        Assert.Equal(2, delivered.Seq);
        Assert.Equal(SimState.Paused, delivered.State);
        Assert.Equal(DateTimeOffset.UnixEpoch.AddSeconds(2), delivered.BridgeTime);
    }

    [Fact]
    public async Task An_older_or_repeated_snapshot_never_replaces_a_newer_one_but_can_set_full()
    {
        var box = new SnapshotMailbox();
        box.Offer(S(5));
        box.Offer(S(3));
        box.Offer(S(5, full: true));

        var delivered = await Read(box);

        Assert.Equal(5, delivered.Seq);
        Assert.True(delivered.Full);
    }

    [Fact]
    public async Task Closing_drops_the_pending_snapshot_and_ends_reads()
    {
        var box = new SnapshotMailbox();
        box.Offer(S(1));

        box.Close(MailboxClosure.DeviceRevoked);
        box.Offer(S(2));

        var read = await box.ReadAsync(CancellationToken.None);
        Assert.Null(read.Snapshot);
        Assert.Equal(MailboxClosure.DeviceRevoked, read.Closed);
        Assert.True(box.IsClosed);
    }

    [Fact]
    public async Task Closing_wakes_a_waiting_reader_and_the_first_reason_wins()
    {
        var box = new SnapshotMailbox();
        var read = box.ReadAsync(CancellationToken.None).AsTask();

        box.Close(MailboxClosure.DeviceRevoked);
        box.Close(MailboxClosure.Disposed);

        Assert.Equal(MailboxClosure.DeviceRevoked, (await read.WaitAsync(TimeSpan.FromSeconds(5))).Closed);
    }

    [Fact]
    public async Task Cancelling_a_read_throws_and_loses_nothing()
    {
        var box = new SnapshotMailbox();
        using var cts = new CancellationTokenSource();
        var read = box.ReadAsync(cts.Token).AsTask();
        await cts.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => read);

        box.Offer(S(1));

        Assert.Equal(1, (await Read(box)).Seq);
    }

    [Fact]
    public async Task A_stopped_client_costs_one_snapshot_of_memory_however_long_it_stalls()
    {
        var box = new SnapshotMailbox();
        for (var seq = 0; seq < 200_000; seq++) box.Offer(S(seq));

        Assert.Equal(199_999, box.Replaced);
        Assert.Equal(199_999, (await Read(box)).Seq);
    }
}

public class TelemetryClientFeedTests
{
    private readonly ManualTimeProvider _clock = new();

    [Fact]
    public async Task A_new_feed_starts_from_the_hubs_latest_snapshot_as_a_full_one()
    {
        var hub = new TelemetryHub(_clock);
        var sim = new FakeSimulatorSource(_clock);
        hub.Publish(sim.Tick());
        hub.Publish(sim.Tick());

        using var feed = new TelemetryClientFeed(hub, null);

        var first = (await feed.Mailbox.ReadAsync(CancellationToken.None)).Snapshot!;
        Assert.Equal(1, first.Seq);
        Assert.True(first.Full);
    }

    [Fact]
    public void A_feed_on_an_empty_hub_has_nothing_to_read_yet()
    {
        using var feed = new TelemetryClientFeed(new TelemetryHub(_clock), null);

        Assert.False(feed.Mailbox.ReadAsync(CancellationToken.None).IsCompleted);
    }

    [Fact]
    public async Task Publishing_never_waits_for_a_feed_nobody_reads()
    {
        var hub = new TelemetryHub(_clock);
        var sim = new FakeSimulatorSource(_clock);
        using var stopped = new TelemetryClientFeed(hub, null);
        using var other = new TelemetryClientFeed(hub, null);

        var watch = System.Diagnostics.Stopwatch.StartNew();
        for (var i = 0; i < 20_000; i++) hub.Publish(sim.Tick());
        watch.Stop();

        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(5));
        Assert.Equal(19_999, (await other.Mailbox.ReadAsync(CancellationToken.None)).Snapshot!.Seq);
    }

    [Fact]
    public async Task Revoking_a_device_closes_its_feed_and_clears_what_it_held()
    {
        var pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), _clock);
        var credential = PairingTestFlow.Pair(pairing);
        var hub = new TelemetryHub(_clock, revocations: pairing);
        var sim = new FakeSimulatorSource(_clock);
        hub.Publish(sim.Tick());
        using var feed = new TelemetryClientFeed(hub, credential.DeviceId);
        hub.Publish(sim.Tick());

        pairing.Revoke(credential.DeviceId);
        hub.Publish(sim.Tick());

        var read = await feed.Mailbox.ReadAsync(CancellationToken.None);
        Assert.Null(read.Snapshot);
        Assert.Equal(MailboxClosure.DeviceRevoked, read.Closed);
    }

    [Fact]
    public async Task A_feed_for_a_device_that_is_already_revoked_is_closed_at_once()
    {
        var pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), _clock);
        var credential = PairingTestFlow.Pair(pairing);
        var hub = new TelemetryHub(_clock, revocations: pairing);
        pairing.Revoke(credential.DeviceId);
        hub.Publish(new FakeSimulatorSource(_clock).Tick());

        using var feed = new TelemetryClientFeed(hub, credential.DeviceId);

        Assert.Equal(MailboxClosure.DeviceRevoked, (await feed.Mailbox.ReadAsync(CancellationToken.None)).Closed);
    }

    [Fact]
    public async Task Disposing_a_feed_stops_its_subscription()
    {
        var hub = new TelemetryHub(_clock);
        var sim = new FakeSimulatorSource(_clock);
        var feed = new TelemetryClientFeed(hub, null);
        feed.Dispose();

        hub.Publish(sim.Tick());

        Assert.Equal(MailboxClosure.Disposed, (await feed.Mailbox.ReadAsync(CancellationToken.None)).Closed);
    }
}
