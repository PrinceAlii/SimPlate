namespace SimPlate.FileService;

internal enum ResolveStatus { Ok, NotFound, TooManyLinks }

/// <summary>
/// Path rules for the file service. A device sends a relative path made of plain names. This class rejects
/// anything else, and resolves symbolic links and junctions by hand so the real location can be compared
/// with the selected folder.
/// </summary>
internal static class PathGuard
{
    public const int MaxPathLength = 1024;
    public const int MaxSegments = 32;
    public const int MaxSegmentLength = 255;
    public const int MaxLinkHops = 40;

    private static readonly HashSet<string> ReservedNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "CON", "PRN", "AUX", "NUL",
        "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    };

    public static StringComparison PathComparison =>
        OperatingSystem.IsWindows() || OperatingSystem.IsMacOS() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    /// <summary>
    /// Splits a device-supplied relative path into plain names. The empty string is the folder itself.
    /// Rejects absolute and drive paths, dot segments, backslashes, colons (drive letters and alternate data
    /// streams), wildcards, control characters, names Windows would rewrite, and reserved device names.
    /// </summary>
    public static bool TryParseRelative(string? relative, out string[] segments)
    {
        segments = [];
        if (relative is null || relative.Length > MaxPathLength) return false;
        if (relative.Length == 0) return true;
        var parts = relative.Split('/');
        if (parts.Length > MaxSegments) return false;
        if (!parts.All(IsPlainName)) return false;
        segments = parts;
        return true;
    }

    private static bool IsPlainName(string name)
    {
        if (name.Length is 0 or > MaxSegmentLength) return false;
        if (name is "." or "..") return false;
        if (name[^1] is ' ' or '.') return false;
        if (name.Any(c => c < 0x20 || c == 0x7F || c is '\\' or ':' or '*' or '?' or '"' or '<' or '>' or '|')) return false;
        var stem = name.Split('.')[0].TrimEnd(' ');
        return !ReservedNames.Contains(stem);
    }

    /// <summary>True when <paramref name="path"/> is <paramref name="root"/> or lies inside it. Compares whole names, so /data2 is not inside /data.</summary>
    public static bool IsUnder(string root, string path)
    {
        var r = root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (!path.StartsWith(r, PathComparison)) return false;
        return path.Length == r.Length || path[r.Length] == Path.DirectorySeparatorChar || path[r.Length] == Path.AltDirectorySeparatorChar;
    }

    /// <summary>
    /// The real location of an absolute path: every link on the way is followed, so the result contains
    /// none. A link to a missing target, or more than <see cref="MaxLinkHops"/> links, is not resolved.
    /// </summary>
    public static (ResolveStatus Status, string Path) Resolve(string absolutePath)
    {
        var fsRoot = Path.GetPathRoot(absolutePath) ?? throw new ArgumentException("the path is not absolute", nameof(absolutePath));
        var pending = new LinkedList<string>(Split(absolutePath[fsRoot.Length..]));
        var current = fsRoot;
        var hops = 0;
        while (pending.First is { } node)
        {
            pending.RemoveFirst();
            var part = node.Value;
            if (part.Length == 0 || part == ".") continue;
            if (part == "..")
            {
                current = Directory.GetParent(current)?.FullName ?? fsRoot;
                continue;
            }

            var candidate = Path.Combine(current, part);
            FileSystemInfo info = Directory.Exists(candidate) ? new DirectoryInfo(candidate) : new FileInfo(candidate);
            string? link;
            try
            {
                link = info.LinkTarget;
            }
            catch (IOException)
            {
                return (ResolveStatus.NotFound, candidate);
            }
            if (link is not null)
            {
                if (++hops > MaxLinkHops) return (ResolveStatus.TooManyLinks, candidate);
                var target = Path.IsPathRooted(link) ? link : Path.Combine(current, link);
                var targetRoot = Path.GetPathRoot(target) ?? fsRoot;
                var names = Split(target[targetRoot.Length..]);
                for (var i = names.Count - 1; i >= 0; i--) pending.AddFirst(names[i]);
                current = targetRoot;
                continue;
            }
            if (!info.Exists) return (ResolveStatus.NotFound, candidate);
            current = candidate;
        }
        return (ResolveStatus.Ok, current);
    }

    private static List<string> Split(string path) =>
        [.. path.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)];
}
