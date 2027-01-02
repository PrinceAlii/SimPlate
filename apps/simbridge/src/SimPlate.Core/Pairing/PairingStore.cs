using System.Text.Json;
using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;

namespace SimPlate.Core.Pairing;

public sealed class PairingStoreException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>Where paired devices live between runs, so an upgrade keeps pairing (R3.8). Invites and pending requests are never stored.</summary>
public interface IPairingStore
{
    IReadOnlyList<DeviceRecord> Load();

    /// <summary>Replaces the stored devices. Throws when it cannot, so the caller does not hand out a credential that would be lost.</summary>
    void Save(IReadOnlyList<DeviceRecord> devices);
}

public sealed class InMemoryPairingStore : IPairingStore
{
    private IReadOnlyList<DeviceRecord> _devices = [];

    public IReadOnlyList<DeviceRecord> Load() => _devices;

    public void Save(IReadOnlyList<DeviceRecord> devices) => _devices = [.. devices];
}

/// <summary>
/// A JSON file holding device records with credential hashes. Writes go to a temporary file in the same
/// folder and then replace the target, so an interrupted write leaves the previous file. On Unix the file is
/// created readable by the owner only. On Windows it inherits the ACL of its folder, so keep it under the
/// user's profile (for example <c>%LOCALAPPDATA%</c>). A file that cannot be read is an error and is never
/// replaced with an empty list.
/// </summary>
public sealed class JsonFilePairingStore(string path) : IPairingStore
{
    private const int FormatVersion = 1;

    public IReadOnlyList<DeviceRecord> Load()
    {
        if (!File.Exists(path)) return [];
        try
        {
            if (JsonNode.Parse(File.ReadAllText(path)) is not JsonObject root
                || root["version"]?.GetValue<int>() != FormatVersion
                || root["devices"] is not JsonArray array)
                throw new PairingStoreException("the pairing file has an unexpected format");
            var devices = new List<DeviceRecord>();
            foreach (var n in array) devices.Add(Read(n as JsonObject ?? throw new PairingStoreException("a device entry is not an object")));
            if (devices.Select(d => d.DeviceId).Distinct().Count() != devices.Count)
                throw new PairingStoreException("the pairing file repeats a device id");
            return devices;
        }
        catch (Exception e) when (e is JsonException or FormatException or InvalidOperationException or IOException)
        {
            throw new PairingStoreException("the pairing file cannot be read", e);
        }
    }

    public void Save(IReadOnlyList<DeviceRecord> devices)
    {
        var root = new JsonObject
        {
            ["version"] = FormatVersion,
            ["devices"] = new JsonArray(devices.Select(d => (JsonNode)Write(d)).ToArray()),
        };
        var directory = Path.GetDirectoryName(Path.GetFullPath(path))!;
        Directory.CreateDirectory(directory);
        var temp = Path.Combine(directory, Path.GetFileName(path) + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp");
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var stream = new FileStream(temp, options))
            {
                using var writer = new StreamWriter(stream);
                writer.Write(root.ToJsonString());
                writer.Flush();
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, path, overwrite: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            try
            {
                File.Delete(temp);
            }
            catch (IOException)
            {
                // Leave the temporary file. The next save uses a new name.
            }
            throw new PairingStoreException("the pairing file cannot be written", e);
        }
    }

    private static JsonObject Write(DeviceRecord d)
    {
        var o = new JsonObject
        {
            ["deviceId"] = d.DeviceId,
            ["name"] = d.Name,
            ["platform"] = DevicePlatformNames.Name(d.Platform),
            ["approvedAt"] = WireTime.Format(d.ApprovedAt),
            ["remoteAccess"] = d.RemoteAccess,
            ["publicKey"] = d.PublicKey,
            ["credentialHash"] = Convert.ToHexStringLower(d.CredentialHash),
        };
        if (d.RevokedAt is { } r) o["revokedAt"] = WireTime.Format(r);
        return o;
    }

    private static DeviceRecord Read(JsonObject o)
    {
        string Str(string key) => o[key] is JsonValue v && v.TryGetValue<string>(out var s) ? s : throw new PairingStoreException($"a device entry has no {key}");
        DateTimeOffset Time(string text) => WireTime.TryParse(text, out var t) ? t : throw new PairingStoreException("a device entry has a bad time");
        if (!DevicePlatformNames.TryParse(Str("platform"), out var platform)) throw new PairingStoreException("a device entry has an unknown platform");
        var hash = Convert.FromHexString(Str("credentialHash"));
        if (hash.Length != 32) throw new PairingStoreException("a device entry has a bad credential hash");
        return new DeviceRecord(
            Str("deviceId"), Str("name"), platform, Time(Str("approvedAt")),
            o["remoteAccess"] is JsonValue r && r.TryGetValue<bool>(out var remote) ? remote : throw new PairingStoreException("a device entry has no remoteAccess"),
            o["revokedAt"] is null ? null : Time(Str("revokedAt")),
            Str("publicKey"), hash);
    }
}
