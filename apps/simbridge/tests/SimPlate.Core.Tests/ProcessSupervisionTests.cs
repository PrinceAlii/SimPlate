using System.Diagnostics;
using SimPlate.Adapter.Protocol;
using SimPlate.Core.Supervision;
using SimPlate.Core.Telemetry;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// The supervisor against a real child process that speaks the protocol over a real named pipe.
// Real time, with short limits, so each test takes about a second.
public class ProcessSupervisionTests
{
    private static readonly string FakeAdapterDll = Path.Combine(AppContext.BaseDirectory, "SimPlate.FakeAdapter.dll");

    private static readonly SupervisorOptions FastOptions = new()
    {
        Backoff = new BackoffPolicy { Initial = TimeSpan.FromMilliseconds(50), Max = TimeSpan.FromMilliseconds(200), StableAfter = TimeSpan.FromSeconds(30) },
        HelloTimeout = TimeSpan.FromSeconds(10),
        HeartbeatTimeout = TimeSpan.FromSeconds(8),
        ShutdownGrace = TimeSpan.FromSeconds(5),
    };

    // A loaded machine can starve the child process for a moment, so only the hang test uses a short timeout.
    private static readonly SupervisorOptions HangOptions = FastOptions with { HeartbeatTimeout = TimeSpan.FromMilliseconds(1500) };

    private sealed class Events : IAdapterEvents
    {
        private readonly object _gate = new();
        private readonly List<string> _sessions = [];
        private readonly List<AdapterStop> _stops = [];
        private int _started;

        public int Started
        {
            get
            {
                lock (_gate) return _started;
            }
        }

        public IReadOnlyList<string> Sessions
        {
            get
            {
                lock (_gate) return [.. _sessions];
            }
        }

        public IReadOnlyList<AdapterStop> Stops
        {
            get
            {
                lock (_gate) return [.. _stops];
            }
        }

        public void OnAdapterStarted(Hello hello)
        {
            lock (_gate) _started++;
        }

        public bool OnTelemetry(TelemetrySnapshot snapshot)
        {
            lock (_gate)
            {
                if (!_sessions.Contains(snapshot.SessionId)) _sessions.Add(snapshot.SessionId);
            }
            return true;
        }

        public void OnAdapterFault(AdapterFault fault)
        {
        }

        public void OnAdapterStopped(AdapterStop stop)
        {
            lock (_gate) _stops.Add(stop);
        }
    }

    /// <summary>The <c>dotnet</c> that runs the tests, which also runs the fake adapter.</summary>
    private static readonly string Dotnet = FindDotnet();

    private static string FindDotnet()
    {
        var current = Environment.ProcessPath;
        if (current is not null && Path.GetFileNameWithoutExtension(current) == "dotnet") return current;
        var fromSdk = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH");
        return !string.IsNullOrEmpty(fromSdk) && File.Exists(fromSdk) ? fromSdk : "dotnet";
    }

    private static ProcessAdapterLauncher Launcher(params string[] extra) =>
        new(new ProcessAdapterOptions(Dotnet, [FakeAdapterDll, .. extra]), TimeProvider.System);

    private static async Task StopAsync(CancellationTokenSource cts, Task run)
    {
        await cts.CancelAsync();
        await run.WaitAsync(TimeSpan.FromSeconds(20));
    }

    [Fact]
    public void The_fake_adapter_is_built_next_to_the_tests()
    {
        Assert.True(File.Exists(FakeAdapterDll), FakeAdapterDll);
    }

    [Fact]
    public async Task Streams_telemetry_from_a_real_adapter_process_into_the_hub_and_stops_it_on_request()
    {
        var hub = new TelemetryHub(TimeProvider.System);
        var events = new Events();
        var supervisor = new AdapterSupervisor(Launcher(), new HubAdapterEvents(hub, events), TimeProvider.System, FastOptions);
        using var cts = new CancellationTokenSource();
        var run = Task.Run(() => supervisor.RunAsync(cts.Token));

        await Wait.UntilAsync(() => hub.Latest is { State: SimState.Live, Seq: > 5 }, "live telemetry");
        Assert.Equal(SupervisorState.Running, supervisor.Status.State);
        Assert.True(await supervisor.RequestFullSnapshotAsync());
        await Wait.UntilAsync(() => hub.Latest is { Full: true }, "full snapshot after request");

        await StopAsync(cts, run);
        Assert.Equal(SupervisorState.Stopped, supervisor.Status.State);
        Assert.Equal(AdapterStopReason.Shutdown, events.Stops[^1].Reason);
        Assert.Equal(0, events.Stops[^1].ExitCode);
        Assert.Equal(SimState.Disconnected, hub.Latest!.State);
    }

    [Fact]
    public async Task Restarts_an_adapter_that_crashes_and_reports_a_new_session_each_time()
    {
        var hub = new TelemetryHub(TimeProvider.System);
        var events = new Events();
        var supervisor = new AdapterSupervisor(Launcher("--crash-after", "3", "--interval-ms", "10"), new HubAdapterEvents(hub, events), TimeProvider.System, FastOptions);
        using var cts = new CancellationTokenSource();
        var run = Task.Run(() => supervisor.RunAsync(cts.Token));

        await Wait.UntilAsync(() => events.Sessions.Count >= 3, "three adapter runs");
        Assert.True(supervisor.Status.Restarts >= 2);
        Assert.All(events.Stops.Take(2), s =>
        {
            Assert.Equal(AdapterStopReason.Exited, s.Reason);
            Assert.Equal(3, s.ExitCode);
        });
        Assert.Equal(events.Sessions.Count, events.Sessions.Distinct().Count());
        Assert.Equal(0, hub.Dropped);

        await StopAsync(cts, run);
    }

    [Fact]
    public async Task An_adapter_that_sends_a_bad_frame_is_cut_off_and_started_again()
    {
        var events = new Events();
        var supervisor = new AdapterSupervisor(Launcher("--bad-frame"), new HubAdapterEvents(new TelemetryHub(TimeProvider.System), events), TimeProvider.System, FastOptions);
        using var cts = new CancellationTokenSource();
        var run = Task.Run(() => supervisor.RunAsync(cts.Token));

        await Wait.UntilAsync(() => events.Stops.Count >= 2, "two stops");
        Assert.All(events.Stops, s => Assert.Equal(AdapterStopReason.ProtocolError, s.Reason));
        Assert.Equal(0, events.Started);
        await StopAsync(cts, run);
    }

    [Fact]
    public async Task A_hung_adapter_process_is_killed_by_the_heartbeat_timeout()
    {
        var events = new Events();
        var supervisor = new AdapterSupervisor(Launcher("--hang-after", "2", "--interval-ms", "10"), new HubAdapterEvents(new TelemetryHub(TimeProvider.System), events), TimeProvider.System, HangOptions);
        using var cts = new CancellationTokenSource();
        var run = Task.Run(() => supervisor.RunAsync(cts.Token));

        await Wait.UntilAsync(() => events.Stops.Count >= 1, "a stop");
        Assert.Equal(AdapterStopReason.HeartbeatTimeout, events.Stops[0].Reason);
        await Wait.UntilAsync(() => events.Started >= 2, "restart");
        await StopAsync(cts, run);
    }

    [Fact]
    public async Task A_missing_executable_is_a_launch_failure_with_backoff()
    {
        var events = new Events();
        var launcher = new ProcessAdapterLauncher(new ProcessAdapterOptions(Path.Combine(Path.GetTempPath(), "no-such-adapter-" + Guid.NewGuid().ToString("N")), []), TimeProvider.System);
        var supervisor = new AdapterSupervisor(launcher, new HubAdapterEvents(new TelemetryHub(TimeProvider.System), events), TimeProvider.System, FastOptions);
        using var cts = new CancellationTokenSource();
        var run = Task.Run(() => supervisor.RunAsync(cts.Token));

        await Wait.UntilAsync(() => events.Stops.Count >= 3, "three failures");
        Assert.All(events.Stops, s => Assert.Equal(AdapterStopReason.LaunchFailed, s.Reason));
        Assert.True(supervisor.Status.ConsecutiveFailures >= 3);
        await StopAsync(cts, run);
    }

    [Fact]
    public async Task A_process_that_exits_before_connecting_is_a_launch_failure_without_waiting_for_the_timeout()
    {
        // "dotnet --version" ignores the pipe argument, prints, and exits.
        var launcher = new ProcessAdapterLauncher(new ProcessAdapterOptions(Dotnet, ["--version"]) { ConnectTimeout = TimeSpan.FromSeconds(30) }, TimeProvider.System);
        var watch = Stopwatch.StartNew();
        await Assert.ThrowsAsync<AdapterLaunchException>(async () => await launcher.StartAsync(CancellationToken.None));
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(20), "the launcher waited for the connect timeout");
    }

    [Fact]
    public async Task A_process_that_never_connects_is_killed_at_the_connect_timeout()
    {
        var clock = new ManualTimeProvider();
        var launcher = new ProcessAdapterLauncher(new ProcessAdapterOptions(Dotnet, [FakeAdapterDll, "--never-connect"]) { ConnectTimeout = TimeSpan.FromSeconds(30) }, clock);
        var start = Task.Run(async () => await launcher.StartAsync(CancellationToken.None));
        await Wait.UntilAsync(() => clock.ActiveTimers >= 1, "connect timer");
        clock.Advance(TimeSpan.FromSeconds(30));
        await Assert.ThrowsAsync<AdapterLaunchException>(async () => await start.WaitAsync(TimeSpan.FromSeconds(20)));
    }

    [Fact]
    public async Task A_connected_process_stays_up_until_it_is_killed()
    {
        var launcher = Launcher("--no-hello");
        var instance = await launcher.StartAsync(CancellationToken.None).AsTask().WaitAsync(TimeSpan.FromSeconds(20));
        Assert.False(instance.Exited.IsCompleted);
        instance.Kill();
        await instance.Exited.WaitAsync(TimeSpan.FromSeconds(10));
        await instance.DisposeAsync();
    }
}
