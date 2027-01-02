using System.Text.Json;
using System.Text.Json.Nodes;

namespace SimPlate.Host.Relay;

public sealed class PendingRevocationException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>
/// The devices the bridge has revoked locally and the relay has not yet confirmed removing. The uplink writes an id here before it tries the
/// relay and removes it when the relay confirms or refuses for good, so a restart, or a relay that is down for a while, does not leave a
/// revoked device's relay credential valid until it expires.
/// </summary>
public interface IPendingRevocationStore
{
    /// <summary>The stored ids, oldest first. Throws <see cref="PendingRevocationException"/> when the file exists and cannot be read.</summary>
    IReadOnlyList<string> Load();

    /// <summary>Replaces the stored ids. Throws <see cref="PendingRevocationException"/> when it cannot.</summary>
    void Save(IReadOnlyList<string> deviceIds);
}

public sealed class InMemoryPendingRevocationStore : IPendingRevocationStore
{
    private readonly object _gate = new();
    private IReadOnlyList<string> _ids = [];

    public IReadOnlyList<string> Load()
    {
        lock (_gate) return _ids;
    }

    public void Save(IReadOnlyList<string> deviceIds)
    {
        lock (_gate) _ids = [.. deviceIds];
    }
}

/// <summary>
/// A JSON file in the app data folder, written through a temporary file and then moved into place, readable by the owner only on Unix. It
/// holds device ids, which are not secrets, but it is kept with the same permissions as the other bridge files. A file that cannot be
/// read is an error and is not replaced, because replacing it would forget revocations the relay has not seen.
/// </summary>
public sealed class JsonFilePendingRevocationStore(string path) : IPendingRevocationStore
{
    private const int FormatVersion = 1;

    public IReadOnlyList<string> Load()
    {
        if (!File.Exists(path)) return [];
        try
        {
            if (JsonNode.Parse(File.ReadAllText(path)) is not JsonObject root
                || root["version"]?.GetValue<int>() != FormatVersion
                || root["deviceIds"] is not JsonArray array)
                throw new PendingRevocationException("the pending revocation file has an unexpected format");
            var ids = new List<string>();
            foreach (var node in array)
            {
                var id = node?.GetValue<string>();
                if (id is null || !RelayFrames.IsValidDeviceId(id)) throw new PendingRevocationException("the pending revocation file has an invalid device id");
                if (!ids.Contains(id, StringComparer.Ordinal)) ids.Add(id);
            }
            return ids;
        }
        catch (Exception e) when (e is JsonException or FormatException or InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            throw new PendingRevocationException("the pending revocation file cannot be read", e);
        }
    }

    public void Save(IReadOnlyList<string> deviceIds)
    {
        var full = Path.GetFullPath(path);
        var directory = Path.GetDirectoryName(full)!;
        var temp = Path.Combine(directory, Path.GetFileName(full) + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp");
        try
        {
            if (!Directory.Exists(directory))
            {
                if (OperatingSystem.IsWindows()) Directory.CreateDirectory(directory);
                else Directory.CreateDirectory(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            }
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var stream = new FileStream(temp, options))
            {
                using var writer = new StreamWriter(stream);
                writer.Write(new JsonObject
                {
                    ["version"] = FormatVersion,
                    ["deviceIds"] = new JsonArray(deviceIds.Select(id => (JsonNode)JsonValue.Create(id)!).ToArray()),
                }.ToJsonString());
                writer.Flush();
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, full, overwrite: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            try
            {
                File.Delete(temp);
            }
            catch (Exception cleanup) when (cleanup is IOException or UnauthorizedAccessException)
            {
                // A leftover temporary file has the same permissions as the real one and is never read.
            }
            throw new PendingRevocationException("the pending revocation file cannot be written", e);
        }
    }
}
