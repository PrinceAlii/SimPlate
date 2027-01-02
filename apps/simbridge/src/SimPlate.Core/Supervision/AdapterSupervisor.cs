using SimPlate.Adapter.Protocol;

namespace SimPlate.Core.Supervision;

/// <summary>Restart delays for a failing adapter: exponential from <see cref="Initial"/> up to <see cref="Max"/>.</summary>
public sealed record BackoffPolicy
{
    public TimeSpan Initial { get; init; } = TimeSpan.FromMilliseconds(500);

    public TimeSpan Max { get; init; } = TimeSpan.FromSeconds(30);

    public double Factor { get; init; } = 2;

    /// <summary>An adapter that stayed connected at least this long counts as healthy, so the next failure starts again at <see cref="Initial"/>.</summary>
    public TimeSpan StableAfter { get; init; } = TimeSpan.FromSeconds(30);

    /// <summary>The delay before restart number <paramref name="consecutiveFailures"/> (1 for the first).</summary>
    public TimeSpan DelayFor(int consecutiveFailures)
    {
        if (consecutiveFailures < 1) return TimeSpan.Zero;
        var ms = Initial.TotalMilliseconds * Math.Pow(Factor, consecutiveFailures - 1);
        return double.IsFinite(ms) && ms < Max.TotalMilliseconds ? TimeSpan.FromMilliseconds(ms) : Max;
    }
}

public sealed record SupervisorOptions
{
    public BackoffPolicy Backoff { get; init; } = new();

    /// <summary>How long a started adapter has to connect and send hello.</summary>
    public TimeSpan HelloTimeout { get; init; } = TimeSpan.FromSeconds(5);

    /// <summary>The longest silence (no message at all) before the adapter is treated as hung and restarted. Adapters heartbeat every second.</summary>
    public TimeSpan HeartbeatTimeout { get; init; } = TimeSpan.FromSeconds(5);

    /// <summary>How long a shutdown request gets before the process is killed.</summary>
    public TimeSpan ShutdownGrace { get; init; } = TimeSpan.FromSeconds(3);
}

public enum SupervisorState { Stopped, Starting, Running, Backoff }

public enum AdapterStopReason
{
    /// <summary>The process did not start or did not connect.</summary>
    LaunchFailed,
    HelloTimeout,
    HeartbeatTimeout,
    /// <summary>A malformed frame, unknown message, or a contract violation.</summary>
    ProtocolError,
    /// <summary>Core refused a telemetry document, for example a sequence that did not increase.</summary>
    Rejected,
    /// <summary>The process exited or closed the pipe.</summary>
    Exited,
    /// <summary>Core stopped the adapter on purpose.</summary>
    Shutdown,
    /// <summary>An unexpected fault in Core's handling.</summary>
    Error,
}

public sealed record AdapterStop(AdapterStopReason Reason, int? ExitCode = null);

public sealed record SupervisorStatus(
    SupervisorState State,
    int ConsecutiveFailures,
    int Restarts,
    TimeSpan? RestartIn,
    AdapterStop? LastStop);

/// <summary>
/// What the supervisor reports. Calls arrive from the supervisor's loop, never concurrently. An exception from a call is
/// contained, so a fault in a sink cannot end supervision. A sink that throws from <see cref="OnTelemetry"/> counts as accepting.
/// </summary>
public interface IAdapterEvents
{
    void OnAdapterStarted(Hello hello);

    /// <summary>Return false to refuse the document. The adapter is then restarted.</summary>
    bool OnTelemetry(TelemetrySnapshot snapshot);

    void OnAdapterFault(AdapterFault fault);

    /// <summary>The adapter is no longer available. The bridge reports telemetry as disconnected from here until the next start.</summary>
    void OnAdapterStopped(AdapterStop stop);
}

/// <summary>
/// Starts the adapter, reads its messages, and restarts it with backoff when it exits, hangs or misbehaves
/// (R3.2, design section 3). It has no dependency on pairing or the file service, so their state is
/// unaffected by an adapter fault.
/// </summary>
public sealed class AdapterSupervisor(IAdapterLauncher launcher, IAdapterEvents events, TimeProvider clock, SupervisorOptions? options = null)
{
    private static readonly TimeSpan ExitCodeWait = TimeSpan.FromMilliseconds(500);

    private readonly SupervisorOptions _options = options ?? new SupervisorOptions();
    private readonly object _gate = new();

    private SupervisorState _state = SupervisorState.Stopped;
    private int _failures;
    private int _restarts;
    private TimeSpan? _restartIn;
    private AdapterStop? _lastStop;
    private AdapterChannel? _channel;

    public SupervisorStatus Status
    {
        get
        {
            lock (_gate) return new SupervisorStatus(_state, _failures, _restarts, _restartIn, _lastStop);
        }
    }

    /// <summary>Asks the running adapter for a full snapshot. Returns false when no adapter is connected.</summary>
    public async ValueTask<bool> RequestFullSnapshotAsync(CancellationToken ct = default)
    {
        AdapterChannel? channel;
        lock (_gate) channel = _state == SupervisorState.Running ? _channel : null;
        if (channel is null) return false;
        try
        {
            await channel.SendAsync(new RequestFull(), ct).ConfigureAwait(false);
            return true;
        }
        catch (Exception e) when (e is IOException or ObjectDisposedException)
        {
            return false;
        }
    }

    /// <summary>Runs until <paramref name="ct"/> is cancelled, then stops the adapter and returns normally.</summary>
    public async Task RunAsync(CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                SetState(SupervisorState.Starting);
                var stop = await RunOnceAsync(ct).ConfigureAwait(false);
                lock (_gate)
                {
                    _lastStop = stop.Stop;
                    _failures = stop.Stable ? 1 : _failures + 1;
                    _restarts++;
                }
                Contain(() => events.OnAdapterStopped(stop.Stop));
                if (ct.IsCancellationRequested) break;

                var delay = _options.Backoff.DelayFor(_failures);
                lock (_gate)
                {
                    _state = SupervisorState.Backoff;
                    _restartIn = delay;
                }
                try
                {
                    await Task.Delay(delay, clock, ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }
        finally
        {
            lock (_gate)
            {
                _state = SupervisorState.Stopped;
                _restartIn = null;
                _channel = null;
            }
        }
    }

    private readonly record struct Outcome(AdapterStop Stop, bool Stable);

    private async Task<Outcome> RunOnceAsync(CancellationToken ct)
    {
        IAdapterInstance? instance = null;
        try
        {
            try
            {
                instance = await launcher.StartAsync(ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                return new Outcome(new AdapterStop(AdapterStopReason.Shutdown), false);
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                return new Outcome(new AdapterStop(AdapterStopReason.LaunchFailed), false);
            }

            return await RunSessionAsync(instance, ct).ConfigureAwait(false);
        }
        finally
        {
            lock (_gate) _channel = null;
            if (instance is not null) await StopInstanceAsync(instance).ConfigureAwait(false);
        }
    }

    private async Task<Outcome> RunSessionAsync(IAdapterInstance instance, CancellationToken ct)
    {
        await using var channel = new AdapterChannel(instance.Channel, AdapterDirection.AdapterToCore);
        using var sessionCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        // A process that exits must end the read even if the pipe stays open.
        _ = instance.Exited.ContinueWith(_ => CancelQuietly(sessionCts), TaskScheduler.Default);

        long runningSince = 0;
        var running = false;
        try
        {
            var first = await ReceiveAsync(channel, _options.HelloTimeout, sessionCts.Token).ConfigureAwait(false);
            if (first is not Hello hello) throw new ProtocolException(ProtocolFailure.InvalidMessage, "first message is not hello");
            lock (_gate)
            {
                _channel = channel;
                _state = SupervisorState.Running;
                _restartIn = null;
            }
            running = true;
            runningSince = clock.GetTimestamp();
            Contain(() => events.OnAdapterStarted(hello));

            while (true)
            {
                var message = await ReceiveAsync(channel, _options.HeartbeatTimeout, sessionCts.Token).ConfigureAwait(false);
                switch (message)
                {
                    case null:
                        return await FinishAsync(AdapterStopReason.Exited);
                    case Heartbeat:
                        break;
                    case TelemetryMessage t:
                        if (!ContainTelemetry(t.Snapshot)) return await FinishAsync(AdapterStopReason.Rejected);
                        break;
                    case AdapterFault f:
                        Contain(() => events.OnAdapterFault(f));
                        break;
                    default:
                        throw new ProtocolException(ProtocolFailure.InvalidMessage, "unexpected message after hello");
                }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            await AskToStopAsync(channel, instance).ConfigureAwait(false);
            return await FinishAsync(AdapterStopReason.Shutdown);
        }
        catch (OperationCanceledException)
        {
            return await FinishAsync(AdapterStopReason.Exited);
        }
        catch (TimeoutException)
        {
            return await FinishAsync(running ? AdapterStopReason.HeartbeatTimeout : AdapterStopReason.HelloTimeout);
        }
        catch (ProtocolException)
        {
            return await FinishAsync(AdapterStopReason.ProtocolError);
        }
        catch (IOException)
        {
            return await FinishAsync(AdapterStopReason.Exited);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return await FinishAsync(AdapterStopReason.Error);
        }

        async Task<Outcome> FinishAsync(AdapterStopReason reason)
        {
            var stable = running && clock.GetElapsedTime(runningSince) >= _options.Backoff.StableAfter;
            if (reason == AdapterStopReason.Exited && !instance.Exited.IsCompleted)
            {
                // The pipe closes a moment before the process is reported as gone. Give the exit code time to arrive.
                try
                {
                    await instance.Exited.WaitAsync(ExitCodeWait, clock, ct).ConfigureAwait(false);
                }
                catch (Exception e) when (e is TimeoutException or OperationCanceledException)
                {
                    // Report the stop without a code.
                }
            }
            var code = instance.Exited.IsCompletedSuccessfully ? instance.Exited.Result : (int?)null;
            return new Outcome(new AdapterStop(reason, code), stable);
        }
    }

    private async Task<AdapterMessage?> ReceiveAsync(AdapterChannel channel, TimeSpan timeout, CancellationToken ct)
    {
        using var timeoutCts = new CancellationTokenSource(timeout, clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeoutCts.Token);
        try
        {
            return await channel.ReceiveAsync(linked.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (timeoutCts.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            throw new TimeoutException();
        }
    }

    /// <summary>Core is shutting down: ask the adapter to exit and give it the grace period.</summary>
    private async Task AskToStopAsync(AdapterChannel channel, IAdapterInstance instance)
    {
        if (instance.Exited.IsCompleted) return;
        try
        {
            using var grace = new CancellationTokenSource(_options.ShutdownGrace, clock);
            await channel.SendAsync(new Shutdown(), grace.Token).ConfigureAwait(false);
            await instance.Exited.WaitAsync(_options.ShutdownGrace, clock).ConfigureAwait(false);
        }
        catch (Exception e) when (e is TimeoutException or OperationCanceledException or IOException or ObjectDisposedException)
        {
            // StopInstanceAsync kills what is left.
        }
    }

    private static async Task StopInstanceAsync(IAdapterInstance instance)
    {
        try
        {
            if (!instance.Exited.IsCompleted) instance.Kill();
        }
        finally
        {
            await instance.DisposeAsync().ConfigureAwait(false);
        }
    }

    /// <summary>
    /// Runs a call into the event sink. A sink fault (a client that dropped its socket, a broken observer) is
    /// the sink's problem: it must not end the supervisor loop or restart a healthy adapter.
    /// </summary>
    private static void Contain(Action call)
    {
        try
        {
            call();
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            // Contained on purpose.
        }
    }

    /// <summary>Delivers a document. A refusal (false) is honored. A sink that throws counts as accepting, so the adapter keeps running.</summary>
    private bool ContainTelemetry(TelemetrySnapshot snapshot)
    {
        try
        {
            return events.OnTelemetry(snapshot);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return true;
        }
    }

    private void SetState(SupervisorState state)
    {
        lock (_gate)
        {
            _state = state;
            if (state != SupervisorState.Backoff) _restartIn = null;
        }
    }

    private static void CancelQuietly(CancellationTokenSource cts)
    {
        try
        {
            cts.Cancel();
        }
        catch (ObjectDisposedException)
        {
            // The session already ended.
        }
    }
}
