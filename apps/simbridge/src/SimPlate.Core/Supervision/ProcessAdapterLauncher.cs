using System.Diagnostics;
using System.IO.Pipes;
using System.Security.Cryptography;
using SimPlate.Adapter.Protocol;

namespace SimPlate.Core.Supervision;

/// <summary>One started adapter with its connected duplex stream.</summary>
public interface IAdapterInstance : IAsyncDisposable
{
    /// <summary>The connected stream. <see cref="AdapterChannel"/> frames messages over it.</summary>
    Stream Channel { get; }

    /// <summary>Completes with the exit code when the adapter is gone.</summary>
    Task<int> Exited { get; }

    /// <summary>Ends the adapter without asking. Safe to call after it exited.</summary>
    void Kill();
}

public interface IAdapterLauncher
{
    /// <summary>Starts an adapter and returns once it is connected. Throws when it cannot start or connect.</summary>
    ValueTask<IAdapterInstance> StartAsync(CancellationToken ct);
}

public sealed class AdapterLaunchException(string message, Exception? inner = null) : Exception(message, inner);

public sealed record ProcessAdapterOptions(string FileName, IReadOnlyList<string> Arguments)
{
    /// <summary>How long the started process has to connect to the pipe.</summary>
    public TimeSpan ConnectTimeout { get; init; } = TimeSpan.FromSeconds(10);
}

/// <summary>
/// Starts the adapter as a separate process and accepts its connection on a named pipe with a random
/// name, restricted to the current user. The name goes to the adapter as <c>--pipe &lt;name&gt;</c>.
/// </summary>
public sealed class ProcessAdapterLauncher(ProcessAdapterOptions options, TimeProvider clock) : IAdapterLauncher
{
    public async ValueTask<IAdapterInstance> StartAsync(CancellationToken ct)
    {
        var pipeName = "sp-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8));
        var server = new NamedPipeServerStream(
            pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        Process? process = null;
        try
        {
            var info = new ProcessStartInfo(options.FileName) { UseShellExecute = false, CreateNoWindow = true };
            foreach (var a in options.Arguments) info.ArgumentList.Add(a);
            info.ArgumentList.Add(AdapterPipeClient.PipeArgument);
            info.ArgumentList.Add(pipeName);
            process = Process.Start(info) ?? throw new AdapterLaunchException("the adapter process did not start");

            var exited = process.WaitForExitAsync(CancellationToken.None);
            using var timeout = new CancellationTokenSource(options.ConnectTimeout, clock);
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token);
            var connect = server.WaitForConnectionAsync(linked.Token);
            var first = await Task.WhenAny(connect, exited).ConfigureAwait(false);
            if (first == exited)
            {
                await linked.CancelAsync().ConfigureAwait(false);
                await Swallow(connect).ConfigureAwait(false);
                throw new AdapterLaunchException("the adapter exited before it connected");
            }
            await connect.ConfigureAwait(false);
            return new Instance(process, server);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            Cleanup(process, server);
            throw new AdapterLaunchException("the adapter did not connect in time");
        }
        catch
        {
            Cleanup(process, server);
            throw;
        }
    }

    private static async Task Swallow(Task t)
    {
        try
        {
            await t.ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // Expected after cancelling the wait.
        }
    }

    private static void Cleanup(Process? process, NamedPipeServerStream server)
    {
        try
        {
            if (process is { HasExited: false }) process.Kill(entireProcessTree: true);
        }
        catch (InvalidOperationException)
        {
            // Already gone.
        }
        process?.Dispose();
        server.Dispose();
    }

    private sealed class Instance : IAdapterInstance
    {
        private readonly Process _process;
        private readonly NamedPipeServerStream _server;

        public Instance(Process process, NamedPipeServerStream server)
        {
            _process = process;
            _server = server;
            Exited = process.WaitForExitAsync(CancellationToken.None).ContinueWith(_ => ExitCodeOf(process), TaskScheduler.Default);
        }

        public Stream Channel => _server;

        public Task<int> Exited { get; }

        public void Kill()
        {
            try
            {
                if (!_process.HasExited) _process.Kill(entireProcessTree: true);
            }
            catch (InvalidOperationException)
            {
                // Already gone.
            }
        }

        public async ValueTask DisposeAsync()
        {
            Kill();
            try
            {
                await Exited.WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false);
            }
            catch (TimeoutException)
            {
                // The process did not report its exit. Release the handles anyway.
            }
            await _server.DisposeAsync().ConfigureAwait(false);
            _process.Dispose();
        }

        private static int ExitCodeOf(Process process)
        {
            try
            {
                return process.ExitCode;
            }
            catch (InvalidOperationException)
            {
                return -1;
            }
        }
    }
}
