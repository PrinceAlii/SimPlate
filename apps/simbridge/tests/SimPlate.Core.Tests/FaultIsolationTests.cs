using SimPlate.Adapter.Protocol;
using SimPlate.Core.Pairing;
using SimPlate.Core.Supervision;
using SimPlate.Core.Telemetry;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// Security review H1: a subscriber or sink that throws must not end telemetry or adapter supervision.
public class HubFaultIsolationTests
{
    private readonly ManualTimeProvider _clock = new();
    private readonly TelemetryHub _hub;
    private readonly FakeSimulatorSource _sim;

    public HubFaultIsolationTests()
    {
        _hub = new TelemetryHub(_clock);
        _sim = new FakeSimulatorSource(_clock);
    }

    [Fact]
    public void A_throwing_subscriber_does_not_stop_the_ones_after_it_or_the_publisher()
    {
        var seen = new List<long>();
        using var bad = _hub.Subscribe(_ => throw new ObjectDisposedException("client"));
        using var good = _hub.Subscribe(s => seen.Add(s.Seq));

        Assert.True(_hub.Publish(_sim.Tick()));
        Assert.True(_hub.Publish(_sim.Tick()));

        Assert.Equal([0L, 1], seen);
        Assert.Equal(1, _hub.Latest!.Seq);
    }

    [Fact]
    public void A_throwing_subscriber_does_not_break_the_disconnected_snapshot()
    {
        var states = new List<SimState>();
        using var bad = _hub.Subscribe(_ => throw new IOException("socket closed"));
        using var good = _hub.Subscribe(s => states.Add(s.State));
        _hub.Publish(_sim.Tick());

        _hub.AdapterDown();

        Assert.Equal(SimState.Disconnected, states[^1]);
    }
}

public class SupervisorFaultIsolationTests : IAsyncLifetime
{
    private sealed class Sink : IAdapterEvents
    {
        private readonly object _gate = new();
        private int _telemetry;
        private int _stops;

        public Func<int, bool> ThrowOnTelemetry { get; set; } = _ => false;

        public bool ThrowOnStopped { get; set; }

        public int Telemetry
        {
            get
            {
                lock (_gate) return _telemetry;
            }
        }

        public int Stops
        {
            get
            {
                lock (_gate) return _stops;
            }
        }

        public void OnAdapterStarted(Hello hello)
        {
        }

        public bool OnTelemetry(TelemetrySnapshot snapshot)
        {
            int n;
            lock (_gate) n = ++_telemetry;
            if (ThrowOnTelemetry(n)) throw new InvalidOperationException("sink fault");
            return true;
        }

        public void OnAdapterFault(AdapterFault fault)
        {
        }

        public void OnAdapterStopped(AdapterStop stop)
        {
            lock (_gate) _stops++;
            if (ThrowOnStopped) throw new InvalidOperationException("sink fault");
        }
    }

    private readonly ManualTimeProvider _clock = new();
    private readonly ScriptedAdapterLauncher _launcher;
    private readonly CancellationTokenSource _cts = new();
    private Task _run = Task.CompletedTask;

    public SupervisorFaultIsolationTests() => _launcher = new ScriptedAdapterLauncher(_clock);

    public Task InitializeAsync() => Task.CompletedTask;

    public async Task DisposeAsync()
    {
        await _cts.CancelAsync();
        await _launcher.DrainAsync(_clock, _run);
        _cts.Dispose();
    }

    private static Hello Hello() => new(AdapterMessageCodec.ProtocolVersion, "scripted", Simulator.Msfs2024);

    private async Task<ScriptedAdapter> RunningAdapterAsync(AdapterSupervisor supervisor, int count)
    {
        if (count == 1) _run = Task.Run(() => supervisor.RunAsync(_cts.Token));
        var adapter = await _launcher.WaitForStartAsync(count);
        await adapter.Adapter.SendAsync(Hello());
        await Wait.UntilAsync(() => supervisor.Status.State == SupervisorState.Running, "running");
        return adapter;
    }

    [Fact]
    public async Task A_subscriber_that_throws_does_not_end_supervision_when_the_adapter_stops()
    {
        var hub = new TelemetryHub(_clock);
        hub.Subscribe(_ => throw new ObjectDisposedException("client"));
        var observer = new Sink();
        var supervisor = new AdapterSupervisor(_launcher, new HubAdapterEvents(hub, observer), _clock);
        var sim = new FakeSimulatorSource(_clock);

        var first = await RunningAdapterAsync(supervisor, 1);
        await first.Adapter.SendAsync(new TelemetryMessage(sim.Tick()));
        await Wait.UntilAsync(() => observer.Telemetry == 1, "telemetry");
        first.Exit(1);

        await Wait.UntilAsync(() => supervisor.Status.State == SupervisorState.Backoff, "backoff");
        Assert.False(_run.IsCompleted);
        Assert.Equal(1, observer.Stops);
        await Wait.UntilAsync(() => _clock.ActiveTimers >= 1, "restart timer");
        _clock.Advance(TimeSpan.FromSeconds(1));
        await _launcher.WaitForStartAsync(2);
    }

    [Fact]
    public async Task A_sink_that_throws_when_the_adapter_stops_does_not_end_supervision()
    {
        var sink = new Sink { ThrowOnStopped = true };
        var supervisor = new AdapterSupervisor(_launcher, sink, _clock);

        var first = await RunningAdapterAsync(supervisor, 1);
        first.Exit(1);

        await Wait.UntilAsync(() => supervisor.Status.State == SupervisorState.Backoff, "backoff");
        Assert.False(_run.IsCompleted);
        await Wait.UntilAsync(() => _clock.ActiveTimers >= 1, "restart timer");
        _clock.Advance(TimeSpan.FromSeconds(1));
        await _launcher.WaitForStartAsync(2);
    }

    [Fact]
    public async Task A_sink_that_throws_on_telemetry_does_not_restart_the_adapter_or_drop_the_next_document()
    {
        var sink = new Sink { ThrowOnTelemetry = n => n == 1 };
        var supervisor = new AdapterSupervisor(_launcher, sink, _clock);
        var sim = new FakeSimulatorSource(_clock);

        var adapter = await RunningAdapterAsync(supervisor, 1);
        await adapter.Adapter.SendAsync(new TelemetryMessage(sim.Tick()));
        await adapter.Adapter.SendAsync(new TelemetryMessage(sim.Tick()));

        await Wait.UntilAsync(() => sink.Telemetry == 2, "both documents reach the sink");
        Assert.Equal(SupervisorState.Running, supervisor.Status.State);
        Assert.Single(_launcher.Started);
        Assert.Equal(0, sink.Stops);
    }
}

public class RevocationHandlerIsolationTests
{
    private const string Fingerprint = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    [Fact]
    public void A_throwing_revocation_handler_does_not_skip_the_handlers_after_it()
    {
        var clock = new ManualTimeProvider();
        var service = new PairingService(Fingerprint, new InMemoryPairingStore(), clock);
        var issued = PairingTestFlow.Pair(service);
        var closed = new List<string>();
        service.DeviceRevoked += _ => throw new ObjectDisposedException("socket");
        service.DeviceRevoked += closed.Add;

        Assert.True(service.Revoke(issued.DeviceId));

        Assert.Equal([issued.DeviceId], closed);
    }
}
