using System.Diagnostics;
using Xunit;

namespace SimPlate.Host.Tests;

/// <summary>
/// The real host as a child process. A host that ignores SIGTERM stays alive for hours after the test that started it, so these tests
/// stop it with SIGTERM and with the end of standard input and require that it exits. Every process is killed in <c>finally</c>.
/// </summary>
public class HostProcessTests
{
    private static readonly TimeSpan StartBound = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan ExitBound = TimeSpan.FromSeconds(20);

    /// <summary>A host whose adapter is <c>dotnet</c> run on a file that does not exist, so it exits at once and the supervisor keeps restarting it.</summary>
    private sealed class RunningHost : IAsyncDisposable
    {
        private readonly Process _process;
        private readonly string _directory;
        private readonly List<string> _lines = [];

        private RunningHost(Process process, string directory)
        {
            _process = process;
            _directory = directory;
        }

        public int Id => _process.Id;

        public static async Task<RunningHost> StartAsync(bool developerControl, bool relay)
        {
            var directory = Path.Combine(Path.GetTempPath(), "simplate-host-process-" + Guid.NewGuid().ToString("N")[..10]);
            Directory.CreateDirectory(directory);
            var dotnet = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet";
            var info = new ProcessStartInfo(dotnet)
            {
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
            };
            foreach (var argument in new[]
            {
                Path.Combine(AppContext.BaseDirectory, "SimPlate.Host.dll"),
                "--adapter", dotnet, "--adapter-arg", Path.Combine(directory, "no-such-adapter.dll"),
                "--port", "0", "--data-dir", directory,
            }) info.ArgumentList.Add(argument);
            if (relay)
            {
                info.ArgumentList.Add("--relay-url");
                info.ArgumentList.Add("https://relay.example.invalid/");
            }
            if (developerControl) info.ArgumentList.Add("--developer-control");
            info.Environment["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1";
            info.Environment["DOTNET_NOLOGO"] = "1";

            var process = Process.Start(info) ?? throw new InvalidOperationException("the host did not start");
            var host = new RunningHost(process, directory);
            try
            {
                var started = new TaskCompletionSource();
                process.OutputDataReceived += (_, e) =>
                {
                    if (e.Data is null) return;
                    lock (host._lines) host._lines.Add(e.Data);
                    if (e.Data.Contains("\"server_started\"", StringComparison.Ordinal)) started.TrySetResult();
                };
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                if (!developerControl) process.StandardInput.Close();
                await started.Task.WithinAsync("the host starting", StartBound);
                return host;
            }
            catch
            {
                await host.DisposeAsync();
                throw;
            }
        }

        public void Terminate() => Signal("-TERM");

        public void CloseInput() => _process.StandardInput.Close();

        public async Task<int> WaitForExitAsync()
        {
            await _process.WaitForExitAsync().WithinAsync("the host exiting", ExitBound);
            return _process.ExitCode;
        }

        public string Output
        {
            get
            {
                lock (_lines) return string.Join('\n', _lines);
            }
        }

        private void Signal(string signal)
        {
            using var kill = Process.Start(new ProcessStartInfo("kill", [signal, _process.Id.ToString()]) { UseShellExecute = false }) ?? throw new InvalidOperationException("kill did not start");
            kill.WaitForExit();
        }

        public async ValueTask DisposeAsync()
        {
            try
            {
                if (!_process.HasExited) _process.Kill(entireProcessTree: true);
                await _process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            catch (Exception e) when (e is InvalidOperationException or TimeoutException)
            {
                // Already gone.
            }
            _process.Dispose();
            try
            {
                Directory.Delete(_directory, recursive: true);
            }
            catch (IOException)
            {
                // A temporary folder that is still open is left for the operating system to clear.
            }
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task The_host_exits_with_code_0_on_SIGTERM(bool developerControl, bool relay)
    {
        if (OperatingSystem.IsWindows()) return; // There is no SIGTERM to send. The Windows stop path is unverified.
        await using var host = await RunningHost.StartAsync(developerControl, relay);

        host.Terminate();

        var exitCode = await host.WaitForExitAsync();
        Assert.True(exitCode == 0, $"exit code {exitCode}. Output:\n{host.Output}");
    }

    [Fact]
    public async Task The_host_exits_when_its_standard_input_ends_under_developer_control()
    {
        await using var host = await RunningHost.StartAsync(developerControl: true, relay: true);

        host.CloseInput();

        var exitCode = await host.WaitForExitAsync();
        Assert.True(exitCode == 0, $"exit code {exitCode}. Output:\n{host.Output}");
    }
}
