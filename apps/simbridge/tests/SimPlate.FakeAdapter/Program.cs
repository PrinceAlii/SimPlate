using SimPlate.Adapter.Protocol;
using SimPlate.TestSupport;

// A stand-in for the SimConnect adapter. It speaks the adapter protocol and misbehaves on request, so the
// supervisor can be tested against a real process. Options (all after the arguments Core adds):
//   --interval-ms <n>     time between telemetry messages (default 50)
//   --crash-after <n>     exit with code 3 after n telemetry messages
//   --hang-after <n>      stop sending anything after n telemetry messages, and keep running
//   --bad-frame           send a frame that is not JSON instead of hello
//   --never-connect       start and never open the pipe
//   --no-hello            connect and stay silent
//   --session <id>        session id (default: a new one for each process)

var pipe = AdapterPipeClient.PipeNameFrom(args);
if (pipe is null) return 2;

static int? IntOption(string[] args, string name)
{
    var i = Array.IndexOf(args, name);
    return i >= 0 && i + 1 < args.Length && int.TryParse(args[i + 1], out var v) ? v : null;
}

var interval = IntOption(args, "--interval-ms") ?? 50;
var crashAfter = IntOption(args, "--crash-after");
var hangAfter = IntOption(args, "--hang-after");
var sessionIndex = Array.IndexOf(args, "--session");
var session = sessionIndex >= 0 && sessionIndex + 1 < args.Length ? args[sessionIndex + 1] : "fake-" + Guid.NewGuid().ToString("N")[..12];

if (args.Contains("--never-connect"))
{
    await Task.Delay(Timeout.Infinite);
    return 0;
}

if (args.Contains("--bad-frame"))
{
    // Bypass the channel: a 3-byte payload that is not JSON.
    await using var raw = new System.IO.Pipes.NamedPipeClientStream(".", pipe, System.IO.Pipes.PipeDirection.InOut, System.IO.Pipes.PipeOptions.CurrentUserOnly);
    await raw.ConnectAsync(10_000);
    await raw.WriteAsync(new byte[] { 0, 0, 0, 3, (byte)'n', (byte)'o', (byte)'!' });
    await Task.Delay(Timeout.Infinite);
    return 0;
}

await using var channel = await AdapterPipeClient.ConnectAsync(pipe, TimeSpan.FromSeconds(10));
if (args.Contains("--no-hello"))
{
    await Task.Delay(Timeout.Infinite);
    return 0;
}

var source = new FakeSimulatorSource(TimeProvider.System, session);
await channel.SendAsync(new Hello(AdapterMessageCodec.ProtocolVersion, "fake-adapter", Simulator.Msfs2024));

using var stop = new CancellationTokenSource();
var requests = Task.Run(async () =>
{
    try
    {
        while (await channel.ReceiveAsync(stop.Token) is { } message)
        {
            if (message is RequestFull) source.RequestFull();
            if (message is Shutdown) await stop.CancelAsync();
        }
    }
    catch (Exception e) when (e is OperationCanceledException or IOException or ProtocolException)
    {
        await stop.CancelAsync();
    }
});

try
{
    var sent = 0;
    while (!stop.IsCancellationRequested)
    {
        if (hangAfter is { } h && sent >= h)
        {
            await Task.Delay(Timeout.Infinite, stop.Token);
        }
        await channel.SendAsync(new TelemetryMessage(source.Tick()), stop.Token);
        await channel.SendAsync(new Heartbeat(), stop.Token);
        sent++;
        if (crashAfter is { } c && sent >= c) return 3;
        await Task.Delay(interval, stop.Token);
    }
}
catch (Exception e) when (e is OperationCanceledException or IOException)
{
    // Core asked us to stop, or closed the pipe.
}
return 0;
