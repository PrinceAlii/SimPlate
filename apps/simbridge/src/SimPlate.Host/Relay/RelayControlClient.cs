using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;
using SimPlate.Contracts;
using SimPlate.Core;

namespace SimPlate.Host.Relay;

/// <summary>
/// The result of one relay HTTP call. <see cref="Error"/> is set only from an errors-contract body that validated, or mapped from the status
/// when the body did not. Text the relay sent is never kept.
/// </summary>
public sealed record RelayCall(int Status, BridgeError? Error, TimeSpan? RetryAfter, DateTimeOffset? ExpiresAt = null)
{
    public bool IsSuccess => Status is >= 200 and < 300;

    /// <summary>The call did not reach the relay, or the relay had a server fault. Trying again later can succeed.</summary>
    public bool IsTransient => Status == 0 || Status >= 500 || Status == 429;
}

/// <summary>
/// The relay's HTTP calls from the bridge: claim the pair, enroll and revoke devices, remove the pair. The credential goes in
/// <c>Authorization</c> only. The bridge generates every credential and sends the relay its hash, so the relay never sees a device credential
/// before that device connects.
/// </summary>
public sealed class RelayControlClient(HttpClient http, Uri baseUri, RelayIdentity identity)
{
    private string PairPath => $"relay/v1/pairs/{identity.PairId}";

    /// <summary>Claims the pair with this identity's credential hash. The relay answers 201 for a new pair and 200 for a repeat with the same hash.</summary>
    public Task<RelayCall> ClaimPairAsync(CancellationToken cancellationToken) =>
        SendAsync(HttpMethod.Put, PairPath, new JsonObject { ["bridgeCredentialHash"] = identity.CredentialHash }, authenticated: false, cancellationToken);

    /// <summary>Enrolls a device or renews it. <paramref name="credentialHash"/> is the SHA-256 hex of a credential the bridge made. <paramref name="ttl"/> is 60 seconds to 90 days, or null for the relay's default of 30 days.</summary>
    public Task<RelayCall> EnrollDeviceAsync(string deviceId, string credentialHash, TimeSpan? ttl, CancellationToken cancellationToken)
    {
        if (!RelayFrames.IsValidDeviceId(deviceId)) throw new ArgumentException("not a device id", nameof(deviceId));
        var body = new JsonObject { ["credentialHash"] = credentialHash };
        if (ttl is { } t) body["ttlSeconds"] = (long)t.TotalSeconds;
        return SendAsync(HttpMethod.Put, $"{PairPath}/devices/{deviceId}", body, authenticated: true, cancellationToken);
    }

    /// <summary>Revokes a device: the relay closes its sockets and keeps a record so the device learns why. An unknown device is not an error.</summary>
    public Task<RelayCall> RevokeDeviceAsync(string deviceId, CancellationToken cancellationToken)
    {
        if (!RelayFrames.IsValidDeviceId(deviceId)) throw new ArgumentException("not a device id", nameof(deviceId));
        return SendAsync(HttpMethod.Delete, $"{PairPath}/devices/{deviceId}", null, authenticated: true, cancellationToken);
    }

    /// <summary>Closes every socket and deletes everything the relay holds for the pair.</summary>
    public Task<RelayCall> RemovePairAsync(CancellationToken cancellationToken) =>
        SendAsync(HttpMethod.Delete, PairPath, null, authenticated: true, cancellationToken);

    private async Task<RelayCall> SendAsync(HttpMethod method, string path, JsonObject? body, bool authenticated, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, new Uri(baseUri, path));
        if (authenticated) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", identity.BridgeCredential);
        if (body is not null) request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        try
        {
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
            var status = (int)response.StatusCode;
            var retryAfter = response.Headers.RetryAfter?.Delta;
            if (status is >= 200 and < 300)
            {
                return new RelayCall(status, null, null, await ReadExpiryAsync(response, cancellationToken).ConfigureAwait(false));
            }
            return new RelayCall(status, await ReadErrorAsync(response, status, cancellationToken).ConfigureAwait(false), retryAfter);
        }
        catch (Exception e) when (e is HttpRequestException or IOException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            return new RelayCall(0, BridgeError.Internal, null);
        }
    }

    private static async Task<DateTimeOffset?> ReadExpiryAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        try
        {
            var text = await ReadCappedAsync(response, cancellationToken).ConfigureAwait(false);
            if (text is null) return null;
            return JsonNode.Parse(text) is JsonObject o && o["expiresAt"] is JsonValue v && v.TryGetValue<string>(out var s) && WireTime.TryParse(s, out var at) ? at : null;
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }

    private static async Task<BridgeError> ReadErrorAsync(HttpResponseMessage response, int status, CancellationToken cancellationToken)
    {
        var fallback = status switch
        {
            401 or 403 => BridgeError.PermissionDenied,
            429 => BridgeError.RateLimited,
            _ => BridgeError.Internal,
        };
        try
        {
            var text = await ReadCappedAsync(response, cancellationToken).ConfigureAwait(false);
            if (text is not null && JsonNode.Parse(text) is JsonObject doc && ContractSchemas.Validator.Validate("errors", text).IsValid
                && doc["code"]!.GetValue<string>() is { } code && doc["remedy"]!.GetValue<string>() is { } remedy)
                return new BridgeError(code, remedy);
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or FormatException)
        {
            // Not an errors-contract document. The status decides.
        }
        return fallback;
    }

    /// <summary>The body as text when it is at most 1 KiB, whether or not the relay sent a length. Null for an empty or longer body.</summary>
    private static async Task<string?> ReadCappedAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        var buffer = new byte[1025];
        var length = 0;
        while (length < buffer.Length)
        {
            var read = await stream.ReadAsync(buffer.AsMemory(length), cancellationToken).ConfigureAwait(false);
            if (read == 0) break;
            length += read;
        }
        return length is 0 or > 1024 ? null : Encoding.UTF8.GetString(buffer, 0, length);
    }
}
