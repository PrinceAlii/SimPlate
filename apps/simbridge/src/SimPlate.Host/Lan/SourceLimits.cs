using System.Net;
using System.Net.Sockets;

namespace SimPlate.Host.Lan;

/// <summary>
/// The two keys a caller is counted under. <see cref="Group"/> is for the request and connection limiters, which exist to bound load.
/// <see cref="Address"/> is for the pairing and credential failure counters, which exist to slow guessing and which refuse a source
/// once it has failed too often. Those must not share a key across hosts, or one host on a home network can lock the others out.
/// </summary>
public readonly record struct RequestSource(string Group, string Address);

/// <summary>
/// The keys for a caller, from the address of the socket peer, read from the connection and never from a header. An IPv4-mapped
/// IPv6 address is the IPv4 address. <see cref="Key"/> reduces an IPv6 address to its /64 prefix, because a host that can choose
/// its address inside a /64 could otherwise dodge a limit by rotating it. <see cref="Exact"/> keeps the whole address.
/// </summary>
public static class SourceAddress
{
    /// <summary>The prefix of a grouped IPv6 key, so a limiter can tell that one key stands for a whole /64.</summary>
    public const string GroupPrefix = "v6:";

    public static RequestSource Of(IPAddress? address) => new(Key(address), Exact(address));

    public static string Key(IPAddress? address)
    {
        if (address is null) return "unknown";
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (address.AddressFamily != AddressFamily.InterNetworkV6) return address.ToString();
        var prefix = address.GetAddressBytes().AsSpan(0, 8);
        return GroupPrefix + Convert.ToHexStringLower(prefix);
    }

    /// <summary>One key per address. An IPv6 key never equals a <see cref="Key"/> result, so the two kinds of counter cannot collide.</summary>
    public static string Exact(IPAddress? address)
    {
        if (address is null) return "unknown";
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        return address.AddressFamily == AddressFamily.InterNetworkV6 ? "v6a:" + Convert.ToHexStringLower(address.GetAddressBytes()) : address.ToString();
    }
}

/// <summary>
/// A token bucket per source key, in memory, and bounded. Time comes from the <see cref="TimeProvider"/>, so a test moves it.
/// When the table is full, a source whose bucket has refilled is dropped first, because dropping it costs nothing, then the
/// one not seen for longest. A key that stands for a whole IPv6 prefix (<see cref="SourceAddress.GroupPrefix"/>) is shared by every
/// host in the prefix, so its burst and refill rate are <paramref name="groupMultiplier"/> times those of a single address.
/// </summary>
public sealed class SourceRateLimiter(RateLimit limit, int maxSources, TimeProvider clock, int groupMultiplier = 1)
{
    private sealed class Bucket(double tokens, long stamp, int scale)
    {
        public double Tokens { get; set; } = tokens;

        public long Stamp { get; set; } = stamp;

        /// <summary>How many single-address allowances this bucket stands for.</summary>
        public int Scale { get; } = scale;
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, Bucket> _buckets = new(StringComparer.Ordinal);
    private readonly double _perTick = 1.0 / (limit.RefillInterval.Ticks * (double)clock.TimestampFrequency / TimeSpan.TicksPerSecond);

    /// <summary>Takes one token for <paramref name="source"/>. Returns false, with the time until a token is available, when there is none.</summary>
    public bool TryAcquire(string source, out TimeSpan retryAfter)
    {
        lock (_gate)
        {
            var now = clock.GetTimestamp();
            if (!_buckets.TryGetValue(source, out var bucket))
            {
                if (_buckets.Count >= maxSources) Evict(now);
                var scale = source.StartsWith(SourceAddress.GroupPrefix, StringComparison.Ordinal) ? Math.Max(1, groupMultiplier) : 1;
                bucket = new Bucket(limit.Burst * scale, now, scale);
                _buckets[source] = bucket;
            }
            Refill(bucket, now);
            if (bucket.Tokens >= 1)
            {
                bucket.Tokens -= 1;
                retryAfter = TimeSpan.Zero;
                return true;
            }
            var missing = (1 - bucket.Tokens) / (_perTick * bucket.Scale);
            retryAfter = clock.GetElapsedTime(0, (long)Math.Ceiling(missing));
            return false;
        }
    }

    public int TrackedSources
    {
        get
        {
            lock (_gate) return _buckets.Count;
        }
    }

    private void Refill(Bucket bucket, long now)
    {
        var elapsed = Math.Max(0, now - bucket.Stamp);
        bucket.Tokens = Math.Min((double)limit.Burst * bucket.Scale, bucket.Tokens + elapsed * _perTick * bucket.Scale);
        bucket.Stamp = now;
    }

    private void Evict(long now)
    {
        string? victim = null;
        var victimAge = long.MinValue;
        foreach (var (key, bucket) in _buckets)
        {
            Refill(bucket, now);
            if (bucket.Tokens >= (double)limit.Burst * bucket.Scale)
            {
                _buckets.Remove(key);
                return;
            }
        }
        foreach (var (key, bucket) in _buckets)
        {
            var age = now - bucket.Stamp;
            if (age > victimAge)
            {
                victim = key;
                victimAge = age;
            }
        }
        if (victim is not null) _buckets.Remove(victim);
    }
}

/// <summary>
/// Counts open connections per source and in all. The count is taken before the TLS handshake, so a flood of half-open connections is
/// refused cheaply. A source may hold <c>perSource</c> connections, and a key that stands for a whole IPv6 prefix may hold
/// <c>groupMultiplier</c> times that.
/// </summary>
/// <remarks>
/// When the server is full, a new connection does not wait for a slot: it takes the slot of the oldest connection that has not
/// authenticated (<see cref="ConnectionLease.MarkAuthenticated"/>), and that connection is aborted. Connections that have presented a
/// valid credential are never dropped to make room. So a host, or several hosts with many addresses, that hold connections open
/// without authenticating cannot keep a paired device out: they would have to reconnect faster than devices arrive, and every
/// reconnect costs them the slot they held. When every connection is authenticated, a new one is refused.
/// </remarks>
public sealed class ConnectionGate(int perSource, int total, int groupMultiplier = 1)
{
    private readonly object _gate = new();
    private readonly Dictionary<string, int> _open = new(StringComparer.Ordinal);
    private readonly Dictionary<long, ConnectionLease> _leases = [];
    private long _sequence;
    private long _evicted;

    public int OpenConnections
    {
        get
        {
            lock (_gate) return _leases.Count;
        }
    }

    /// <summary>Connections dropped so that a new one could be admitted.</summary>
    public long Evicted => Interlocked.Read(ref _evicted);

    /// <summary>
    /// Returns a lease to dispose when the connection ends, or null when the source is over its limit or every connection is authenticated.
    /// <paramref name="abort"/> ends this connection. It runs, outside the gate's lock, when the connection is dropped for a newer one.
    /// </summary>
    public ConnectionLease? TryEnter(string source, Action? abort = null)
    {
        ConnectionLease? victim = null;
        ConnectionLease lease;
        lock (_gate)
        {
            _open.TryGetValue(source, out var count);
            var limit = source.StartsWith(SourceAddress.GroupPrefix, StringComparison.Ordinal) ? perSource * Math.Max(1, groupMultiplier) : perSource;
            if (count >= limit) return null;
            if (_leases.Count >= total)
            {
                victim = Oldest();
                if (victim is null) return null;
                Release(victim);
                victim.Dropped = true;
                Interlocked.Increment(ref _evicted);
            }
            lease = new ConnectionLease(this, source, ++_sequence, abort);
            _leases[lease.Sequence] = lease;
            _open[source] = _open.GetValueOrDefault(source) + 1;
        }
        if (victim is not null) victim.Abort();
        return lease;
    }

    /// <summary>The oldest lease that has not authenticated. Caller holds the lock.</summary>
    private ConnectionLease? Oldest()
    {
        ConnectionLease? oldest = null;
        foreach (var lease in _leases.Values)
            if (!lease.Authenticated && (oldest is null || lease.Sequence < oldest.Sequence)) oldest = lease;
        return oldest;
    }

    /// <summary>Frees the lease's slot once. Caller holds the lock.</summary>
    private void Release(ConnectionLease lease)
    {
        if (!_leases.Remove(lease.Sequence)) return;
        if (!_open.TryGetValue(lease.Source, out var count)) return;
        if (count <= 1) _open.Remove(lease.Source);
        else _open[lease.Source] = count - 1;
    }

    internal void Leave(ConnectionLease lease)
    {
        lock (_gate) Release(lease);
    }

    internal void Authenticate(ConnectionLease lease)
    {
        lock (_gate) lease.Authenticated = true;
    }
}

/// <summary>One connection's slot in a <see cref="ConnectionGate"/>. Dispose it when the connection ends.</summary>
public sealed class ConnectionLease : IDisposable
{
    private readonly ConnectionGate _gate;
    private readonly Action? _abort;

    internal ConnectionLease(ConnectionGate gate, string source, long sequence, Action? abort)
    {
        _gate = gate;
        Source = source;
        Sequence = sequence;
        _abort = abort;
    }

    internal string Source { get; }

    internal long Sequence { get; }

    internal bool Authenticated { get; set; }

    /// <summary>True once the gate dropped this connection for a newer one.</summary>
    public bool Dropped { get; internal set; }

    /// <summary>Call after the connection has presented a valid credential. It is then kept when the server is full.</summary>
    public void MarkAuthenticated() => _gate.Authenticate(this);

    internal void Abort()
    {
        try
        {
            _abort?.Invoke();
        }
        catch (Exception e) when (e is ObjectDisposedException or InvalidOperationException or IOException)
        {
            // The connection is already gone. Its slot was freed either way.
        }
    }

    public void Dispose() => _gate.Leave(this);
}
