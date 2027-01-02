using System.Net;
using System.Net.Sockets;

namespace SimPlate.Host.Lan;

/// <summary>A token bucket: <see cref="Burst"/> requests at once, then one every <see cref="RefillInterval"/>.</summary>
public readonly record struct RateLimit(int Burst, TimeSpan RefillInterval);

/// <summary>
/// Settings for the LAN server. The defaults listen on the loopback address only. A private network interface is used only
/// when its address is listed in <see cref="LanAddresses"/>, so the bridge never listens on every interface.
/// </summary>
public sealed record LanServerOptions
{
    /// <summary>
    /// TCP port for every listener. Clients store the bridge's address, so a fixed port keeps pairing working across restarts.
    /// 0 picks a free port per listener and binds the IPv4 loopback address only. Tests use it.
    /// </summary>
    public int Port { get; init; } = 47651;

    /// <summary>
    /// Private interface addresses to listen on in addition to loopback. Each must be an IPv4 address in 10/8, 172.16/12,
    /// 192.168/16 or 169.254/16, or an IPv6 unique-local (fc00::/7) or link-local address. A wildcard, a public address and
    /// a loopback address are refused.
    /// </summary>
    public IReadOnlyList<IPAddress> LanAddresses { get; init; } = [];

    /// <summary>
    /// Origins a browser page may call from, such as <c>https://app.example</c>. A request with an <c>Origin</c> header that is not
    /// listed is refused, including <c>null</c>. A request with no <c>Origin</c> header (a native client) is judged by its credential.
    /// Empty by default, so no browser page is accepted until the pilot's hosted origin or the connector origin is decided.
    /// </summary>
    public IReadOnlyList<string> AllowedOrigins { get; init; } = [];

    /// <summary>
    /// Host names a client may use besides <c>localhost</c> and IP addresses, for example this machine's name. A request for any
    /// other <c>Host</c> is refused, which stops a DNS-rebinding page from reaching the bridge under its own name.
    /// </summary>
    public IReadOnlyList<string> AllowedHostNames { get; init; } = [];

    /// <summary>
    /// Kernel send buffer per connection, in bytes. It bounds how much telemetry can sit unread in the operating system for a client that
    /// stopped reading, which would otherwise defeat latest-wins delivery by holding seconds of old positions. 0 leaves the system default.
    /// </summary>
    public int SocketSendBufferBytes { get; init; } = 256 * 1024;

    /// <summary>Bytes a pairing request body may carry.</summary>
    public int MaxBodyBytes { get; init; } = 4096;

    /// <summary>
    /// Connections open in all. A new connection past this takes the place of the oldest one that has not authenticated, and is refused only
    /// when every connection has.
    /// </summary>
    public int MaxConcurrentConnections { get; init; } = 128;

    /// <summary>Connections one source address may hold open. A source that exceeds it is disconnected before the TLS handshake.</summary>
    public int MaxConnectionsPerSource { get; init; } = 16;

    /// <summary>Open telemetry sockets, and per device. Further connections get 429.</summary>
    public int MaxTelemetryClients { get; init; } = 16;

    public int MaxTelemetryClientsPerDevice { get; init; } = 4;

    /// <summary>Time a client has to accept one telemetry message before the socket is closed. A slow client is never waited for beyond this.</summary>
    public TimeSpan TelemetrySendTimeout { get; init; } = TimeSpan.FromSeconds(5);

    /// <summary>WebSocket ping interval, and how long a peer has to answer it.</summary>
    public TimeSpan TelemetryKeepAlive { get; init; } = TimeSpan.FromSeconds(15);

    public TimeSpan TelemetryKeepAliveTimeout { get; init; } = TimeSpan.FromSeconds(30);

    /// <summary>Control messages a telemetry client may send: a burst, then one per interval.</summary>
    public RateLimit TelemetryControlMessages { get; init; } = new(5, TimeSpan.FromSeconds(1));

    /// <summary>Limits per source address (the socket peer, never a forwarded header). IPv6 sources are grouped by /64, see <see cref="PrefixLimitMultiplier"/>.</summary>
    public RateLimit RedeemLimit { get; init; } = new(5, TimeSpan.FromSeconds(10));

    /// <summary>Collect is polled while the pilot approves, so it allows a steady rate.</summary>
    public RateLimit CollectLimit { get; init; } = new(20, TimeSpan.FromSeconds(1));

    public RateLimit SocketConnectLimit { get; init; } = new(10, TimeSpan.FromSeconds(2));

    /// <summary>Every other request, including preflights and the chart endpoints. Range requests for a large PDF arrive in bursts.</summary>
    public RateLimit GeneralLimit { get; init; } = new(120, TimeSpan.FromMilliseconds(50));

    /// <summary>
    /// How many single-address allowances a whole IPv6 /64 gets from the request and connection limiters. One host owns a /64 and could
    /// rotate addresses inside it, so the limiters count the prefix. On a home network every device shares that prefix, so the allowance is
    /// larger than for one IPv4 address. The pairing and credential failure counters are not grouped: each address has its own.
    /// </summary>
    public int PrefixLimitMultiplier { get; init; } = 4;

    /// <summary>Source addresses the limiters remember. Past that, idle sources are dropped first, then the oldest.</summary>
    public int MaxTrackedSources { get; init; } = 4096;

    /// <summary>Throws <see cref="ArgumentException"/> for a setting the server must not start with.</summary>
    public void Validate()
    {
        if (Port is < 0 or > 65535) throw new ArgumentException("the port is out of range", nameof(Port));
        foreach (var address in LanAddresses)
        {
            if (!IsPrivateInterfaceAddress(address)) throw new ArgumentException("a LAN address must be a private interface address", nameof(LanAddresses));
        }
        foreach (var origin in AllowedOrigins)
        {
            if (OriginPolicy.Normalize(origin) is null) throw new ArgumentException("an allowed origin must be a scheme, host and optional port", nameof(AllowedOrigins));
        }
        foreach (var name in AllowedHostNames)
        {
            if (Uri.CheckHostName(name) != UriHostNameType.Dns) throw new ArgumentException("an allowed host name must be a DNS name", nameof(AllowedHostNames));
        }
        if (SocketSendBufferBytes is not 0 and (< 4096 or > 4 * 1024 * 1024)) throw new ArgumentException("the send buffer is out of range", nameof(SocketSendBufferBytes));
        if (MaxBodyBytes is < 256 or > 65536) throw new ArgumentException("the body limit is out of range", nameof(MaxBodyBytes));
        foreach (var limit in new[] { RedeemLimit, CollectLimit, SocketConnectLimit, GeneralLimit, TelemetryControlMessages })
        {
            if (limit.Burst < 1 || limit.RefillInterval <= TimeSpan.Zero) throw new ArgumentException("a rate limit needs a burst of at least 1 and a positive interval");
        }
        if (MaxConcurrentConnections < 1 || MaxConnectionsPerSource < 1 || MaxTelemetryClients < 1 || MaxTelemetryClientsPerDevice < 1 || MaxTrackedSources < 1 || PrefixLimitMultiplier < 1)
            throw new ArgumentException("a limit must be at least 1");
        if (TelemetrySendTimeout <= TimeSpan.Zero || TelemetryKeepAlive <= TimeSpan.Zero || TelemetryKeepAliveTimeout <= TimeSpan.Zero)
            throw new ArgumentException("a timeout must be positive");
    }

    /// <summary>True for an address on a private network that a LAN client could reach. Wildcard, loopback and public addresses are false.</summary>
    public static bool IsPrivateInterfaceAddress(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (IPAddress.IsLoopback(address) || address.Equals(IPAddress.Any) || address.Equals(IPAddress.IPv6Any)) return false;
        var bytes = address.GetAddressBytes();
        return address.AddressFamily switch
        {
            AddressFamily.InterNetwork => bytes[0] == 10
                || (bytes[0] == 172 && bytes[1] is >= 16 and <= 31)
                || (bytes[0] == 192 && bytes[1] == 168)
                || (bytes[0] == 169 && bytes[1] == 254),
            AddressFamily.InterNetworkV6 => (bytes[0] & 0xFE) == 0xFC || address.IsIPv6LinkLocal,
            _ => false,
        };
    }
}
