using System.Net;

namespace SimPlate.Host.Lan;

/// <summary>
/// Which browser origins and host names the server accepts. A browser always sends <c>Origin</c> on a WebSocket and on a
/// cross-origin request, so an exact match against a short list is the check. A native client sends none.
/// </summary>
public sealed class OriginPolicy
{
    private readonly HashSet<string> _origins;
    private readonly HashSet<string> _hosts;

    public OriginPolicy(IEnumerable<string> allowedOrigins, IEnumerable<string> allowedHostNames)
    {
        _origins = new HashSet<string>(allowedOrigins.Select(o => Normalize(o) ?? throw new ArgumentException("not an origin", nameof(allowedOrigins))), StringComparer.Ordinal);
        _hosts = new HashSet<string>(allowedHostNames.Select(h => h.Trim().TrimEnd('.').ToLowerInvariant()), StringComparer.Ordinal);
    }

    public bool HasAllowedOrigins => _origins.Count > 0;

    /// <summary>
    /// The decision for the <c>Origin</c> header values of a request. No header is allowed (a native client, judged by its
    /// credential). Exactly one header must match an allowed origin. Several headers, <c>null</c>, or anything else is refused.
    /// </summary>
    public OriginDecision Check(IReadOnlyList<string> originHeaders)
    {
        if (originHeaders.Count == 0) return new OriginDecision(true, null);
        if (originHeaders.Count > 1) return new OriginDecision(false, null);
        var origin = Normalize(originHeaders[0]);
        return origin is not null && _origins.Contains(origin) ? new OriginDecision(true, origin) : new OriginDecision(false, null);
    }

    /// <summary>True for <c>localhost</c>, an IP address, or a listed name. Anything else is a name the bridge was not given.</summary>
    public bool IsHostAllowed(string? host)
    {
        if (string.IsNullOrEmpty(host)) return false;
        var name = host.Trim().TrimEnd('.').ToLowerInvariant();
        if (name.StartsWith('[') && name.EndsWith(']')) name = name[1..^1];
        return name == "localhost" || IPAddress.TryParse(name, out _) || _hosts.Contains(name);
    }

    /// <summary>Lower-case <c>scheme://host[:port]</c> with the default port dropped, or null when the text is not a plain http or https origin.</summary>
    public static string? Normalize(string? origin)
    {
        if (string.IsNullOrEmpty(origin) || origin.Length > 256) return null;
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri)) return null;
        if (uri.Scheme is not ("http" or "https")) return null;
        if (uri.UserInfo.Length > 0 || uri.Query.Length > 0 || uri.Fragment.Length > 0 || uri.AbsolutePath != "/") return null;
        if (origin.EndsWith('/')) return null;
        var host = uri.IdnHost.ToLowerInvariant();
        if (host.Length == 0) return null;
        if (host.Contains(':')) host = "[" + host.Trim('[', ']') + "]";
        return uri.IsDefaultPort ? $"{uri.Scheme}://{host}" : $"{uri.Scheme}://{host}:{uri.Port}";
    }
}

/// <summary><see cref="Origin"/> is the normalized origin to echo in CORS headers, set only when the request carried an allowed one.</summary>
public readonly record struct OriginDecision(bool Allowed, string? Origin);
