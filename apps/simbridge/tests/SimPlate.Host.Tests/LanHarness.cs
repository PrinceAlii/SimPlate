using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;
using SimPlate.Core.Pairing;
using SimPlate.Core.Telemetry;
using SimPlate.FileService;
using SimPlate.Host.Lan;
using SimPlate.TestSupport;

namespace SimPlate.Host.Tests;

/// <summary>
/// A real bridge server on a free loopback port with real pairing, hub and file service, and a client that behaves like a native
/// one: it accepts the server's certificate only when its fingerprint is the expected one. Everything crosses a real TCP socket
/// and a real TLS handshake.
/// </summary>
public sealed class LanHarness : IAsyncDisposable
{
    private readonly string _directory;
    private readonly List<IDisposable> _disposables = [];

    private LanHarness(string directory, BridgeCertificate certificate, PairingService pairing, TelemetryHub hub, ChartFileService files, BridgeServer server, LanServerOptions options)
    {
        _directory = directory;
        Certificate = certificate;
        Pairing = pairing;
        Hub = hub;
        Files = files;
        Server = server;
        Options = options;
        ChartRoot = Path.Combine(directory, "charts");
    }

    public BridgeCertificate Certificate { get; }

    public PairingService Pairing { get; }

    public TelemetryHub Hub { get; }

    public ChartFileService Files { get; }

    public BridgeServer Server { get; }

    public LanServerOptions Options { get; }

    public string ChartRoot { get; }

    public FakeSimulatorSource Sim { get; } = new(TimeProvider.System);

    public IPEndPoint EndPoint => Server.LocalEndPoints[0];

    public Uri BaseUri => new($"https://127.0.0.1:{EndPoint.Port}/");

    /// <summary>The fingerprint of the certificate the client last met. A device records it when it redeems an invite.</summary>
    public string? ObservedFingerprint { get; private set; }

    public static async Task<LanHarness> StartAsync(Func<LanServerOptions, LanServerOptions>? configure = null, TimeProvider? clock = null)
    {
        var directory = Path.Combine(Path.GetTempPath(), "simplate-host-tests-" + Guid.NewGuid().ToString("N")[..10]);
        Directory.CreateDirectory(Path.Combine(directory, "charts"));
        clock ??= TimeProvider.System;
        var certificate = BridgeCertificateStore.LoadOrCreate(Path.Combine(directory, "bridge-certificate.pfx"), clock);
        var pairing = new PairingService(certificate.Fingerprint, new InMemoryPairingStore(), clock);
        var hub = new TelemetryHub(clock, revocations: pairing);
        var files = new ChartFileService(pairing, new FileServiceOptions { AllowedExtensions = [".pdf", ".png", ".tif"] });
        var options = new LanServerOptions { Port = 0 };
        if (configure is not null) options = configure(options);
        var server = new BridgeServer(options, certificate, pairing, hub, files, clock);
        await server.StartAsync();
        return new LanHarness(directory, certificate, pairing, hub, files, server, options);
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var d in _disposables) d.Dispose();
        await Server.DisposeAsync().AsTask().WithinAsync("stopping the bridge server");
        Certificate.Dispose();
        try
        {
            Directory.Delete(_directory, recursive: true);
        }
        catch (IOException)
        {
            // A temporary folder that is still open is left for the operating system to clear.
        }
    }

    /// <summary>A new client that pins the bridge fingerprint. <paramref name="receiveBuffer"/> shrinks the socket receive buffer so a client that does not read stalls the sender quickly.</summary>
    public HttpClient NewHttpClient(int? receiveBuffer = null, string? pinned = null)
    {
        var client = new HttpClient(NewHandler(receiveBuffer, pinned)) { BaseAddress = BaseUri, Timeout = TimeSpan.FromSeconds(30) };
        _disposables.Add(client);
        return client;
    }

    public SocketsHttpHandler NewHandler(int? receiveBuffer = null, string? pinned = null)
    {
        var expected = pinned ?? Certificate.Fingerprint;
        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            SslOptions = new SslClientAuthenticationOptions
            {
                RemoteCertificateValidationCallback = (_, cert, _, _) =>
                {
                    if (cert is null) return false;
                    var observed = Convert.ToHexStringLower(SHA256.HashData(cert.GetRawCertData()));
                    ObservedFingerprint = observed;
                    return observed == expected;
                },
            },
        };
        if (receiveBuffer is { } size)
        {
            handler.ConnectCallback = async (context, token) =>
            {
                var socket = new Socket(SocketType.Stream, ProtocolType.Tcp) { NoDelay = true, ReceiveBufferSize = size };
                await socket.ConnectAsync(context.DnsEndPoint, token);
                return new NetworkStream(socket, ownsSocket: true);
            };
        }
        _disposables.Add(handler);
        return handler;
    }

    /// <summary>A native-style client for the telemetry socket. The credential goes in <c>Authorization</c>, or in a subprotocol when <paramref name="viaSubprotocol"/> is set.</summary>
    public async Task<ClientWebSocket> ConnectTelemetryAsync(string? credential, bool viaSubprotocol = false, string? origin = null, int? receiveBuffer = null, string path = "v1/telemetry")
    {
        var socket = new ClientWebSocket();
        _disposables.Add(socket);
        socket.Options.CollectHttpResponseDetails = true;
        if (credential is not null && !viaSubprotocol) socket.Options.SetRequestHeader("Authorization", "Bearer " + credential);
        if (viaSubprotocol)
        {
            socket.Options.AddSubProtocol(BridgeServer.TelemetrySubprotocol);
            socket.Options.AddSubProtocol("bearer." + credential);
        }
        if (origin is not null) socket.Options.SetRequestHeader("Origin", origin);
        var invoker = new HttpMessageInvoker(NewHandler(receiveBuffer), disposeHandler: false);
        using var timeout = new CancellationTokenSource(Bounded.Limit);
        await socket.ConnectAsync(new Uri($"wss://127.0.0.1:{EndPoint.Port}/{path}"), invoker, timeout.Token);
        return socket;
    }

    /// <summary>
    /// Opens a telemetry socket by hand, completes the upgrade, and then never reads. Its receive buffer is as small as the system allows,
    /// so the server's writes block soon after. A library client is not used because it may read in the background.
    /// </summary>
    public async Task<NonReadingClient> ConnectNonReadingTelemetryAsync(string credential)
    {
        using var bound = new CancellationTokenSource(Bounded.Limit);
        var tcp = new TcpClient { ReceiveBufferSize = 1024 };
        await tcp.ConnectAsync(IPAddress.Loopback, EndPoint.Port, bound.Token);
        var tls = new SslStream(tcp.GetStream(), false, (_, cert, _, _) => cert is not null && Convert.ToHexStringLower(SHA256.HashData(cert.GetRawCertData())) == Certificate.Fingerprint);
        await tls.AuthenticateAsClientAsync(new SslClientAuthenticationOptions { TargetHost = "127.0.0.1" }, bound.Token);
        var request = "GET /v1/telemetry HTTP/1.1\r\nHost: 127.0.0.1:" + EndPoint.Port + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            + "Sec-WebSocket-Key: " + Convert.ToBase64String(RandomNumberGenerator.GetBytes(16)) + "\r\nSec-WebSocket-Version: 13\r\n"
            + "Authorization: Bearer " + credential + "\r\n\r\n";
        await tls.WriteAsync(Encoding.ASCII.GetBytes(request), bound.Token);
        var head = new StringBuilder();
        var one = new byte[1];
        while (!head.ToString().EndsWith("\r\n\r\n", StringComparison.Ordinal))
        {
            if (await tls.ReadAsync(one, bound.Token) == 0) throw new IOException("closed during the upgrade");
            head.Append((char)one[0]);
        }
        if (!head.ToString().StartsWith("HTTP/1.1 101", StringComparison.Ordinal)) throw new InvalidOperationException(head.ToString());
        var holder = new NonReadingClient(tls, tcp);
        _disposables.Add(holder);
        return holder;
    }

    public sealed class NonReadingClient(SslStream tls, TcpClient tcp) : IDisposable
    {
        public void Dispose()
        {
            tls.Dispose();
            tcp.Dispose();
        }
    }

    /// <summary>
    /// Pairs a device over HTTP as a native client does: redeem with a commitment, reveal the value in the first collect, compare the
    /// authentication string, approve, collect. Returns the device credential.
    /// </summary>
    public async Task<string> PairOverHttpAsync(HttpClient? client = null, string name = "Test laptop", bool remoteAccess = false)
    {
        client ??= NewHttpClient();
        var invite = Pairing.CreateInvite(Server.InviteEndpoint);
        var redeem = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["schemaVersion"] = "1.0",
            ["inviteId"] = invite.InviteId,
            ["nonce"] = invite.Nonce,
            ["deviceName"] = name,
            ["platform"] = "connector",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        });
        if (redeem.Status != HttpStatusCode.OK) throw new InvalidOperationException("redeem failed: " + (int)redeem.Status + " " + redeem.Text);
        var ticket = JsonNode.Parse(redeem.Text)!;
        var requestId = ticket["requestId"]!.GetValue<string>();
        var collectBody = new JsonObject
        {
            ["requestId"] = requestId,
            ["claimToken"] = ticket["claimToken"]!.GetValue<string>(),
            ["deviceValue"] = PairingTestFlow.DeviceValue,
        };

        // The first collect reveals the value. The answer is still "waiting for approval".
        var waiting = await PostJsonAsync(client, "v1/pair/collect", collectBody);
        if (waiting.Status != HttpStatusCode.Forbidden) throw new InvalidOperationException("reveal failed: " + (int)waiting.Status + " " + waiting.Text);

        // The device computes the string from the certificate it met, and the pilot compares it with the approval list.
        var device = PairingService.AuthenticationStringForNonce(ObservedFingerprint!, invite.Nonce, PairingTestFlow.DeviceValue, ticket["authenticationSalt"]!.GetValue<string>());
        var shown = Pairing.PendingApprovals().Single(p => p.RequestId == requestId).AuthenticationString;
        if (device != shown) throw new InvalidOperationException("authentication strings differ");
        if (Pairing.Approve(requestId, shown, remoteAccess) is { } refused) throw new InvalidOperationException("approve refused: " + refused.Code);

        var collect = await PostJsonAsync(client, "v1/pair/collect", collectBody);
        if (collect.Status != HttpStatusCode.OK) throw new InvalidOperationException("collect failed: " + (int)collect.Status + " " + collect.Text);
        return JsonNode.Parse(collect.Text)!["credential"]!.GetValue<string>();
    }

    public static async Task<(HttpStatusCode Status, string Text, HttpResponseMessage Response)> PostJsonAsync(HttpClient client, string path, JsonNode body, string contentType = "application/json")
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = new StringContent(body.ToJsonString(), Encoding.UTF8, contentType) };
        var response = await client.SendAsync(request);
        return (response.StatusCode, await response.Content.ReadAsStringAsync(), response);
    }

    public static async Task<(HttpStatusCode Status, string Text, HttpResponseMessage Response)> GetAsync(HttpClient client, string path, string? credential = null, Action<HttpRequestMessage>? configure = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (credential is not null) request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + credential);
        configure?.Invoke(request);
        var response = await client.SendAsync(request);
        return (response.StatusCode, await response.Content.ReadAsStringAsync(), response);
    }

    /// <summary>Asserts a body is an errors-contract document and returns its code.</summary>
    public static string ErrorCode(string body)
    {
        var result = SimPlate.Contracts.ContractSchemas.Validator.Validate("errors", body);
        if (!result.IsValid) throw new InvalidOperationException("not an errors-contract document: " + body);
        return JsonNode.Parse(body)!["code"]!.GetValue<string>();
    }

    public static async Task<string> ReceiveTextAsync(WebSocket socket, TimeSpan? timeout = null)
    {
        using var cts = new CancellationTokenSource(timeout ?? TimeSpan.FromSeconds(10));
        var buffer = new byte[8192];
        var length = 0;
        ValueWebSocketReceiveResult result;
        do
        {
            result = await socket.ReceiveAsync(buffer.AsMemory(length), cts.Token);
            if (result.MessageType == WebSocketMessageType.Close) throw new WebSocketException("closed with " + (int?)socket.CloseStatus);
            length += result.Count;
        }
        while (!result.EndOfMessage);
        return Encoding.UTF8.GetString(buffer, 0, length);
    }

    /// <summary>Reads until a snapshot with at least this sequence number arrives, or the socket closes.</summary>
    public static async Task<TelemetrySnapshot> ReceiveSnapshotAsync(WebSocket socket, long atLeastSeq = 0, TimeSpan? timeout = null)
    {
        var end = DateTime.UtcNow + (timeout ?? TimeSpan.FromSeconds(10));
        while (DateTime.UtcNow < end)
        {
            var text = await ReceiveTextAsync(socket, end - DateTime.UtcNow);
            if (!TelemetryCodec.TryParse(text, out var snapshot, out var validation)) throw new InvalidOperationException("not a telemetry document: " + validation.Errors.FirstOrDefault());
            if (snapshot!.Seq >= atLeastSeq) return snapshot;
        }
        throw new TimeoutException("no snapshot with that sequence arrived");
    }

    /// <summary>The close code the server used, or null when the socket ended without a close frame.</summary>
    public static async Task<(int? Code, string? Reason)> WaitForCloseAsync(WebSocket socket, TimeSpan? timeout = null)
    {
        using var cts = new CancellationTokenSource(timeout ?? TimeSpan.FromSeconds(10));
        var buffer = new byte[8192];
        try
        {
            while (true)
            {
                var result = await socket.ReceiveAsync(buffer.AsMemory(), cts.Token);
                if (result.MessageType == WebSocketMessageType.Close) return ((int?)socket.CloseStatus, socket.CloseStatusDescription);
            }
        }
        catch (WebSocketException)
        {
            return (null, null);
        }
    }

    public static async Task SendTextAsync(WebSocket socket, string text)
    {
        using var cts = new CancellationTokenSource(Bounded.Limit);
        await socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, cts.Token);
    }

    /// <summary>The first private IPv4 address of this machine that is not loopback, or null.</summary>
    public static IPAddress? FindPrivateInterfaceAddress() =>
        System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == System.Net.NetworkInformation.OperationalStatus.Up)
            .SelectMany(n => n.GetIPProperties().UnicastAddresses)
            .Select(a => a.Address)
            .FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork && LanServerOptions.IsPrivateInterfaceAddress(a));

    public static TelemetrySnapshot Snapshot(long seq, string session = "sess_test01", double lat = -33.9461, TelemetryEvent? ev = null, bool full = false) =>
        new(session, seq, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow.AddHours(-9), Simulator.Msfs2024, SimState.Live, ev, full,
            new Position(lat, 151.1772, 1500, 340, 338, 120, 0));
}
