using System.Net;
using System.Net.WebSockets;
using System.Text.Json.Nodes;
using SimPlate.Adapter.Protocol;
using SimPlate.Contracts;
using SimPlate.Host.Lan;
using SimPlate.TestSupport;
using Xunit;
using static SimPlate.Host.Tests.LanHarness;

namespace SimPlate.Host.Tests;

// The LAN messages against the golden files in contracts/golden, the same files the TypeScript, Swift and .NET validator suites read.
// Valid requests must be accepted and the responses must satisfy their contracts. Invalid requests must be refused at the request
// check, with the body the bridge uses for a request it cannot read. Nothing here changes what the bridge sends or accepts.
public class LanContractTests
{
    private static readonly ContractValidator Validator = ContractSchemas.Validator;

    public static TheoryData<string> ValidRedeem() => Names("pair-redeem", "valid");

    public static TheoryData<string> InvalidRedeem() => Names("pair-redeem", "invalid");

    public static TheoryData<string> ValidCollect() => Names("pair-collect", "valid");

    public static TheoryData<string> InvalidCollect() => Names("pair-collect", "invalid");

    public static TheoryData<string> ValidControl() => Names("telemetry-control", "valid");

    public static TheoryData<string> InvalidControl() => Names("telemetry-control", "invalid");

    private static TheoryData<string> Names(string schema, string kind)
    {
        var data = new TheoryData<string>();
        foreach (var name in GoldenFiles.Names(schema, kind)) data.Add(name);
        Assert.NotEmpty(data);
        return data;
    }

    private static JsonObject Golden(string schema, string kind, string file) =>
        JsonNode.Parse(GoldenFiles.Read(schema, kind, file))!.AsObject();

    private static Func<LanServerOptions, LanServerOptions> NoRedeemLimit => o => o with { RedeemLimit = new RateLimit(1000, TimeSpan.FromMilliseconds(1)) };

    private static void AssertRequestRefused((HttpStatusCode Status, string Text, HttpResponseMessage Response) reply)
    {
        // A request the bridge cannot read is 400 with code internal and remedy none. A request that is readable and fails later has another remedy.
        Assert.Equal(HttpStatusCode.BadRequest, reply.Status);
        var error = JsonNode.Parse(reply.Text)!;
        Assert.Equal("internal", ErrorCode(reply.Text));
        Assert.Equal("none", error["remedy"]!.GetValue<string>());
    }

    private static void AssertValid(string contract, string text)
    {
        var result = Validator.Validate(contract, text);
        Assert.True(result.IsValid, $"{contract}: {string.Join("; ", result.Errors)} in {text}");
    }

    /// <summary>Puts this invite's secrets into the members a golden request carries, so the request reaches the end of the flow.</summary>
    private static void UseInvite(JsonObject body, Core.Pairing.PairingInvite invite)
    {
        foreach (var (member, value) in new[] { ("inviteId", invite.InviteId), ("nonce", invite.Nonce), ("manualCode", invite.ManualCode) })
            if (body[member] is JsonValue) body[member] = value;
    }

    [Theory]
    [MemberData(nameof(ValidRedeem))]
    public async Task A_valid_redeem_golden_is_accepted_and_the_ticket_satisfies_its_contract(string file)
    {
        await using var lan = await LanHarness.StartAsync(NoRedeemLimit);
        using var client = lan.NewHttpClient();
        var body = Golden("pair-redeem", "valid", file);
        UseInvite(body, lan.Pairing.CreateInvite(lan.Server.InviteEndpoint));

        var reply = await PostJsonAsync(client, "v1/pair/redeem", body);

        Assert.Equal(HttpStatusCode.OK, reply.Status);
        AssertValid("pair-ticket", reply.Text);
    }

    [Theory]
    [MemberData(nameof(InvalidRedeem))]
    public async Task An_invalid_redeem_golden_is_refused_at_the_request_check(string file)
    {
        await using var lan = await LanHarness.StartAsync(NoRedeemLimit);
        using var client = lan.NewHttpClient();
        lan.Pairing.CreateInvite(lan.Server.InviteEndpoint);

        AssertRequestRefused(await PostJsonAsync(client, "v1/pair/redeem", Golden("pair-redeem", "invalid", file)));
        Assert.Empty(lan.Pairing.PendingApprovals());
    }

    [Theory]
    [MemberData(nameof(ValidCollect))]
    public async Task A_valid_collect_golden_is_accepted_and_the_credential_satisfies_its_contract(string file)
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite(lan.Server.InviteEndpoint);
        var redeem = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["inviteId"] = invite.InviteId,
            ["nonce"] = invite.Nonce,
            ["deviceName"] = "Test laptop",
            ["platform"] = "web",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        });
        var ticket = JsonNode.Parse(redeem.Text)!;
        var requestId = ticket["requestId"]!.GetValue<string>();
        Assert.Null(lan.Pairing.Reveal(requestId, ticket["claimToken"]!.GetValue<string>(), PairingTestFlow.DeviceValue, "test"));
        var shown = lan.Pairing.PendingApprovals().Single(p => p.RequestId == requestId).AuthenticationString;
        Assert.Null(lan.Pairing.Approve(requestId, shown, remoteAccess: false));
        var body = Golden("pair-collect", "valid", file);
        body["requestId"] = requestId;
        body["claimToken"] = ticket["claimToken"]!.GetValue<string>();

        var reply = await PostJsonAsync(client, "v1/pair/collect", body);

        Assert.Equal(HttpStatusCode.OK, reply.Status);
        AssertValid("pair-credential", reply.Text);
        var credential = JsonNode.Parse(reply.Text)!;
        Assert.Equal(credential["deviceId"]!.GetValue<string>(), credential["device"]!["deviceId"]!.GetValue<string>());
        Assert.StartsWith(credential["deviceId"]!.GetValue<string>() + ".", credential["credential"]!.GetValue<string>(), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(InvalidCollect))]
    public async Task An_invalid_collect_golden_is_refused_at_the_request_check(string file)
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();

        AssertRequestRefused(await PostJsonAsync(client, "v1/pair/collect", Golden("pair-collect", "invalid", file)));
    }

    [Fact]
    public async Task The_reveal_golden_reveals_the_value_its_redeem_golden_committed_to()
    {
        await using var lan = await LanHarness.StartAsync(NoRedeemLimit);
        using var client = lan.NewHttpClient();
        var redeemBody = Golden("pair-redeem", "valid", "invite.json");
        UseInvite(redeemBody, lan.Pairing.CreateInvite(lan.Server.InviteEndpoint));
        var ticket = JsonNode.Parse((await PostJsonAsync(client, "v1/pair/redeem", redeemBody)).Text)!;
        var reveal = Golden("pair-collect", "valid", "reveal.json");
        reveal["requestId"] = ticket["requestId"]!.GetValue<string>();
        reveal["claimToken"] = ticket["claimToken"]!.GetValue<string>();

        var reply = await PostJsonAsync(client, "v1/pair/collect", reveal);

        Assert.Equal(HttpStatusCode.Forbidden, reply.Status); // revealed and waiting for the pilot
        Assert.Equal("retry", JsonNode.Parse(reply.Text)!["remedy"]!.GetValue<string>());
        Assert.Single(lan.Pairing.PendingApprovals());
    }

    [Fact]
    public async Task A_request_that_is_readable_but_unknown_is_not_mistaken_for_an_unreadable_one()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();

        var reply = await PostJsonAsync(client, "v1/pair/collect", Golden("pair-collect", "valid", "collect.json"));

        Assert.Equal(HttpStatusCode.Forbidden, reply.Status);
        Assert.Equal("device_not_approved", ErrorCode(reply.Text));
        Assert.Equal("pair_again", JsonNode.Parse(reply.Text)!["remedy"]!.GetValue<string>());
    }

    [Fact]
    public async Task The_file_list_responses_satisfy_their_contracts()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        using var client = lan.NewHttpClient();

        var none = await GetAsync(client, "v1/folders", credential);
        Assert.Equal(HttpStatusCode.OK, none.Status);
        AssertValid("folder-list", none.Text);
        Assert.Empty(JsonNode.Parse(none.Text)!["folders"]!.AsArray());

        Directory.CreateDirectory(Path.Combine(lan.ChartRoot, "Approach"));
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "ils-34l.pdf"), new byte[2048]);
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "empty.png"), []);
        var folder = lan.Files.AddFolder(lan.ChartRoot).Value!;
        var folders = await GetAsync(client, "v1/folders", credential);
        Assert.Equal(HttpStatusCode.OK, folders.Status);
        AssertValid("folder-list", folders.Text);
        Assert.Equal(folder.Id, JsonNode.Parse(folders.Text)!["folders"]![0]!["id"]!.GetValue<string>());

        var entries = await GetAsync(client, $"v1/folders/{folder.Id}/entries", credential);
        Assert.Equal(HttpStatusCode.OK, entries.Status);
        AssertValid("folder-entries", entries.Text);
        var list = JsonNode.Parse(entries.Text)!["entries"]!.AsArray();
        Assert.Equal(["Approach", "empty.png", "ils-34l.pdf"], list.Select(e => e!["name"]!.GetValue<string>()));
        Assert.False(list[0]!.AsObject().ContainsKey("length"));
        Assert.Equal(0, list[1]!["length"]!.GetValue<long>());
        Assert.Equal(2048, list[2]!["length"]!.GetValue<long>());

        var empty = await GetAsync(client, $"v1/folders/{folder.Id}/entries?path=Approach", credential);
        Assert.Equal(HttpStatusCode.OK, empty.Status);
        AssertValid("folder-entries", empty.Text);
        Assert.Empty(JsonNode.Parse(empty.Text)!["entries"]!.AsArray());
    }

    [Fact]
    public void A_response_that_breaks_its_contract_is_never_written()
    {
        var folders = new JsonObject
        {
            ["schemaVersion"] = "1.0",
            ["folders"] = new JsonArray(new JsonObject { ["id"] = "abcdefghijklmnop", ["name"] = "Charts", ["path"] = "C:\\Charts" }),
        };

        Assert.Throws<InvalidOperationException>(() => HttpErrors.Checked("folder-list", folders));
        folders["folders"]!.AsArray()[0]!.AsObject().Remove("path");
        Assert.Same(folders, HttpErrors.Checked("folder-list", folders));
    }

    [Theory]
    [MemberData(nameof(ValidControl))]
    public async Task A_valid_control_golden_queues_the_latest_snapshot_again(string file)
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        using var socket = await lan.ConnectTelemetryAsync(credential);
        Assert.Equal(0, (await ReceiveSnapshotAsync(socket)).Seq);

        await SendTextAsync(socket, GoldenFiles.Read("telemetry-control", "valid", file));

        var again = await ReceiveSnapshotAsync(socket);
        Assert.Equal(0, again.Seq);
        Assert.True(again.Full);
    }

    [Theory]
    [MemberData(nameof(InvalidControl))]
    public async Task An_invalid_control_golden_is_ignored_or_closes_the_socket_as_the_protocol_says(string file)
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        using var socket = await lan.ConnectTelemetryAsync(credential);
        await ReceiveSnapshotAsync(socket);
        var text = GoldenFiles.Read("telemetry-control", "invalid", file);

        await SendTextAsync(socket, text);

        if (JsonNode.Parse(text) is JsonObject)
        {
            // An object that is not a requestFull message is ignored: nothing is sent back and the socket stays usable.
            // A cancelled receive aborts a ClientWebSocket, so one receive stays pending and a later requestFull answers it.
            var buffer = new byte[8192];
            var pending = socket.ReceiveAsync(buffer, CancellationToken.None);
            Assert.NotSame(pending, await Task.WhenAny(pending, Task.Delay(400)));
            await SendTextAsync(socket, """{"type":"requestFull"}""");
            var answered = await pending.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(WebSocketMessageType.Text, answered.MessageType);
            Assert.True(TelemetryCodec.TryParse(System.Text.Encoding.UTF8.GetString(buffer, 0, answered.Count), out var snapshot, out _));
            Assert.True(snapshot!.Full);
        }
        else
        {
            Assert.Equal(1007, (await WaitForCloseAsync(socket)).Code);
        }
    }

    [Fact]
    public async Task A_control_message_is_honored_whatever_schema_version_it_carries()
    {
        await using var lan = await LanHarness.StartAsync();
        var credential = await lan.PairOverHttpAsync();
        lan.Hub.Publish(Snapshot(0));
        using var socket = await lan.ConnectTelemetryAsync(credential);
        await ReceiveSnapshotAsync(socket);

        await SendTextAsync(socket, """{"type":"requestFull","schemaVersion":"2.0"}""");

        Assert.True((await ReceiveSnapshotAsync(socket)).Full);
    }
}
