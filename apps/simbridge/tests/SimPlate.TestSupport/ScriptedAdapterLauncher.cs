using System.IO.Pipes;
using SimPlate.Adapter.Protocol;
using SimPlate.Core.Supervision;

namespace SimPlate.TestSupport;

/// <summary>A connected pair of duplex streams, as a named pipe gives a server and its client.</summary>
public static class PipePair
{
    public static async Task<(Stream Server, Stream Client)> CreateAsync()
    {
        var name = "t-" + Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(6));
        var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
        var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        var accept = server.WaitForConnectionAsync();
        await client.ConnectAsync(5000);
        await accept;
        return (server, client);
    }
}

/// <summary>
/// An adapter the test drives by hand. <see cref="Adapter"/> is the adapter's end of the pipe. Calling
/// <see cref="Exit"/> closes it and completes <see cref="Exited"/>, as a process that ends would.
/// </summary>
public sealed class ScriptedAdapter : IAdapterInstance
{
    private readonly TaskCompletionSource<int> _exit = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Stream _adapterStream;

    public ScriptedAdapter(Stream coreSide, Stream adapterSide, long startedAt)
    {
        Channel = coreSide;
        _adapterStream = adapterSide;
        Adapter = new AdapterChannel(adapterSide, AdapterDirection.CoreToAdapter);
        StartedAt = startedAt;
    }

    /// <summary>Monotonic timestamp of the launch, from the launcher's clock.</summary>
    public long StartedAt { get; }

    public AdapterChannel Adapter { get; }

    public Stream Channel { get; }

    public Task<int> Exited => _exit.Task;

    public bool Killed { get; private set; }

    /// <summary>The adapter process ends. Its pipe closes and the exit code is reported.</summary>
    public void Exit(int code)
    {
        _adapterStream.Dispose();
        _exit.TrySetResult(code);
    }

    /// <summary>Writes bytes to Core as if the adapter sent them, including malformed ones.</summary>
    public async Task SendRawAsync(byte[] bytes)
    {
        await _adapterStream.WriteAsync(bytes);
        await _adapterStream.FlushAsync();
    }

    public void Kill()
    {
        Killed = true;
        Exit(-9);
    }

    public async ValueTask DisposeAsync()
    {
        _adapterStream.Dispose();
        await Channel.DisposeAsync();
        _exit.TrySetResult(-1);
    }
}

/// <summary>Hands out <see cref="ScriptedAdapter"/>s. <see cref="FailLaunch"/> makes a chosen attempt throw instead.</summary>
public sealed class ScriptedAdapterLauncher(TimeProvider clock) : IAdapterLauncher
{
    private readonly object _gate = new();
    private readonly List<ScriptedAdapter> _started = [];
    private readonly List<long> _attempts = [];

    /// <summary>Returns true to make the attempt with this zero-based index fail.</summary>
    public Func<int, bool>? FailLaunch { get; set; }

    /// <summary>Monotonic timestamp of every launch attempt, including failed ones.</summary>
    public IReadOnlyList<long> Attempts
    {
        get
        {
            lock (_gate) return [.. _attempts];
        }
    }

    public IReadOnlyList<ScriptedAdapter> Started
    {
        get
        {
            lock (_gate) return [.. _started];
        }
    }

    public async ValueTask<IAdapterInstance> StartAsync(CancellationToken ct)
    {
        int index;
        lock (_gate)
        {
            index = _attempts.Count;
            _attempts.Add(clock.GetTimestamp());
        }
        if (FailLaunch?.Invoke(index) == true) throw new AdapterLaunchException("scripted launch failure");
        var (server, client) = await PipePair.CreateAsync();
        var adapter = new ScriptedAdapter(server, client, clock.GetTimestamp());
        lock (_gate) _started.Add(adapter);
        return adapter;
    }

    /// <summary>
    /// Finishes a run after its token was cancelled: ends every adapter, including one started while stopping,
    /// and moves the clock so shutdown timers fire, until the run completes.
    /// </summary>
    public async Task DrainAsync(ManualTimeProvider manual, Task run)
    {
        var deadline = Environment.TickCount64 + 10_000;
        while (!run.IsCompleted)
        {
            if (Environment.TickCount64 > deadline) throw new TimeoutException("the supervisor did not stop");
            foreach (var a in Started) a.Exit(0);
            manual.Advance(TimeSpan.FromSeconds(1));
            await Task.Delay(10);
        }
        await run;
    }

    /// <summary>Waits until <paramref name="count"/> adapters have been started.</summary>
    public Task<ScriptedAdapter> WaitForStartAsync(int count) =>
        Wait.UntilAsync(() => Started.Count >= count ? Started[count - 1] : null);
}

public static class Wait
{
    /// <summary>Polls until the condition holds or ten seconds of real time pass. Async work after a clock step finishes on other threads.</summary>
    public static async Task UntilAsync(Func<bool> condition, string? what = null)
    {
        await UntilAsync(() => condition() ? new object() : null, what);
    }

    public static async Task<T> UntilAsync<T>(Func<T?> probe, string? what = null, int timeoutMs = 10_000) where T : class
    {
        var deadline = Environment.TickCount64 + timeoutMs;
        while (true)
        {
            if (probe() is { } value) return value;
            if (Environment.TickCount64 > deadline) throw new TimeoutException("condition not met: " + what);
            await Task.Delay(5);
        }
    }
}
