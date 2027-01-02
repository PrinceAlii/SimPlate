using System.Net;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;
using SimPlate.Core.Pairing;
using SimPlate.Core.Supervision;
using SimPlate.Core.Telemetry;
using SimPlate.FileService;
using SimPlate.Host;
using SimPlate.Host.Lan;
using SimPlate.Host.Relay;

// Headless SimBridge host. It runs the parts that do not need Windows: adapter supervision, the telemetry
// hub, pairing, the chart file service and the LAN server. There is no tray and no pilot-facing text.
// Diagnostic lines are JSON on standard output for developers.
//
//   SimPlate.Host --adapter <path> [--adapter-arg <arg>]... [--folder <path>]... [--pairing-file <path>]
//                 [--data-dir <path>] [--port <n>] [--lan-address <private ip>]... [--allow-origin <origin>]...
//                 [--allow-host <name>]... [--relay-url <https url>] [--developer-control]
//
// The LAN server listens on loopback only. A private interface is used only when named with --lan-address.
// No browser origin is accepted unless named with --allow-origin. The relay is off: it needs a payload protocol
// that is not chosen yet, so --relay-url only reports that.
// --developer-control is for tests only: it reads pilot commands (invite, approve, deny, revoke) from standard input, see DeveloperControl.cs.
// It is off by default and refused together with --lan-address.
// The certificate is kept in --data-dir (default: the user's local application data folder, under SimPlate).
//
// Stop with Ctrl+C or SIGTERM. Both cancel the adapter supervisor, stop the LAN server and end the process with exit code 0.

string? adapter = null;
string? pairingFile = null;
string? dataDir = null;
var port = 47651;
string? relayUrl = null;
var developerControl = false;
var adapterArgs = new List<string>();
var folders = new List<string>();
var lanAddresses = new List<IPAddress>();
var origins = new List<string>();
var hostNames = new List<string>();
for (var i = 0; i < args.Length; i++)
{
    var hasValue = i + 1 < args.Length;
    switch (args[i])
    {
        case "--adapter" when hasValue:
            adapter = args[++i];
            break;
        case "--adapter-arg" when hasValue:
            adapterArgs.Add(args[++i]);
            break;
        case "--folder" when hasValue:
            folders.Add(args[++i]);
            break;
        case "--pairing-file" when hasValue:
            pairingFile = args[++i];
            break;
        case "--data-dir" when hasValue:
            dataDir = args[++i];
            break;
        case "--port" when hasValue && int.TryParse(args[i + 1], out var parsedPort) && parsedPort is >= 0 and <= 65535:
            port = parsedPort;
            i++;
            break;
        case "--lan-address" when hasValue && IPAddress.TryParse(args[i + 1], out var lan):
            lanAddresses.Add(lan);
            i++;
            break;
        case "--allow-origin" when hasValue:
            origins.Add(args[++i]);
            break;
        case "--allow-host" when hasValue:
            hostNames.Add(args[++i]);
            break;
        case "--relay-url" when hasValue:
            relayUrl = args[++i];
            break;
        case "--developer-control":
            developerControl = true;
            break;
        default:
            Emit("usage_error", new JsonObject { ["argument"] = args[i] });
            return 2;
    }
}
if (adapter is null)
{
    Emit("usage_error", new JsonObject { ["argument"] = "--adapter" });
    return 2;
}
if (developerControl && lanAddresses.Count > 0)
{
    Emit("usage_error", new JsonObject { ["argument"] = "--developer-control" });
    return 2;
}

var clock = TimeProvider.System;

dataDir ??= Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SimPlate");
var serverOptions = new LanServerOptions { Port = port, LanAddresses = lanAddresses, AllowedOrigins = origins, AllowedHostNames = hostNames };
try
{
    serverOptions.Validate();
}
catch (ArgumentException e)
{
    Emit("usage_error", new JsonObject { ["argument"] = e.ParamName });
    return 2;
}

BridgeCertificate certificate;
try
{
    certificate = BridgeCertificateStore.LoadOrCreate(Path.Combine(dataDir, "bridge-certificate.pfx"), clock);
}
catch (CertificateStoreException e)
{
    // The certificate is never replaced while a file exists, because every paired device pinned its fingerprint.
    Emit("certificate_failed", new JsonObject { ["reason"] = e.Message });
    return 1;
}
Emit("certificate", new JsonObject { ["created"] = certificate.Created, ["fingerprint"] = certificate.Fingerprint });

IPairingStore store = pairingFile is null ? new InMemoryPairingStore() : new JsonFilePairingStore(pairingFile);
var pairing = new PairingService(certificate.Fingerprint, store, clock);

// Revoking a device closes its telemetry subscriptions and the files it has open.
var hub = new TelemetryHub(clock, revocations: pairing);
hub.Subscribe(s => Emit("telemetry", new JsonObject { ["state"] = TelemetryCodec.Name(s.State), ["seq"] = s.Seq, ["session"] = s.SessionId }));

var files = new ChartFileService(pairing, new FileServiceOptions { AllowedExtensions = [".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff"] });
foreach (var folder in folders)
{
    var added = files.AddFolder(folder);
    Emit("folder", new JsonObject { ["added"] = added.IsSuccess, ["code"] = added.Error?.Code });
}

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    cts.Cancel();
};
// Both are registered before the server starts, so a stop request that follows "server_started" is never missed.
// A test harness or service manager stops the host with SIGTERM. Without this the runtime would end the process without stopping the adapter,
// or (before the LAN server stopped taking the signal) ignore it. Cancel here and let the normal shutdown below run.
using var sigterm = PosixSignalRegistration.Create(PosixSignal.SIGTERM, context =>
{
    context.Cancel = true;
    cts.Cancel();
});
await using var server = new BridgeServer(serverOptions, certificate, pairing, hub, files, clock);
try
{
    await server.StartAsync();
}
catch (Exception e) when (e is IOException or System.Net.Sockets.SocketException or InvalidOperationException)
{
    Emit("server_failed", new JsonObject { ["code"] = "firewall_blocked" });
    return 1;
}
Emit("server_started", new JsonObject
{
    ["endpoint"] = server.InviteEndpoint,
    ["listening"] = new JsonArray(server.LocalEndPoints.Select(e => (JsonNode)JsonValue.Create(e.ToString())!).ToArray()),
});

if (relayUrl is not null)
{
    // There is no IRelayPayloadProtector implementation: the end-to-end protocol (DR-0003) is not chosen. The uplink cannot be built
    // without one, so nothing is sent to a relay and no plaintext aircraft state can leave.
    Emit("relay_unavailable", new JsonObject { ["reason"] = "no_payload_protocol" });
}

var launcher = new ProcessAdapterLauncher(new ProcessAdapterOptions(adapter, adapterArgs), clock);
var supervisor = new AdapterSupervisor(launcher, new HubAdapterEvents(hub, new Diagnostics()), clock);

if (developerControl)
{
    Emit("developer_control", new JsonObject { ["enabled"] = true });
    var control = new DeveloperControl(pairing, server.InviteEndpoint, Console.In, Emit);
    _ = Task.Run(async () =>
    {
        try
        {
            await control.RunAsync(cts.Token);
        }
        catch (Exception e) when (e is OperationCanceledException or IOException)
        {
            // The host is stopping, or standard input is gone.
        }
        finally
        {
            // The end of standard input, or any failure in a command, stops the host, so a test never leaves one running.
            await cts.CancelAsync();
        }
    });
}
await supervisor.RunAsync(cts.Token);
return 0;

static void Emit(string name, JsonObject fields)
{
    fields["event"] = name;
    Console.Out.WriteLine(fields.ToJsonString());
}

internal sealed class Diagnostics : IAdapterEvents
{
    public void OnAdapterStarted(Hello hello) =>
        Emit("adapter_started", new JsonObject { ["adapter"] = hello.AdapterName });

    public bool OnTelemetry(TelemetrySnapshot snapshot) => true;

    public void OnAdapterFault(AdapterFault fault) =>
        Emit("adapter_fault", new JsonObject { ["code"] = fault.Code, ["remedy"] = fault.Remedy });

    public void OnAdapterStopped(AdapterStop stop) =>
        Emit("adapter_stopped", new JsonObject { ["reason"] = stop.Reason.ToString(), ["exitCode"] = stop.ExitCode });

    private static void Emit(string name, JsonObject fields)
    {
        fields["event"] = name;
        Console.Out.WriteLine(fields.ToJsonString());
    }
}
