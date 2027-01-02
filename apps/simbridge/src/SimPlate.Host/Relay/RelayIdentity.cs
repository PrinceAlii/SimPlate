using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SimPlate.Host.Relay;

public sealed class RelayIdentityException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>
/// The bridge's place at the relay: a pair id (16 random bytes) and the bridge credential (32 random bytes), both base64url. The relay
/// stores only <see cref="CredentialHash"/>. The bridge keeps the credential so it can reconnect after a restart.
/// </summary>
public sealed record RelayIdentity(string PairId, string BridgeCredential)
{
    /// <summary>SHA-256 of the credential text as 64 lowercase hex characters, as the relay expects it.</summary>
    public string CredentialHash => HashOf(BridgeCredential);

    public static RelayIdentity Create() =>
        new(Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(16)), Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32)));

    public static string HashOf(string credential) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(credential)));
}

/// <summary>A relay credential the bridge made for one device. <see cref="Credential"/> goes to that device and is not kept.</summary>
public sealed record RelayDeviceCredential(string DeviceId, string Credential, DateTimeOffset? ExpiresAt)
{
    public static string NewCredential() => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
}

public interface IRelayIdentityStore
{
    /// <summary>The stored identity, or a new one that is stored before it is returned. Throws <see cref="RelayIdentityException"/> when the file cannot be read or written.</summary>
    RelayIdentity LoadOrCreate();
}

/// <summary>
/// A JSON file in the app data folder. It is written through a temporary file, readable by the owner only on Unix. On Windows it inherits
/// the ACL of its folder, so keep it under the user's profile. The credential is not protected by DPAPI or the Credential Manager yet.
/// A file that cannot be read is an error and is never replaced, because a new identity would orphan the pair at the relay.
/// </summary>
public sealed class JsonFileRelayIdentityStore(string path) : IRelayIdentityStore
{
    private const int FormatVersion = 1;

    public RelayIdentity LoadOrCreate()
    {
        if (File.Exists(path)) return Read();
        var identity = RelayIdentity.Create();
        Write(identity);
        return identity;
    }

    private RelayIdentity Read()
    {
        try
        {
            if (JsonNode.Parse(File.ReadAllText(path)) is not JsonObject root
                || root["version"]?.GetValue<int>() != FormatVersion
                || root["pairId"]?.GetValue<string>() is not { } pairId
                || root["bridgeCredential"]?.GetValue<string>() is not { } credential)
                throw new RelayIdentityException("the relay identity file has an unexpected format");
            // The pair id becomes part of a request path and the credential part of a header, so only the characters the relay issues are accepted.
            if (!IsBase64Url(pairId, 22, 64) || !IsBase64Url(credential, 43, 128)) throw new RelayIdentityException("the relay identity file has an invalid value");
            return new RelayIdentity(pairId, credential);
        }
        catch (Exception e) when (e is JsonException or FormatException or InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            throw new RelayIdentityException("the relay identity file cannot be read", e);
        }
    }

    private static bool IsBase64Url(string text, int min, int max) =>
        text.Length >= min && text.Length <= max && text.All(c => c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or '-' or '_');

    private void Write(RelayIdentity identity)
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
                writer.Write(new JsonObject { ["version"] = FormatVersion, ["pairId"] = identity.PairId, ["bridgeCredential"] = identity.BridgeCredential }.ToJsonString());
                writer.Flush();
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, full, overwrite: false);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new RelayIdentityException("the relay identity file cannot be written", e);
        }
        finally
        {
            try
            {
                File.Delete(temp);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // A leftover temporary file has the same permissions as the real one and is never read.
            }
        }
    }
}
