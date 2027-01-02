using System.Text.Json;
using System.Text.Json.Nodes;
using SimPlate.Core;
using SimPlate.Core.Pairing;

namespace SimPlate.Host;

/// <summary>
/// DEVELOPER ONLY. Lets a test drive the pilot's side of pairing through standard input, because the Windows approval list that a pilot
/// uses does not exist in this headless host. It is off unless the host is started with <c>--developer-control</c>, and the host refuses
/// that flag together with <c>--lan-address</c>, so it is never combined with a listener that another machine can reach. Whoever holds the
/// standard input of the process can create invites, approve, deny and revoke, which is the authority the pilot has.
/// </summary>
/// <remarks>
/// One JSON object per line in, one diagnostic line out (the same JSON lines as the rest of the host):
/// <c>{"command":"invite"}</c> answers <c>developer_invite</c> with the invite document for the QR code and the manual code;
/// <c>{"command":"pending"}</c> answers <c>developer_pending</c> with the requests waiting for approval and the string the bridge shows for each;
/// <c>{"command":"approve","requestId":"...","authenticationString":"123456","remoteAccess":false}</c>,
/// <c>{"command":"deny","requestId":"..."}</c> and <c>{"command":"revoke","deviceId":"..."}</c> answer <c>developer_result</c>.
/// <c>approve</c> takes the string from the caller, as the pilot types what the device shows, so the service checks it as it always does.
/// The end of standard input stops the host.
/// </remarks>
internal sealed class DeveloperControl(PairingService pairing, string? inviteEndpoint, TextReader input, Action<string, JsonObject> emit)
{
    public async Task RunAsync(CancellationToken cancellationToken)
    {
        while (await input.ReadLineAsync(cancellationToken) is { } line)
        {
            if (line.Length > 0) Handle(line);
        }
    }

    private void Handle(string line)
    {
        JsonObject? command;
        try
        {
            command = JsonNode.Parse(line) as JsonObject;
        }
        catch (JsonException)
        {
            command = null;
        }
        var name = command is null ? null : Text(command, "command");
        switch (name)
        {
            case "invite":
                var invite = pairing.CreateInvite(inviteEndpoint);
                emit("developer_invite", new JsonObject { ["invite"] = invite.ToContractDocument(), ["manualCode"] = invite.ManualCode });
                break;
            case "pending":
                var pending = pairing.PendingApprovals().Select(p => (JsonNode)new JsonObject
                {
                    ["requestId"] = p.RequestId,
                    ["deviceName"] = p.DeviceName,
                    ["authenticationString"] = p.AuthenticationString,
                }).ToArray();
                emit("developer_pending", new JsonObject { ["pending"] = new JsonArray(pending) });
                break;
            case "approve" when Text(command!, "requestId") is { } id && Text(command!, "authenticationString") is { } shown:
                var remote = command!["remoteAccess"] is JsonValue v && v.TryGetValue<bool>(out var flag) && flag;
                Result(name, pairing.Approve(id, shown, remote));
                break;
            case "deny" when Text(command!, "requestId") is { } denied:
                Result(name, pairing.Deny(denied));
                break;
            case "revoke" when Text(command!, "deviceId") is { } device:
                try
                {
                    emit("developer_result", new JsonObject { ["command"] = name, ["ok"] = pairing.Revoke(device), ["code"] = null, ["remedy"] = null });
                }
                catch (PairingStoreException)
                {
                    // The device is revoked in memory. Only the write failed.
                    emit("developer_result", new JsonObject { ["command"] = name, ["ok"] = true, ["unsaved"] = true });
                }
                break;
            default:
                emit("developer_result", new JsonObject { ["command"] = name, ["ok"] = false, ["code"] = "usage_error" });
                break;
        }
    }

    private void Result(string command, BridgeError? error) =>
        emit("developer_result", new JsonObject { ["command"] = command, ["ok"] = error is null, ["code"] = error?.Code, ["remedy"] = error?.Remedy });

    private static string? Text(JsonObject command, string member) =>
        command[member] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;
}
