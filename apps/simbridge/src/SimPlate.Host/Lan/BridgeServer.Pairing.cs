using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using SimPlate.Adapter.Protocol;
using SimPlate.Contracts;
using SimPlate.Core;
using SimPlate.Core.Pairing;

namespace SimPlate.Host.Lan;

public sealed partial class BridgeServer
{
    private static async Task ServeInfo(HttpContext context)
    {
        // Reachability for a client that is checking the firewall. It says nothing about the simulator, the pairing or the files.
        await HttpErrors.WriteJson(context, StatusCodes.Status200OK, new JsonObject { ["schemaVersion"] = "1.0", ["service"] = "simplate-bridge", ["api"] = 1 });
    }

    private async Task RedeemAsync(HttpContext context, RequestSource source)
    {
        if (!_redeem.TryAcquire(source.Group, out var wait))
        {
            Interlocked.Increment(ref _requestsRateLimited);
            await HttpErrors.Write(context, BridgeError.RateLimited, retryAfter: wait);
            return;
        }
        var body = await HttpErrors.ReadObject(context, _options.MaxBodyBytes);
        if (body is null) return;

        RedeemRequest request;
        try
        {
            // The contract is checked first. The reads below also bound each string in UTF-16 code units, which the contract cannot, so they stay.
            if (!ContractSchemas.Validator.Validate("pair-redeem", body).IsValid) throw new FormatException("contract");
            if (!SchemaVersionAccepted(body)) throw new FormatException("schemaVersion");
            if (!DevicePlatformNames.TryParse(HttpErrors.RequiredString(body, "platform", 16), out var platform)) throw new FormatException("platform");
            request = new RedeemRequest(
                HttpErrors.OptionalString(body, "inviteId", 64),
                HttpErrors.OptionalString(body, "nonce", 128),
                HttpErrors.OptionalString(body, "manualCode", 32),
                HttpErrors.RequiredString(body, "deviceName", 320),
                platform,
                HttpErrors.RequiredString(body, "publicKey", 1024),
                HttpErrors.RequiredString(body, "deviceCommitment", 64));
        }
        catch (FormatException)
        {
            await HttpErrors.Write(context, StatusCodes.Status400BadRequest, HttpErrors.BadRequest);
            return;
        }

        var result = _pairing.Redeem(request, source.Address);
        if (!result.IsSuccess)
        {
            await HttpErrors.Write(context, result.Error!);
            return;
        }
        var ticket = result.Value!;
        await HttpErrors.WriteJson(context, StatusCodes.Status200OK, HttpErrors.Checked("pair-ticket", new JsonObject
        {
            ["schemaVersion"] = "1.0",
            ["requestId"] = ticket.RequestId,
            ["claimToken"] = ticket.ClaimToken,
            ["expiresAt"] = WireTime.Format(ticket.ExpiresAt),
            ["authenticationSalt"] = ticket.AuthenticationSalt,
        }));
    }

    private async Task CollectAsync(HttpContext context, RequestSource source)
    {
        if (!_collect.TryAcquire(source.Group, out var wait))
        {
            Interlocked.Increment(ref _requestsRateLimited);
            await HttpErrors.Write(context, BridgeError.RateLimited, retryAfter: wait);
            return;
        }
        var body = await HttpErrors.ReadObject(context, _options.MaxBodyBytes);
        if (body is null) return;

        string requestId;
        string claimToken;
        string? deviceValue;
        try
        {
            if (!ContractSchemas.Validator.Validate("pair-collect", body).IsValid) throw new FormatException("contract");
            if (!SchemaVersionAccepted(body)) throw new FormatException("schemaVersion");
            requestId = HttpErrors.RequiredString(body, "requestId", 64);
            claimToken = HttpErrors.RequiredString(body, "claimToken", 128);
            deviceValue = HttpErrors.OptionalString(body, "deviceValue", 64);
        }
        catch (FormatException)
        {
            await HttpErrors.Write(context, StatusCodes.Status400BadRequest, HttpErrors.BadRequest);
            return;
        }

        // The first collect carries the value the device committed to. Until the bridge has it the request cannot be approved.
        if (deviceValue is not null && _pairing.Reveal(requestId, claimToken, deviceValue, source.Address) is { } refused)
        {
            await HttpErrors.Write(context, refused);
            return;
        }
        var result = _pairing.CollectCredential(requestId, claimToken, source.Address);
        if (!result.IsSuccess)
        {
            await HttpErrors.Write(context, result.Error!);
            return;
        }
        var issued = result.Value!;
        await HttpErrors.WriteJson(context, StatusCodes.Status200OK, HttpErrors.Checked("pair-credential", new JsonObject
        {
            ["schemaVersion"] = "1.0",
            ["deviceId"] = issued.DeviceId,
            ["credential"] = issued.Credential,
            ["device"] = issued.Device.ToContractDocument(),
        }));
    }

    /// <summary>A request may carry <c>schemaVersion</c>. If it does, the major version must be 1.</summary>
    private static bool SchemaVersionAccepted(JsonObject body) =>
        !body.TryGetPropertyValue("schemaVersion", out var node)
        || (node is JsonValue v && v.TryGetValue<string>(out var text) && text.StartsWith("1.", StringComparison.Ordinal));
}
