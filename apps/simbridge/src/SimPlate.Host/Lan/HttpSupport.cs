using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using SimPlate.Contracts;
using SimPlate.Core;

namespace SimPlate.Host.Lan;

/// <summary>Counters for diagnostics and tests. They hold no address, credential or payload.</summary>
public sealed record LanServerStats(
    long ConnectionsRefused,
    long RequestsRateLimited,
    long HostsRefused,
    long OriginsRefused,
    long TelemetryOpened,
    long TelemetryActive,
    long TelemetryStalledClosed,
    long TelemetryRevokedClosed,
    long TelemetrySnapshotsReplaced,
    long ConnectionsEvicted);

/// <summary>Every failure leaves the server as an errors-contract document: a code and a remedy key, never text (design section 8).</summary>
internal static class HttpErrors
{
    /// <summary>A request the server cannot read. The errors contract has no code for it, so it is <c>internal</c> with no remedy, as the relay does.</summary>
    public static readonly BridgeError BadRequest = BridgeError.BadRequest;

    public static int StatusFor(BridgeError error, bool bearerProtected) => error.Code switch
    {
        "rate_limited" => StatusCodes.Status429TooManyRequests,
        "invite_expired" => StatusCodes.Status410Gone,
        "invite_used" => StatusCodes.Status409Conflict,
        "device_not_approved" => bearerProtected ? StatusCodes.Status401Unauthorized : StatusCodes.Status403Forbidden,
        "device_revoked" or "permission_denied" => StatusCodes.Status403Forbidden,
        "asset_missing" => StatusCodes.Status404NotFound,
        "internal" => StatusCodes.Status400BadRequest,
        _ => StatusCodes.Status500InternalServerError,
    };

    /// <summary>
    /// Returns a response document after checking it against its contract in <c>contracts/schemas</c>. A document that fails was built
    /// wrongly, so it is never sent: the request ends as a server fault, as for the device and invite documents.
    /// </summary>
    public static JsonObject Checked(string contract, JsonObject document)
    {
        var result = ContractSchemas.Validator.Validate(contract, document);
        return result.IsValid ? document : throw new InvalidOperationException($"response does not satisfy the {contract} contract: " + string.Join("; ", result.Errors));
    }

    public static Task Write(HttpContext context, BridgeError error, bool bearerProtected = false, TimeSpan? retryAfter = null) =>
        Write(context, StatusFor(error, bearerProtected), error, retryAfter);

    public static async Task Write(HttpContext context, int status, BridgeError error, TimeSpan? retryAfter = null)
    {
        if (context.Response.HasStarted) return;
        context.Response.StatusCode = status;
        if (status == StatusCodes.Status429TooManyRequests)
        {
            var seconds = (int)Math.Clamp(Math.Ceiling((retryAfter ?? TimeSpan.FromSeconds(60)).TotalSeconds), 1, 3600);
            context.Response.Headers.RetryAfter = seconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
        await WriteJson(context, status, error.ToDocument());
    }

    public static async Task WriteJson(HttpContext context, int status, JsonNode document)
    {
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/json; charset=utf-8";
        var bytes = Encoding.UTF8.GetBytes(document.ToJsonString());
        context.Response.ContentLength = bytes.Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
    }

    /// <summary>
    /// Reads a JSON object of at most <paramref name="maxBytes"/>. On failure the error response is written and null is returned.
    /// </summary>
    public static async Task<JsonObject?> ReadObject(HttpContext context, int maxBytes)
    {
        var type = context.Request.ContentType;
        if (type is null || !type.StartsWith("application/json", StringComparison.OrdinalIgnoreCase)
            || (type.Length > 16 && type[16] is not (';' or ' ')))
        {
            await Write(context, StatusCodes.Status415UnsupportedMediaType, BadRequest);
            return null;
        }
        if (context.Request.ContentLength > maxBytes)
        {
            await Write(context, StatusCodes.Status413PayloadTooLarge, BadRequest);
            return null;
        }
        var buffer = new byte[maxBytes + 1];
        var length = 0;
        while (true)
        {
            var read = await context.Request.Body.ReadAsync(buffer.AsMemory(length), context.RequestAborted);
            if (read == 0) break;
            length += read;
            if (length > maxBytes)
            {
                await Write(context, StatusCodes.Status413PayloadTooLarge, BadRequest);
                return null;
            }
        }
        if (TryParseObject(buffer.AsSpan(0, length), 8, out var document)) return document;
        await Write(context, StatusCodes.Status400BadRequest, BadRequest);
        return null;
    }

    /// <summary>
    /// Parses one JSON object. Not JSON, invalid UTF-8, too deep, not an object and duplicate keys are all a refusal. The library finds a
    /// duplicate key only when a member is first read, so every member is read here, inside the guard.
    /// </summary>
    public static bool TryParseObject(ReadOnlySpan<byte> utf8, int maxDepth, out JsonObject document)
    {
        document = null!;
        try
        {
            if (JsonNode.Parse(utf8, null, new JsonDocumentOptions { MaxDepth = maxDepth }) is not JsonObject parsed) return false;
            _ = parsed.ContainsKey("");
            document = parsed;
            return true;
        }
        catch (Exception e) when (e is JsonException or ArgumentException or InvalidOperationException)
        {
            return false;
        }
    }

    /// <summary>A string member, null when absent. Throws <see cref="FormatException"/> for a member that is not a string or is too long.</summary>
    public static string? OptionalString(JsonObject document, string name, int maxLength)
    {
        if (!document.TryGetPropertyValue(name, out var node) || node is null) return null;
        if (node is not JsonValue value || !value.TryGetValue<string>(out var text) || text.Length > maxLength)
            throw new FormatException(name);
        return text;
    }

    public static string RequiredString(JsonObject document, string name, int maxLength) =>
        OptionalString(document, name, maxLength) ?? throw new FormatException(name);
}
