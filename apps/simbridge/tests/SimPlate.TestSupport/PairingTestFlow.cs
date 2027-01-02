using SimPlate.Core.Pairing;

namespace SimPlate.TestSupport;

/// <summary>Runs the whole pairing flow against a <see cref="PairingService"/> the way a device and the Windows user would.</summary>
public static class PairingTestFlow
{
    public const string PublicKey = "kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk";

    /// <summary>The random value the test device commits to and reveals. A test that needs another value passes its own.</summary>
    public const string DeviceValue = "ZGV2aWNlLXZhbHVlLTAwMA";

    /// <summary>What a test device sends as <c>deviceCommitment</c>.</summary>
    public static string Commitment => PairingService.CommitmentTo(DeviceValue);

    /// <summary>A redeem request from a test device that commits to <paramref name="deviceValue"/>.</summary>
    public static RedeemRequest Request(
        string? inviteId, string? nonce, string? manualCode, string name, DevicePlatform platform, string publicKey = PublicKey, string deviceValue = DeviceValue) =>
        new(inviteId, nonce, manualCode, name, platform, publicKey, PairingService.CommitmentTo(deviceValue));

    /// <summary>The device's reveal, as the collect request carries it.</summary>
    public static SimPlate.Core.BridgeError? Reveal(PairingService service, PairingTicket ticket, string deviceValue = DeviceValue, string source = "lan-a") =>
        service.Reveal(ticket.RequestId, ticket.ClaimToken, deviceValue, source);

    /// <summary>
    /// Approves as the Windows user does: with the authentication string the approval list shows for that request. That list shows a
    /// request only after the device revealed its value, so the test device reveals first.
    /// </summary>
    public static SimPlate.Core.BridgeError? Approve(PairingService service, PairingTicket ticket, bool remoteAccess = false)
    {
        // A request that is gone or finished is answered by Approve below, whatever the reveal said.
        _ = Reveal(service, ticket);
        var shown = service.PendingApprovals().FirstOrDefault(p => p.RequestId == ticket.RequestId)?.AuthenticationString ?? "";
        return service.Approve(ticket.RequestId, shown, remoteAccess);
    }

    public static IssuedCredential Pair(PairingService service, string name = "Laptop", bool remoteAccess = false, string source = "lan-a")
    {
        var invite = service.CreateInvite();
        var ticket = service.Redeem(Request(invite.InviteId, invite.Nonce, null, name, DevicePlatform.Web), source).Value!;
        if (Approve(service, ticket, remoteAccess) is { } refused) throw new InvalidOperationException("approval refused: " + refused.Code);
        return service.CollectCredential(ticket.RequestId, ticket.ClaimToken, source).Value!;
    }
}
