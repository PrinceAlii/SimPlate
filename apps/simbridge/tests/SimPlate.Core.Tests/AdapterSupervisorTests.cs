using SimPlate.Adapter.Protocol;
using SimPlate.Core.Supervision;
using SimPlate.Core.Telemetry;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

public class BackoffPolicyTests
{
    [Fact]
    public void Doubles_from_the_initial_delay_up_to_the_cap()
    {
        var policy = new BackoffPolicy();
        var delays = Enumerable.Range(1, 9).Select(n => policy.DelayFor(n).TotalSeconds).ToArray();
        Assert.Equal([0.5, 1, 2, 4, 8, 16, 30, 30, 30], delays);
    }

    [Fact]
    public void Huge_failure_counts_stay_at_the_cap()
    {
        Assert.Equal(TimeSpan.FromSeconds(30), new BackoffPolicy().DelayFor(100_000));
    }

    [Fact]
    public void No_failures_means_no_delay() => Assert.Equal(TimeSpan.Zero, new BackoffPolicy().DelayFor(0));
}

public class AdapterSupervisorTests : IAsyncLifetime
{
    private sealed class RecordingEvents : IAdapterEvents
    {
        private readonly object _gate = new();
        public List<Hello> Started { get; } = [];
        public List<TelemetrySnapshot> Telemetry { get; } = [];
        public List<AdapterFault> Faults { get; } = [];
        public List<AdapterStop> Stops { get; } = [];
        public Func<TelemetrySnapshot, bool> Accept { get; set; } = _ => true;

        public void OnAdapterStarted(Hello hello)
        {
            lock (_gate) Started.Add(hello);
        }

        public bool OnTelemetry(TelemetrySnapshot snapshot)
        {
            lock (_gate) Telemetry.Add(snapshot);
            return Accept(snapshot);
        }

        public void OnAdapterFault(AdapterFault fault)
        {
            lock (_gate) Faults.Add(fault);
        }

        public void OnAdapterStopped(AdapterStop stop)
        {
            lock (_gate) Stops.Add(stop);
        }

        public T Read<T>(Func<T> read)
        {
            lock (_gate) return read();
        }
    }

    private readonly ManualTimeProvider _clock = new();
    private readonly RecordingEvents _events = new();
    private readonly ScriptedAdapterLauncher _launcher;
    private readonly AdapterSupervisor _supervisor;
    private readonly CancellationTokenSource _cts = new();
    private Task _run = Task.CompletedTask;

    public AdapterSupervisorTests()
    {
        _launcher = new ScriptedAdapterLauncher(_clock);
        _supervisor = new AdapterSupervisor(_launcher, _events, _clock);
    }

    public Task InitializeAsync() => Task.CompletedTask;

    public async Task DisposeAsync()
    {
        await _cts.CancelAsync();
        await _launcher.DrainAsync(_clock, _run);
        _cts.Dispose();
    }

    private void Start() => _run = Task.Run(() => _supervisor.RunAsync(_cts.Token));

    private static Hello Hello() => new(AdapterMessageCodec.ProtocolVersion, "scripted", Simulator.Msfs2024);

    private async Task<ScriptedAdapter> StartRunningAdapterAsync(int count = 1)
    {
        var adapter = await _launcher.WaitForStartAsync(count);
        await adapter.Adapter.SendAsync(Hello());
        await Wait.UntilAsync(() => _events.Read(() => _events.Started.Count) >= count, "hello");
        await WaitForTimersAsync(1); // the heartbeat timeout
        return adapter;
    }

    private Task WaitForTimersAsync(int count) =>
        Wait.UntilAsync(() => _clock.ActiveTimers >= count, "timers");

    private async Task WaitForBackoffAsync()
    {
        await Wait.UntilAsync(() => _supervisor.Status.State == SupervisorState.Backoff, "backoff");
        await WaitForTimersAsync(1); // the restart delay
    }

    [Fact]
    public async Task Starts_the_adapter_and_is_running_after_hello()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        Assert.Equal(SupervisorState.Running, _supervisor.Status.State);
        Assert.Equal("scripted", _events.Read(() => _events.Started[0].AdapterName));
        Assert.False(adapter.Killed);
    }

    [Fact]
    public async Task Forwards_telemetry_faults_and_ignores_heartbeats()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        var sim = new FakeSimulatorSource(_clock);
        await adapter.Adapter.SendAsync(new Heartbeat());
        await adapter.Adapter.SendAsync(new TelemetryMessage(sim.Tick()));
        await adapter.Adapter.SendAsync(new AdapterFault("simulator_disconnected", "retry"));
        await Wait.UntilAsync(() => _events.Read(() => _events.Telemetry.Count == 1 && _events.Faults.Count == 1), "messages");
        Assert.Equal("simulator_disconnected", _events.Read(() => _events.Faults[0].Code));
    }

    [Fact]
    public async Task Restarts_after_the_adapter_exits_following_the_backoff()
    {
        Start();
        var first = await StartRunningAdapterAsync();
        first.Exit(7);
        await WaitForBackoffAsync();

        var status = _supervisor.Status;
        Assert.Equal(1, status.ConsecutiveFailures);
        Assert.Equal(TimeSpan.FromMilliseconds(500), status.RestartIn);
        Assert.Equal(AdapterStopReason.Exited, status.LastStop!.Reason);
        Assert.Equal(7, status.LastStop.ExitCode);

        _clock.Advance(TimeSpan.FromMilliseconds(499));
        await Task.Delay(50);
        Assert.Single(_launcher.Started);

        _clock.Advance(TimeSpan.FromMilliseconds(1));
        var second = await _launcher.WaitForStartAsync(2);
        Assert.NotSame(first, second);
    }

    [Fact]
    public async Task Repeated_failures_back_off_exponentially_to_the_cap()
    {
        _launcher.FailLaunch = _ => true;
        Start();
        var expected = new[] { 0.5, 1, 2, 4, 8, 16, 30, 30 };
        foreach (var (seconds, index) in expected.Select((s, i) => (s, i)))
        {
            await Wait.UntilAsync(() => _launcher.Attempts.Count == index + 1, "attempt");
            await WaitForBackoffAsync();
            Assert.Equal(TimeSpan.FromSeconds(seconds), _supervisor.Status.RestartIn);
            _clock.Advance(TimeSpan.FromSeconds(seconds));
        }
        await Wait.UntilAsync(() => _launcher.Attempts.Count == expected.Length + 1, "last attempt");

        var attempts = _launcher.Attempts;
        var gaps = attempts.Zip(attempts.Skip(1), (a, b) => _clock.GetElapsedTime(a, b).TotalSeconds).ToArray();
        Assert.Equal(expected, gaps);
        Assert.All(_events.Read(() => _events.Stops), s => Assert.Equal(AdapterStopReason.LaunchFailed, s.Reason));
    }

    [Fact]
    public async Task A_long_healthy_run_resets_the_backoff()
    {
        Start();
        // Two quick failures grow the delay.
        for (var i = 1; i <= 2; i++)
        {
            var quick = await StartRunningAdapterAsync(i);
            quick.Exit(1);
            await WaitForBackoffAsync();
            _clock.Advance(_supervisor.Status.RestartIn!.Value);
        }
        Assert.Equal(2, _supervisor.Status.ConsecutiveFailures);

        var healthy = await StartRunningAdapterAsync(3);
        _clock.Advance(TimeSpan.FromSeconds(31));
        healthy.Exit(1);
        await WaitForBackoffAsync();
        Assert.Equal(1, _supervisor.Status.ConsecutiveFailures);
        Assert.Equal(TimeSpan.FromMilliseconds(500), _supervisor.Status.RestartIn);
    }

    [Fact]
    public async Task A_short_run_does_not_reset_the_backoff()
    {
        Start();
        var a = await StartRunningAdapterAsync(1);
        a.Exit(1);
        await WaitForBackoffAsync();
        _clock.Advance(TimeSpan.FromMilliseconds(500));
        var b = await StartRunningAdapterAsync(2);
        _clock.Advance(TimeSpan.FromSeconds(29));
        b.Exit(1);
        await Wait.UntilAsync(() => _supervisor.Status.State == SupervisorState.Backoff && _supervisor.Status.ConsecutiveFailures == 2, "second failure");
        Assert.Equal(TimeSpan.FromSeconds(1), _supervisor.Status.RestartIn);
    }

    [Fact]
    public async Task An_adapter_that_never_says_hello_is_killed_and_restarted()
    {
        Start();
        var silent = await _launcher.WaitForStartAsync(1);
        await WaitForTimersAsync(1);
        _clock.Advance(TimeSpan.FromSeconds(5));
        await WaitForBackoffAsync();
        Assert.Equal(AdapterStopReason.HelloTimeout, _supervisor.Status.LastStop!.Reason);
        Assert.True(silent.Killed);
    }

    [Fact]
    public async Task A_first_message_that_is_not_hello_is_a_protocol_error()
    {
        Start();
        var adapter = await _launcher.WaitForStartAsync(1);
        await adapter.Adapter.SendAsync(new Heartbeat());
        await WaitForBackoffAsync();
        Assert.Equal(AdapterStopReason.ProtocolError, _supervisor.Status.LastStop!.Reason);
        Assert.True(adapter.Killed);
    }

    [Fact]
    public async Task A_hung_adapter_is_killed_after_the_heartbeat_timeout()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        _clock.Advance(TimeSpan.FromSeconds(5));
        await WaitForBackoffAsync();
        Assert.Equal(AdapterStopReason.HeartbeatTimeout, _supervisor.Status.LastStop!.Reason);
        Assert.True(adapter.Killed);
        _clock.Advance(TimeSpan.FromMilliseconds(500));
        await _launcher.WaitForStartAsync(2);
    }

    [Fact]
    public async Task Any_message_keeps_the_adapter_alive_and_the_timeout_restarts_with_each_one()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        var sim = new FakeSimulatorSource(_clock);
        for (var i = 0; i < 6; i++)
        {
            await WaitForTimersAsync(1);
            _clock.Advance(TimeSpan.FromSeconds(4));
            await adapter.Adapter.SendAsync(i % 2 == 0 ? new Heartbeat() : new TelemetryMessage(sim.Tick()));
            await Task.Delay(20);
        }
        Assert.Equal(SupervisorState.Running, _supervisor.Status.State);
        Assert.Empty(_events.Read(() => _events.Stops));
    }

    [Fact]
    public async Task A_malformed_frame_ends_the_connection_and_restarts()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        await adapter.SendRawAsync([0, 0, 0, 3, (byte)'n', (byte)'o', (byte)'!']);
        await WaitForBackoffAsync();
        Assert.Equal(AdapterStopReason.ProtocolError, _supervisor.Status.LastStop!.Reason);
        Assert.True(adapter.Killed);
    }

    [Fact]
    public async Task A_telemetry_document_that_breaks_the_contract_ends_the_connection()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        var bad = """{"type":"telemetry","telemetry":{"schemaVersion":"1.0","sessionId":"s","seq":1}}""";
        var payload = System.Text.Encoding.UTF8.GetBytes(bad);
        var frame = new byte[4 + payload.Length];
        System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(frame, payload.Length);
        payload.CopyTo(frame, 4);
        await adapter.SendRawAsync(frame);
        await WaitForBackoffAsync();
        Assert.Equal(AdapterStopReason.ProtocolError, _supervisor.Status.LastStop!.Reason);
    }

    [Fact]
    public async Task A_hello_with_an_unknown_protocol_version_is_refused()
    {
        Start();
        var adapter = await _launcher.WaitForStartAsync(1);
        await adapter.Adapter.SendAsync(new Hello(2, "future", null));
        await WaitForBackoffAsync();
        Assert.Equal(AdapterStopReason.ProtocolError, _supervisor.Status.LastStop!.Reason);
    }

    [Fact]
    public async Task Telemetry_that_core_refuses_restarts_the_adapter()
    {
        _events.Accept = _ => false;
        Start();
        var adapter = await StartRunningAdapterAsync();
        await adapter.Adapter.SendAsync(new TelemetryMessage(new FakeSimulatorSource(_clock).Tick()));
        await WaitForBackoffAsync();
        Assert.Equal(AdapterStopReason.Rejected, _supervisor.Status.LastStop!.Reason);
    }

    [Fact]
    public async Task Asks_the_adapter_for_a_full_snapshot_only_while_it_runs()
    {
        Start();
        Assert.False(await _supervisor.RequestFullSnapshotAsync());
        var adapter = await StartRunningAdapterAsync();
        Assert.True(await _supervisor.RequestFullSnapshotAsync());
        Assert.IsType<RequestFull>(await adapter.Adapter.ReceiveAsync());

        adapter.Exit(0);
        await WaitForBackoffAsync();
        Assert.False(await _supervisor.RequestFullSnapshotAsync());
    }

    [Fact]
    public async Task Stopping_asks_the_adapter_to_shut_down_and_waits_for_it()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        await _cts.CancelAsync();
        Assert.IsType<Shutdown>(await adapter.Adapter.ReceiveAsync());
        adapter.Exit(0);
        await _run.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.False(adapter.Killed);
        Assert.Equal(SupervisorState.Stopped, _supervisor.Status.State);
        Assert.Equal(AdapterStopReason.Shutdown, _events.Read(() => _events.Stops[^1]).Reason);
    }

    [Fact]
    public async Task An_adapter_that_ignores_shutdown_is_killed_after_the_grace_period()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        await _cts.CancelAsync();
        Assert.IsType<Shutdown>(await adapter.Adapter.ReceiveAsync());
        await WaitForTimersAsync(2); // the grace timers
        _clock.Advance(TimeSpan.FromSeconds(3));
        await _run.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.True(adapter.Killed);
    }

    [Fact]
    public async Task Stopping_during_backoff_does_not_start_another_adapter()
    {
        Start();
        var adapter = await StartRunningAdapterAsync();
        adapter.Exit(1);
        await WaitForBackoffAsync();
        await _cts.CancelAsync();
        await _run.WaitAsync(TimeSpan.FromSeconds(5));
        _clock.Advance(TimeSpan.FromMinutes(1));
        Assert.Single(_launcher.Started);
        Assert.Equal(SupervisorState.Stopped, _supervisor.Status.State);
    }

    [Fact]
    public async Task With_the_hub_a_stopped_adapter_makes_telemetry_disconnected()
    {
        var hub = new TelemetryHub(_clock);
        var supervisor = new AdapterSupervisor(_launcher, new HubAdapterEvents(hub), _clock);
        using var cts = new CancellationTokenSource();
        var run = Task.Run(() => supervisor.RunAsync(cts.Token));

        var adapter = await _launcher.WaitForStartAsync(1);
        await adapter.Adapter.SendAsync(Hello());
        var sim = new FakeSimulatorSource(_clock);
        await adapter.Adapter.SendAsync(new TelemetryMessage(sim.Tick()));
        await Wait.UntilAsync(() => hub.Latest?.State == SimState.Live, "live");

        adapter.Exit(1);
        await Wait.UntilAsync(() => hub.Latest?.State == SimState.Disconnected, "disconnected");
        Assert.Equal(1, hub.Latest!.Seq);

        // The restarted adapter uses a new session id, as the protocol requires.
        _clock.Advance(TimeSpan.FromMilliseconds(500));
        var next = await _launcher.WaitForStartAsync(2);
        await next.Adapter.SendAsync(Hello());
        await next.Adapter.SendAsync(new TelemetryMessage(new FakeSimulatorSource(_clock, "sess_fake02").Tick()));
        await Wait.UntilAsync(() => hub.Latest?.State == SimState.Live && hub.Latest.SessionId == "sess_fake02", "live again");

        await cts.CancelAsync();
        await _launcher.DrainAsync(_clock, run);
    }
}
