using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using SimPlate.Core;
using SimPlate.Core.Pairing;

namespace SimPlate.FileService;

/// <summary>A folder the pilot chose. <see cref="Id"/> is opaque. Devices never see the folder's location.</summary>
public sealed record SharedFolder(string Id, string Name);

public sealed record FileEntry(string Name, bool IsDirectory, long? Length, DateTimeOffset LastModified);

/// <summary>
/// An open file. The caller disposes it. It belongs to one device: when that device is revoked the service cancels
/// <see cref="Revoked"/> and then disposes it, and the next read on <see cref="Content"/> throws <see cref="ObjectDisposedException"/>.
/// </summary>
/// <remarks>
/// Closing the file only stops a transfer that reads the file again. A transfer whose write to the client is blocked never does, so the
/// caller that is sending the file must also end the transfer when <see cref="Revoked"/> is cancelled.
/// </remarks>
public sealed class FileReadHandle(FileStream content, string name, DateTimeOffset lastModified) : IDisposable
{
    // Never disposed: it has no timer or wait handle, and a Cancel that races a Dispose would throw.
    private readonly CancellationTokenSource _revoked = new();

    public FileStream Content { get; } = content;

    /// <summary>Cancelled, before the file is closed, when the device that opened the file is revoked. It is not cancelled when the caller disposes the handle.</summary>
    public CancellationToken Revoked => _revoked.Token;

    internal void Revoke() => _revoked.Cancel();

    internal Action<FileReadHandle>? Released { get; set; }

    public string Name { get; } = name;

    public long Length => Content.Length;

    public DateTimeOffset LastModified { get; } = lastModified;

    public void Dispose()
    {
        Content.Dispose();
        var released = Released;
        Released = null;
        released?.Invoke(this);
    }
}

public sealed record FileServiceOptions
{
    /// <summary>Extensions that may be listed and read, with the dot, compared without case. Null allows every file in a selected folder.</summary>
    public IReadOnlyCollection<string>? AllowedExtensions { get; init; }

    public int MaxListEntries { get; init; } = 5000;

    /// <summary>Test seam: runs just before the resolved file is opened.</summary>
    internal Action? BeforeOpen { get; init; }

    /// <summary>Test seam: runs just after the file is opened and before it is checked.</summary>
    internal Action? AfterOpen { get; init; }
}

/// <summary>
/// Read-only access to the folders the pilot selected (R3.6). There is no write, rename or delete here.
/// Every request names a folder id and a relative path, is authenticated against the current pairing state,
/// and is resolved to a real location that must lie inside the selected folder.
/// </summary>
/// <remarks>
/// A link inside a folder may point elsewhere inside it. A link that leaves the folder, or points at a missing
/// target, is refused. The real location is checked before the file is opened, and again after, so a swap
/// between check and open is caught. A process that can write inside the selected folder can still race the
/// second check. After the open, the operating system is asked which file the handle refers to, and that file must lie
/// inside the folder, so a link swapped in for the open and swapped back after it does not pass. See <see cref="HandlePath"/>.
/// When the service is given an authenticator that reports revocations (the pairing service does), the files a device has
/// open are closed when that device is revoked, so a revoked device does not keep reading a file it opened earlier.
/// Windows junctions and reparse points are handled through <see cref="FileSystemInfo.LinkTarget"/> and have
/// not been run on Windows.
/// </remarks>
public sealed class ChartFileService
{
    private sealed record Root(SharedFolder Folder, string RealPath);

    private readonly IDeviceAuthenticator _authenticator;
    private readonly FileServiceOptions _options;
    private readonly HashSet<string>? _extensions;
    private readonly object _gate = new();
    private readonly Dictionary<string, Root> _roots = new(StringComparer.Ordinal);
    private readonly Dictionary<string, HashSet<FileReadHandle>> _open = new(StringComparer.Ordinal);
    private readonly HashSet<string> _revoked = new(StringComparer.Ordinal);

    public ChartFileService(IDeviceAuthenticator authenticator, FileServiceOptions? options = null)
    {
        _authenticator = authenticator;
        _options = options ?? new FileServiceOptions();
        _extensions = _options.AllowedExtensions is { } e ? new HashSet<string>(e, StringComparer.OrdinalIgnoreCase) : null;
        if (authenticator is IRevocationSource source) source.DeviceRevoked += id => CloseDevice(id);
    }

    // Windows side: the pilot selects folders.

    /// <summary>Selects a folder. The folder must exist and must not be a drive or filesystem root.</summary>
    public BridgeResult<SharedFolder> AddFolder(string path)
    {
        if (!Path.IsPathFullyQualified(path)) return BridgeResult<SharedFolder>.Fail(BridgeError.PermissionDenied);
        var (status, real) = PathGuard.Resolve(Path.GetFullPath(path));
        if (status != ResolveStatus.Ok || !Directory.Exists(real)) return BridgeResult<SharedFolder>.Fail(BridgeError.AssetMissing);
        if (string.Equals(Path.GetPathRoot(real), real, StringComparison.Ordinal)) return BridgeResult<SharedFolder>.Fail(BridgeError.PermissionDenied);

        var id = Base64Url.EncodeToString(SHA256.HashData(Encoding.UTF8.GetBytes(real)))[..16];
        var folder = new SharedFolder(id, new DirectoryInfo(real).Name);
        lock (_gate) _roots[id] = new Root(folder, real);
        return BridgeResult<SharedFolder>.Ok(folder);
    }

    public bool RemoveFolder(string folderId)
    {
        lock (_gate) return _roots.Remove(folderId);
    }

    public IReadOnlyList<SharedFolder> Folders
    {
        get
        {
            lock (_gate) return [.. _roots.Values.Select(r => r.Folder)];
        }
    }

    // Device side. Each call carries the device credential.

    public BridgeResult<IReadOnlyList<SharedFolder>> ListFolders(string? credential, string sourceKey)
    {
        var auth = _authenticator.Authenticate(credential, sourceKey);
        return auth.IsAuthorized ? BridgeResult<IReadOnlyList<SharedFolder>>.Ok(Folders) : BridgeResult<IReadOnlyList<SharedFolder>>.Fail(auth.Error!);
    }

    public BridgeResult<IReadOnlyList<FileEntry>> List(string? credential, string sourceKey, string folderId, string relativePath)
    {
        var auth = _authenticator.Authenticate(credential, sourceKey);
        if (!auth.IsAuthorized) return BridgeResult<IReadOnlyList<FileEntry>>.Fail(auth.Error!);

        var located = Locate(folderId, relativePath, out var root);
        if (located.Error is not null) return BridgeResult<IReadOnlyList<FileEntry>>.Fail(located.Error);
        var directory = located.Value!;
        if (!Directory.Exists(directory)) return BridgeResult<IReadOnlyList<FileEntry>>.Fail(BridgeError.AssetMissing);

        var entries = new List<FileEntry>();
        try
        {
            foreach (var info in new DirectoryInfo(directory).EnumerateFileSystemInfos())
            {
                if (entries.Count >= _options.MaxListEntries) break;
                var (status, real) = PathGuard.Resolve(info.FullName);
                if (status != ResolveStatus.Ok || !PathGuard.IsUnder(root!.RealPath, real)) continue;
                if (Directory.Exists(real))
                {
                    entries.Add(new FileEntry(info.Name, true, null, new DirectoryInfo(real).LastWriteTimeUtc));
                    continue;
                }
                if (!Allowed(info.Name) || !Allowed(real)) continue;
                var file = new FileInfo(real);
                entries.Add(new FileEntry(info.Name, false, file.Length, file.LastWriteTimeUtc));
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return BridgeResult<IReadOnlyList<FileEntry>>.Fail(BridgeError.PermissionDenied);
        }
        entries.Sort((a, b) => string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase));
        return BridgeResult<IReadOnlyList<FileEntry>>.Ok(entries);
    }

    public BridgeResult<FileReadHandle> Open(string? credential, string sourceKey, string folderId, string relativePath)
    {
        var auth = _authenticator.Authenticate(credential, sourceKey);
        if (!auth.IsAuthorized) return BridgeResult<FileReadHandle>.Fail(auth.Error!);

        var located = Locate(folderId, relativePath, out var root);
        if (located.Error is not null) return BridgeResult<FileReadHandle>.Fail(located.Error);
        var real = located.Value!;
        if (!File.Exists(real)) return BridgeResult<FileReadHandle>.Fail(BridgeError.AssetMissing);
        if (!Allowed(real) || !Allowed(relativePath)) return BridgeResult<FileReadHandle>.Fail(BridgeError.PermissionDenied);

        FileStream? stream = null;
        try
        {
            // Open the resolved path, which has no links in it, then check that it still resolves to the same place.
            _options.BeforeOpen?.Invoke();
            stream = new FileStream(real, new FileStreamOptions
            {
                Mode = FileMode.Open,
                Access = FileAccess.Read,
                Share = FileShare.ReadWrite | FileShare.Delete,
                Options = FileOptions.Asynchronous | FileOptions.SequentialScan,
            });
            _options.AfterOpen?.Invoke();
            var (status, again) = PathGuard.Resolve(real);
            if (status != ResolveStatus.Ok || !string.Equals(again, real, PathGuard.PathComparison) || !PathGuard.IsUnder(root!.RealPath, again))
            {
                stream.Dispose();
                return BridgeResult<FileReadHandle>.Fail(BridgeError.PermissionDenied);
            }
            // The check above says where the name points now. Ask what the handle is open on, which a swap cannot change.
            var (handleStatus, handlePath) = HandlePath.Get(stream.SafeFileHandle);
            if (handleStatus == HandlePathStatus.Failed
                || (handleStatus == HandlePathStatus.Found && (!PathGuard.IsUnder(root.RealPath, handlePath!) || !Allowed(handlePath!))))
            {
                stream.Dispose();
                return BridgeResult<FileReadHandle>.Fail(BridgeError.PermissionDenied);
            }
            var handle = new FileReadHandle(stream, Path.GetFileName(real), File.GetLastWriteTimeUtc(real));
            if (!Track(auth.Device!.DeviceId, handle))
            {
                handle.Dispose();
                return BridgeResult<FileReadHandle>.Fail(BridgeError.DeviceRevoked);
            }
            return BridgeResult<FileReadHandle>.Ok(handle);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            stream?.Dispose();
            return BridgeResult<FileReadHandle>.Fail(e is FileNotFoundException or DirectoryNotFoundException ? BridgeError.AssetMissing : BridgeError.PermissionDenied);
        }
    }

    /// <summary>
    /// Disposes every file the device has open and refuses its later opens. Runs when the device is revoked.
    /// Returns how many files were closed.
    /// </summary>
    public int CloseDevice(string deviceId)
    {
        FileReadHandle[] closing;
        lock (_gate)
        {
            _revoked.Add(deviceId);
            closing = _open.Remove(deviceId, out var set) ? [.. set] : [];
        }
        foreach (var handle in closing)
        {
            try
            {
                // The holder is told first, so it can end a transfer that is blocked writing and would never read the closed file.
                handle.Revoke();
            }
            catch (AggregateException)
            {
                // A holder's callback failed. The others have run, and the file is closed below regardless.
            }
            try
            {
                handle.Dispose();
            }
            catch (Exception e) when (e is IOException or ObjectDisposedException)
            {
                // The stream is already closed or broken. Either way it no longer reads.
            }
        }
        return closing.Length;
    }

    /// <summary>Records a handle under its device. False when the device was revoked after it authenticated, in which case nothing is recorded.</summary>
    private bool Track(string deviceId, FileReadHandle handle)
    {
        lock (_gate)
        {
            if (_revoked.Contains(deviceId)) return false;
            if (!_open.TryGetValue(deviceId, out var set)) _open[deviceId] = set = [];
            set.Add(handle);
        }
        handle.Released = released =>
        {
            lock (_gate)
            {
                if (_open.TryGetValue(deviceId, out var current) && current.Remove(released) && current.Count == 0) _open.Remove(deviceId);
            }
        };
        return true;
    }

    /// <summary>The real location for a folder id and relative path, when it lies inside the selected folder.</summary>
    private BridgeResult<string> Locate(string folderId, string relativePath, out Root? root)
    {
        lock (_gate) _roots.TryGetValue(folderId ?? "", out root);
        if (root is null) return BridgeResult<string>.Fail(BridgeError.AssetMissing);
        if (!PathGuard.TryParseRelative(relativePath, out var segments)) return BridgeResult<string>.Fail(BridgeError.PermissionDenied);

        // The selected folder itself must still be where it was. If it was swapped for a link, refuse.
        var (rootStatus, rootNow) = PathGuard.Resolve(root.RealPath);
        if (rootStatus != ResolveStatus.Ok || !string.Equals(rootNow, root.RealPath, PathGuard.PathComparison))
            return BridgeResult<string>.Fail(BridgeError.PermissionDenied);

        var (status, real) = PathGuard.Resolve(Path.Combine([root.RealPath, .. segments]));
        return status switch
        {
            ResolveStatus.NotFound => BridgeResult<string>.Fail(BridgeError.AssetMissing),
            ResolveStatus.TooManyLinks => BridgeResult<string>.Fail(BridgeError.PermissionDenied),
            _ => PathGuard.IsUnder(root.RealPath, real)
                ? BridgeResult<string>.Ok(real)
                : BridgeResult<string>.Fail(BridgeError.PermissionDenied),
        };
    }

    private bool Allowed(string nameOrPath) => _extensions is null || _extensions.Contains(Path.GetExtension(nameOrPath));
}
