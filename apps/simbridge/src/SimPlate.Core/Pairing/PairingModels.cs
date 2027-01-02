using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;
using SimPlate.Contracts;

namespace SimPlate.Core.Pairing;

/// <summary>Values of <c>platform</c> in pairing.schema.json.</summary>
public enum DevicePlatform { Ios, Web, Connector }

public static class DevicePlatformNames
{
    public static string Name(DevicePlatform p) => p switch
    {
        DevicePlatform.Ios => "ios",
        DevicePlatform.Web => "web",
        DevicePlatform.Connector => "connector",
        _ => throw new ArgumentOutOfRangeException(nameof(p)),
    };

    public static bool TryParse(string? s, out DevicePlatform p)
    {
        (var ok, p) = s switch
        {
            "ios" => (true, DevicePlatform.Ios),
            "web" => (true, DevicePlatform.Web),
            "connector" => (true, DevicePlatform.Connector),
            _ => (false, default(DevicePlatform)),
        };
        return ok;
    }
}

/// <summary>
/// One paired device. <see cref="CredentialHash"/> is the SHA-256 of the credential secret. The secret
/// itself is shown to the device once and is not stored.
/// </summary>
public sealed record DeviceRecord(
    string DeviceId,
    string Name,
    DevicePlatform Platform,
    DateTimeOffset ApprovedAt,
    bool RemoteAccess,
    DateTimeOffset? RevokedAt,
    string PublicKey,
    byte[] CredentialHash)
{
    public bool IsRevoked => RevokedAt is not null;

    /// <summary>The pairing-contract <c>device</c> document. It carries no credential material and is validated before it is returned.</summary>
    public JsonObject ToContractDocument()
    {
        var doc = new JsonObject
        {
            ["schemaVersion"] = "1.0",
            ["kind"] = "device",
            ["deviceId"] = DeviceId,
            ["name"] = Name,
            ["platform"] = DevicePlatformNames.Name(Platform),
            ["approvedAt"] = WireTime.Format(ApprovedAt),
            ["remoteAccess"] = RemoteAccess,
            ["publicKey"] = PublicKey,
        };
        if (RevokedAt is { } r) doc["revokedAt"] = WireTime.Format(r);
        var result = ContractSchemas.Validator.Validate("pairing", doc);
        return result.IsValid ? doc : throw new InvalidOperationException("device record does not satisfy the pairing contract: " + string.Join("; ", result.Errors));
    }
}

/// <summary>
/// A pairing invite. <see cref="Nonce"/> and <see cref="ManualCode"/> are the secrets. The QR code carries
/// <see cref="ToContractDocument"/>. The manual code is shown as text and is not part of the contract document.
/// </summary>
public sealed record PairingInvite(
    string InviteId,
    string Nonce,
    string ManualCode,
    DateTimeOffset ExpiresAt,
    string BridgeFingerprint,
    string? LanEndpoint)
{
    public JsonObject ToContractDocument()
    {
        var doc = new JsonObject
        {
            ["schemaVersion"] = "1.0",
            ["kind"] = "invite",
            ["inviteId"] = InviteId,
            ["nonce"] = Nonce,
            ["expiresAt"] = WireTime.Format(ExpiresAt),
            ["singleUse"] = true,
            ["bridgeFingerprint"] = BridgeFingerprint,
        };
        if (LanEndpoint is not null) doc["lanEndpoint"] = LanEndpoint;
        var result = ContractSchemas.Validator.Validate("pairing", doc);
        return result.IsValid ? doc : throw new InvalidOperationException("invite does not satisfy the pairing contract: " + string.Join("; ", result.Errors));
    }
}

/// <summary>
/// A device asking to pair. Give either (<see cref="InviteId"/> and <see cref="Nonce"/>) from the QR code or the <see cref="ManualCode"/>.
/// <see cref="DeviceCommitment"/> is <see cref="PairingService.CommitmentTo"/> of a random value the device keeps to itself until the
/// bridge has answered. Both kinds of redeem carry one.
/// </summary>
public sealed record RedeemRequest(
    string? InviteId,
    string? Nonce,
    string? ManualCode,
    string DeviceName,
    DevicePlatform Platform,
    string PublicKey,
    string DeviceCommitment);

/// <summary>
/// Returned to the device after it redeems an invite. <see cref="ClaimToken"/> is needed to reveal the device value and to collect the
/// credential after approval. <see cref="AuthenticationSalt"/> goes into the device's own computation of the authentication string, with
/// the value it committed to. The string itself is never sent, because a device that displayed a string supplied by the endpoint would
/// show whatever an interposed endpoint relayed.
/// </summary>
public sealed record PairingTicket(string RequestId, string ClaimToken, DateTimeOffset ExpiresAt, string AuthenticationSalt);

/// <summary>
/// What the Windows user approves. <see cref="DeviceName"/> is supplied by the device and is untrusted text.
/// <see cref="AuthenticationString"/> is six digits shown beside the request and on the device. The user approves only when they match.
/// A request is listed only after the device has revealed its value, because the string cannot exist before that.
/// </summary>
public sealed record PendingApproval(string RequestId, string DeviceName, DevicePlatform Platform, DateTimeOffset RequestedAt, string AuthenticationString);

/// <summary>The device credential, returned once. <see cref="Credential"/> is sent with each request. Only its hash is kept.</summary>
public sealed record IssuedCredential(string DeviceId, string Credential, DeviceRecord Device);

/// <summary>The outcome of checking a credential. <see cref="Device"/> is set when it is authorized.</summary>
public sealed record AuthResult(DeviceRecord? Device, BridgeError? Error)
{
    public bool IsAuthorized => Error is null;
}

/// <summary>Checks a device credential against the current pairing state. Every request goes through it, so revocation takes effect at once.</summary>
public interface IDeviceAuthenticator
{
    /// <param name="credential">The credential as the device sent it.</param>
    /// <param name="sourceKey">Identifies the caller for rate limiting, for example the remote address.</param>
    AuthResult Authenticate(string? credential, string sourceKey);
}

/// <summary>
/// Announces that a device was revoked. Whatever holds that device's connections, subscriptions or open files
/// closes them on this event, so revocation does not wait for the device's next request.
/// </summary>
public interface IRevocationSource
{
    /// <summary>Raised after the revocation is in effect, outside any lock. The argument is the device id. Every handler runs, even when one throws.</summary>
    event Action<string>? DeviceRevoked;
}
