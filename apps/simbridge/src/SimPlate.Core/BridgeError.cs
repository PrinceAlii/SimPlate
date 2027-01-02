using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;

namespace SimPlate.Core;

/// <summary>
/// A failure as the errors contract describes it: a code and a remedy key, never text. Clients and the
/// Windows UI map both to authored strings (design section 8).
/// </summary>
public sealed record BridgeError(string Code, string Remedy)
{
    public static readonly BridgeError InviteExpired = new("invite_expired", "pair_again");
    public static readonly BridgeError InviteUsed = new("invite_used", "pair_again");
    public static readonly BridgeError AwaitingApproval = new("device_not_approved", "retry");
    public static readonly BridgeError NotApproved = new("device_not_approved", "pair_again");
    public static readonly BridgeError DeviceRevoked = new("device_revoked", "pair_again");
    public static readonly BridgeError RateLimited = new("rate_limited", "retry");
    public static readonly BridgeError PermissionDenied = new("permission_denied", "none");
    public static readonly BridgeError AssetMissing = new("asset_missing", "locate_pdf");
    public static readonly BridgeError Internal = new("internal", "contact_support");

    /// <summary>A request the bridge cannot act on as sent. The errors contract has no code for it, so it is <c>internal</c> with no remedy, as the relay does.</summary>
    public static readonly BridgeError BadRequest = new("internal", "none");

    /// <summary>The errors-contract document, validated before it is returned.</summary>
    public JsonObject ToDocument() => AdapterMessageCodec.ErrorDocument(Code, Remedy);
}

/// <summary>A value or a <see cref="BridgeError"/>.</summary>
public sealed record BridgeResult<T>
{
    private BridgeResult(T? value, BridgeError? error)
    {
        Value = value;
        Error = error;
    }

    public T? Value { get; }

    public BridgeError? Error { get; }

    public bool IsSuccess => Error is null;

    public static BridgeResult<T> Ok(T value) => new(value, null);

    public static BridgeResult<T> Fail(BridgeError error) => new(default, error);
}
