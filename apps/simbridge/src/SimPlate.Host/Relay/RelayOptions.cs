namespace SimPlate.Host.Relay;

/// <summary>
/// Settings for the relay uplink. The uplink is off unless <see cref="Enabled"/> is set, and even then it sends nothing until an
/// <see cref="IRelayPayloadProtector"/> is supplied, which needs the end-to-end protocol (DR-0003, open).
/// </summary>
public sealed record RelayOptions
{
    public bool Enabled { get; init; }

    /// <summary>
    /// Origin of the relay service, for example <c>https://relay.example</c>. It must be https. Plain http is accepted for a loopback
    /// address only, for a relay running on the same machine during development.
    /// </summary>
    public Uri? BaseUri { get; init; }

    /// <summary>
    /// Frames and bytes the uplink sends per second. The relay closes the bridge socket over 50 frames or 256 KiB a second, with a
    /// burst of 100 and 1 MiB, so these stay under it. Telemetry beyond the budget is replaced by newer telemetry, not queued.
    /// </summary>
    public int MaxFramesPerSecond { get; init; } = 40;

    public int MaxBytesPerSecond { get; init; } = 200 * 1024;

    /// <summary>Delay before the first reconnect. It doubles, with jitter, up to <see cref="ReconnectMax"/>. The relay allows a burst of 10 connects, then one every 6 seconds.</summary>
    public TimeSpan ReconnectMin { get; init; } = TimeSpan.FromSeconds(2);

    public TimeSpan ReconnectMax { get; init; } = TimeSpan.FromSeconds(60);

    /// <summary>Delay after the relay refuses with 429 or closes with 4003, unless it says how long to wait.</summary>
    public TimeSpan RateLimitedDelay { get; init; } = TimeSpan.FromSeconds(30);

    /// <summary>A session that stays up this long counts as healthy and resets the reconnect delay.</summary>
    public TimeSpan HealthySession { get; init; } = TimeSpan.FromSeconds(30);

    public TimeSpan RequestTimeout { get; init; } = TimeSpan.FromSeconds(15);

    /// <summary>Time one frame may take to be accepted by the relay before the socket is dropped and reconnected.</summary>
    public TimeSpan SendTimeout { get; init; } = TimeSpan.FromSeconds(10);

    public TimeSpan KeepAlive { get; init; } = TimeSpan.FromSeconds(20);

    public TimeSpan KeepAliveTimeout { get; init; } = TimeSpan.FromSeconds(30);

    public void Validate()
    {
        if (!Enabled) return;
        if (BaseUri is not { IsAbsoluteUri: true } uri || uri.AbsolutePath != "/" || uri.Query.Length > 0 || uri.UserInfo.Length > 0)
            throw new ArgumentException("the relay address must be an origin", nameof(BaseUri));
        if (uri.Scheme != "https" && !(uri.Scheme == "http" && uri.IsLoopback))
            throw new ArgumentException("the relay address must be https, or http on a loopback address", nameof(BaseUri));
        if (MaxFramesPerSecond < 1 || MaxBytesPerSecond < 1024) throw new ArgumentException("the relay send budget is too small");
        if (ReconnectMin <= TimeSpan.Zero || ReconnectMax < ReconnectMin || RateLimitedDelay <= TimeSpan.Zero
            || RequestTimeout <= TimeSpan.Zero || SendTimeout <= TimeSpan.Zero || KeepAlive <= TimeSpan.Zero || KeepAliveTimeout <= TimeSpan.Zero)
            throw new ArgumentException("a relay timeout must be positive");
    }
}
