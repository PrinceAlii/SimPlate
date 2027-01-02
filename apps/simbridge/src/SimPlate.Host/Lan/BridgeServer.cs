using System.Net;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Connections.Features;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.AspNetCore.Server.Kestrel.Https;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using SimPlate.Core;
using SimPlate.Core.Pairing;
using SimPlate.Core.Telemetry;
using SimPlate.FileService;

namespace SimPlate.Host.Lan;

/// <summary>
/// The SimBridge LAN server (task 2.5): pairing endpoints, an authenticated telemetry WebSocket and read-only chart file
/// endpoints, over TLS with the bridge's self-signed certificate. It listens on loopback, plus the private interface addresses
/// named in <see cref="LanServerOptions.LanAddresses"/>. The wire format is in <c>LAN_SERVER.md</c>.
/// </summary>
/// <remarks>
/// Every request passes, in order: the per-source connection cap (before the TLS handshake), the per-source request limit, the
/// <c>Host</c> check, the <c>Origin</c> check and then routing. A credential travels only in <c>Authorization</c> or in a WebSocket
/// subprotocol, never in a URL. The certificate is never installed in a trust store. Whether a browser can trust it is open (DR-0002).
/// </remarks>
public sealed partial class BridgeServer : IAsyncDisposable
{
    private static readonly Regex FolderIdPattern = new("^[A-Za-z0-9_-]{1,64}$", RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private readonly LanServerOptions _options;
    private readonly BridgeCertificate _certificate;
    private readonly PairingService _pairing;
    private readonly TelemetryHub _hub;
    private readonly ChartFileService _files;
    private readonly TimeProvider _clock;
    private readonly OriginPolicy _policy;
    private readonly ConnectionGate _connections;
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, ConnectionLease> _leases = new(StringComparer.Ordinal);
    private readonly SourceRateLimiter _general;
    private readonly SourceRateLimiter _redeem;
    private readonly SourceRateLimiter _collect;
    private readonly SourceRateLimiter _socketConnect;
    private readonly List<ListenOptions> _listeners = [];
    private WebApplication? _app;
    private long _connectionsRefused;
    private long _requestsRateLimited;
    private long _hostsRefused;
    private long _originsRefused;

    /// <param name="certificate">The certificate to serve. Its fingerprint must be the one <paramref name="pairing"/> puts in invites.</param>
    public BridgeServer(
        LanServerOptions options,
        BridgeCertificate certificate,
        PairingService pairing,
        TelemetryHub hub,
        ChartFileService files,
        TimeProvider clock)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.Validate();
        if (!string.Equals(certificate.Fingerprint, pairing.BridgeFingerprint, StringComparison.Ordinal))
            throw new ArgumentException("the pairing service must carry the served certificate's fingerprint", nameof(pairing));
        _options = options;
        _certificate = certificate;
        _pairing = pairing;
        _hub = hub;
        _files = files;
        _clock = clock;
        _policy = new OriginPolicy(options.AllowedOrigins, options.AllowedHostNames);
        _connections = new ConnectionGate(options.MaxConnectionsPerSource, options.MaxConcurrentConnections, options.PrefixLimitMultiplier);
        _general = new SourceRateLimiter(options.GeneralLimit, options.MaxTrackedSources, clock, options.PrefixLimitMultiplier);
        _redeem = new SourceRateLimiter(options.RedeemLimit, options.MaxTrackedSources, clock, options.PrefixLimitMultiplier);
        _collect = new SourceRateLimiter(options.CollectLimit, options.MaxTrackedSources, clock, options.PrefixLimitMultiplier);
        _socketConnect = new SourceRateLimiter(options.SocketConnectLimit, options.MaxTrackedSources, clock, options.PrefixLimitMultiplier);
    }

    /// <summary>The addresses the server is listening on. Empty until it has started.</summary>
    public IReadOnlyList<IPEndPoint> LocalEndPoints => [.. _listeners.Select(l => l.IPEndPoint).OfType<IPEndPoint>()];

    /// <summary>
    /// The address to put in an invite's <c>lanEndpoint</c>: the first private interface address when one is configured, otherwise the
    /// IPv4 loopback address. Null until the server has started.
    /// </summary>
    public string? InviteEndpoint
    {
        get
        {
            var lan = _options.LanAddresses.FirstOrDefault();
            var endpoint = LocalEndPoints.FirstOrDefault(e => lan is not null ? e.Address.Equals(lan) : e.Address.Equals(IPAddress.Loopback));
            return endpoint is null ? null : $"https://{(endpoint.AddressFamily == AddressFamily.InterNetworkV6 ? $"[{endpoint.Address}]" : endpoint.Address.ToString())}:{endpoint.Port}";
        }
    }

    /// <summary>The connections the server still holds, counted from accept to close. For diagnostics and tests. It holds no address or credential.</summary>
    public int OpenConnections => _connections.OpenConnections;

    public LanServerStats Stats => new(
        Interlocked.Read(ref _connectionsRefused),
        Interlocked.Read(ref _requestsRateLimited),
        Interlocked.Read(ref _hostsRefused),
        Interlocked.Read(ref _originsRefused),
        Interlocked.Read(ref _telemetryOpened),
        Volatile.Read(ref _telemetryActive),
        Interlocked.Read(ref _telemetryStalled),
        Interlocked.Read(ref _telemetryRevoked),
        Interlocked.Read(ref _snapshotsReplaced),
        _connections.Evicted);

    public async Task StartAsync(CancellationToken cancellationToken = default)
    {
        if (_app is not null) throw new InvalidOperationException("the server is already started");

        var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions { Args = [] });
        // Nothing from the environment or the command line changes what the server listens on or allows.
        builder.Configuration.Sources.Clear();
        builder.Logging.ClearProviders();
        builder.Logging.SetMinimumLevel(LogLevel.None);
        builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = TimeSpan.FromSeconds(5));
        // The process owner handles SIGTERM and Ctrl+C. The default lifetime would swallow them (see NoSignalLifetime).
        builder.Services.AddSingleton<IHostLifetime, NoSignalLifetime>();
        builder.WebHost.ConfigureKestrel(ConfigureKestrel);

        var app = builder.Build();
        app.UseWebSockets(new WebSocketOptions
        {
            KeepAliveInterval = _options.TelemetryKeepAlive,
            KeepAliveTimeout = _options.TelemetryKeepAliveTimeout,
        });
        app.Run(HandleAsync);
        _app = app;
        await app.StartAsync(cancellationToken);
    }

    public async Task StopAsync(CancellationToken cancellationToken = default)
    {
        if (_app is { } app) await app.StopAsync(cancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        if (_app is { } app)
        {
            _app = null;
            await app.DisposeAsync();
        }
    }

    private void ConfigureKestrel(KestrelServerOptions kestrel)
    {
        kestrel.AddServerHeader = false;
        // The connection gate enforces the total, and makes room by dropping idle connections. Kestrel's own cap would refuse a new
        // connection first, so it is left off.
        kestrel.Limits.MaxConcurrentConnections = null;
        kestrel.Limits.MaxConcurrentUpgradedConnections = _options.MaxTelemetryClients;
        kestrel.Limits.MaxRequestBodySize = _options.MaxBodyBytes;
        kestrel.Limits.MaxRequestHeadersTotalSize = 16 * 1024;
        kestrel.Limits.MaxRequestHeaderCount = 64;
        kestrel.Limits.MaxRequestLineSize = 4096;
        kestrel.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(10);
        kestrel.Limits.KeepAliveTimeout = TimeSpan.FromSeconds(30);

        var https = new HttpsConnectionAdapterOptions
        {
            ServerCertificate = _certificate.Certificate,
            SslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
            ClientCertificateMode = ClientCertificateMode.NoCertificate,
            HandshakeTimeout = TimeSpan.FromSeconds(10),
        };

        // Port 0 is for tests: one IPv4 loopback listener. A fixed port is shared by every listener.
        var addresses = new List<IPAddress> { IPAddress.Loopback };
        if (_options.Port != 0 && Socket.OSSupportsIPv6) addresses.Add(IPAddress.IPv6Loopback);
        addresses.AddRange(_options.LanAddresses);

        foreach (var address in addresses)
        {
            kestrel.Listen(address, _options.Port, listen =>
            {
                listen.Protocols = HttpProtocols.Http1;
                listen.Use(next => async connection =>
                {
                    var source = SourceAddress.Key((connection.RemoteEndPoint as IPEndPoint)?.Address);
                    using var lease = _connections.TryEnter(source, connection.Abort);
                    if (lease is null)
                    {
                        Interlocked.Increment(ref _connectionsRefused);
                        connection.Abort();
                        return;
                    }
                    _leases[connection.ConnectionId] = lease;
                    if (_options.SocketSendBufferBytes > 0 && connection.Features.Get<IConnectionSocketFeature>()?.Socket is { } socket)
                    {
                        try
                        {
                            socket.SendBufferSize = _options.SocketSendBufferBytes;
                        }
                        catch (Exception e) when (e is SocketException or ObjectDisposedException)
                        {
                            // The connection is already gone, or the system refused the size. The default stays.
                        }
                    }
                    try
                    {
                        await next(connection);
                    }
                    finally
                    {
                        _leases.TryRemove(connection.ConnectionId, out _);
                    }
                });
                listen.UseHttps(https);
                _listeners.Add(listen);
            });
        }
    }

    private async Task HandleAsync(HttpContext context)
    {
        try
        {
            await RouteAsync(context);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            // The client went away.
        }
        catch (Microsoft.AspNetCore.Http.BadHttpRequestException e) when (!context.Response.HasStarted)
        {
            // Kestrel enforced a limit while the body was being read: too large, too slow, or malformed framing.
            await HttpErrors.Write(context, e.StatusCode, HttpErrors.BadRequest);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            // A file closed by revocation mid-transfer ends here too. If a response has started, the only thing left is to cut it.
            if (context.Response.HasStarted) context.Abort();
            else await HttpErrors.Write(context, StatusCodes.Status500InternalServerError, BridgeError.Internal);
        }
    }

    private async Task RouteAsync(HttpContext context)
    {
        var response = context.Response;
        response.Headers.XContentTypeOptions = "nosniff";
        response.Headers.CacheControl = "no-store";
        response.Headers["Referrer-Policy"] = "no-referrer";
        response.Headers.ContentSecurityPolicy = "default-src 'none'; sandbox";

        var source = SourceAddress.Of(context.Connection.RemoteIpAddress);
        if (!_general.TryAcquire(source.Group, out var wait))
        {
            Interlocked.Increment(ref _requestsRateLimited);
            await HttpErrors.Write(context, BridgeError.RateLimited, retryAfter: wait);
            return;
        }
        if (!_policy.IsHostAllowed(context.Request.Host.Host))
        {
            Interlocked.Increment(ref _hostsRefused);
            await HttpErrors.Write(context, BridgeError.PermissionDenied);
            return;
        }
        var origin = _policy.Check([.. context.Request.Headers.Origin.OfType<string>()]);
        if (!origin.Allowed)
        {
            Interlocked.Increment(ref _originsRefused);
            await HttpErrors.Write(context, BridgeError.PermissionDenied);
            return;
        }
        if (origin.Origin is { } allowedOrigin) AddCors(context, allowedOrigin);

        if (HttpMethods.IsOptions(context.Request.Method))
        {
            // Only a browser preflight from an allowed origin is answered. Anything else has no OPTIONS.
            if (origin.Origin is null || !context.Request.Headers.ContainsKey("Access-Control-Request-Method"))
            {
                await HttpErrors.Write(context, StatusCodes.Status405MethodNotAllowed, HttpErrors.BadRequest);
                return;
            }
            AddPreflight(context);
            response.StatusCode = StatusCodes.Status204NoContent;
            return;
        }

        var segments = (context.Request.Path.Value ?? "/").Split('/', StringSplitOptions.None);
        // A path starts with "/", so segments[0] is empty. Anything with an empty segment after that is not a route.
        if (segments.Length < 3 || segments[0].Length != 0 || segments[1] != "v1")
        {
            await HttpErrors.Write(context, StatusCodes.Status404NotFound, HttpErrors.BadRequest);
            return;
        }

        switch (segments)
        {
            case [_, _, "bridge"]:
                await Only(context, "GET", () => ServeInfo(context));
                break;
            case [_, _, "pair", "redeem"]:
                await Only(context, "POST", () => RedeemAsync(context, source));
                break;
            case [_, _, "pair", "collect"]:
                await Only(context, "POST", () => CollectAsync(context, source));
                break;
            case [_, _, "telemetry"]:
                await Only(context, "GET", () => ServeTelemetryAsync(context, source));
                break;
            case [_, _, "folders"]:
                await Only(context, "GET", () => ListFoldersAsync(context, source));
                break;
            case [_, _, "folders", var folder, "entries"] when FolderIdPattern.IsMatch(folder):
                await Only(context, "GET", () => ListEntriesAsync(context, source, folder));
                break;
            case [_, _, "folders", var folder, "files", .. var path] when FolderIdPattern.IsMatch(folder):
                await Only(context, "GET, HEAD", () => ServeFileAsync(context, source, folder, string.Join('/', path)));
                break;
            default:
                await HttpErrors.Write(context, StatusCodes.Status404NotFound, HttpErrors.BadRequest);
                break;
        }
    }

    private static async Task Only(HttpContext context, string methods, Func<Task> handler)
    {
        var allowed = methods.Split(", ");
        if (!allowed.Contains(context.Request.Method, StringComparer.Ordinal))
        {
            context.Response.Headers.Allow = methods;
            await HttpErrors.Write(context, StatusCodes.Status405MethodNotAllowed, HttpErrors.BadRequest);
            return;
        }
        await handler();
    }

    private static void AddCors(HttpContext context, string origin)
    {
        var headers = context.Response.Headers;
        headers.AccessControlAllowOrigin = origin;
        headers.Vary = "Origin";
        headers.AccessControlExposeHeaders = "Content-Range, Accept-Ranges, Content-Length, Retry-After, ETag";
    }

    private static void AddPreflight(HttpContext context)
    {
        var headers = context.Response.Headers;
        headers.AccessControlAllowMethods = "GET, HEAD, POST";
        headers.AccessControlAllowHeaders = "authorization, content-type, range, if-range";
        headers.AccessControlMaxAge = "600";
        // Chromium's private-network preflight asks for this. It is answered only for an origin on the list.
        if (context.Request.Headers["Access-Control-Request-Private-Network"] == "true") headers["Access-Control-Allow-Private-Network"] = "true";
    }

    /// <summary>Keeps the connection this request arrived on when the server is full. Called once a credential has been accepted.</summary>
    private void MarkAuthenticated(HttpContext context)
    {
        if (_leases.TryGetValue(context.Connection.Id, out var lease)) lease.MarkAuthenticated();
    }

    private static string? BearerCredential(HttpContext context)
    {
        var values = context.Request.Headers.Authorization;
        if (values.Count != 1 || values[0] is not { Length: > 7 and <= 512 } header) return null;
        return header.StartsWith("Bearer ", StringComparison.Ordinal) && !header.AsSpan(7).ContainsAny(' ', '\t') ? header[7..] : null;
    }
}
