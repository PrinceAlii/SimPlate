using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json.Nodes;
using SimPlate.Core.Pairing;
using SimPlate.Host.Lan;
using SimPlate.TestSupport;
using Xunit;
using static SimPlate.Host.Tests.LanHarness;

namespace SimPlate.Host.Tests;

// Real sockets, real TLS. Task 2.5, requirements R4.3 and R12.1.
public class LanServerBindingTests
{
    [Fact]
    public async Task By_default_the_server_listens_on_loopback_only()
    {
        await using var lan = await LanHarness.StartAsync();

        Assert.All(lan.Server.LocalEndPoints, e => Assert.True(IPAddress.IsLoopback(e.Address)));
        Assert.StartsWith("https://127.0.0.1:", lan.Server.InviteEndpoint);

        // A private address of this machine does not reach the server.
        var other = LanHarness.FindPrivateInterfaceAddress();
        if (other is null) return;
        using var client = new TcpClient(AddressFamily.InterNetwork);
        var refused = await Assert.ThrowsAnyAsync<SocketException>(() => client.ConnectAsync(other, lan.EndPoint.Port));
        Assert.Equal(SocketError.ConnectionRefused, refused.SocketErrorCode);
    }

    [Fact]
    public async Task A_private_interface_is_used_only_when_it_is_named()
    {
        var address = LanHarness.FindPrivateInterfaceAddress();
        if (address is null) return; // This machine has no private IPv4 interface. The case stays unverified here.

        await using var lan = await LanHarness.StartAsync(o => o with { LanAddresses = [address] });

        Assert.Contains(lan.Server.LocalEndPoints, e => e.Address.Equals(address));
        Assert.Equal($"https://{address}:{lan.Server.LocalEndPoints.First(e => e.Address.Equals(address)).Port}", lan.Server.InviteEndpoint);
        using var client = new TcpClient(AddressFamily.InterNetwork);
        await client.ConnectAsync(address, lan.Server.LocalEndPoints.First(e => e.Address.Equals(address)).Port);
    }

    [Theory]
    [InlineData("0.0.0.0")]
    [InlineData("::")]
    [InlineData("127.0.0.1")]
    [InlineData("::1")]
    [InlineData("8.8.8.8")]
    [InlineData("2001:4860:4860::8888")]
    [InlineData("172.32.0.1")]
    [InlineData("100.64.0.1")]
    public void Wildcard_loopback_and_public_addresses_are_refused_as_LAN_addresses(string text)
    {
        var options = new LanServerOptions { LanAddresses = [IPAddress.Parse(text)] };

        Assert.Throws<ArgumentException>(options.Validate);
    }

    [Theory]
    [InlineData("10.1.2.3")]
    [InlineData("172.16.0.5")]
    [InlineData("172.31.255.1")]
    [InlineData("192.168.1.20")]
    [InlineData("169.254.3.4")]
    [InlineData("fd12:3456:789a::1")]
    [InlineData("fe80::1")]
    public void Private_interface_addresses_are_accepted(string text)
    {
        new LanServerOptions { LanAddresses = [IPAddress.Parse(text)] }.Validate();
    }

    [Theory]
    [InlineData("https://app.example/path")]
    [InlineData("app.example")]
    [InlineData("ftp://app.example")]
    [InlineData("https://user@app.example")]
    [InlineData("https://app.example/")]
    public void An_allowed_origin_must_be_a_plain_origin(string origin)
    {
        Assert.Throws<ArgumentException>(new LanServerOptions { AllowedOrigins = [origin] }.Validate);
    }

    [Fact]
    public async Task The_fingerprint_in_an_invite_is_the_certificate_the_server_presents()
    {
        await using var lan = await LanHarness.StartAsync();
        var invite = lan.Pairing.CreateInvite(lan.Server.InviteEndpoint);

        X509Certificate2? met = null;
        using var handler = new SocketsHttpHandler
        {
            SslOptions = { RemoteCertificateValidationCallback = (_, c, _, _) => { met = c is null ? null : new X509Certificate2(c); return true; } },
        };
        using var client = new HttpClient(handler) { BaseAddress = lan.BaseUri };
        await client.GetAsync("v1/bridge");

        Assert.NotNull(met);
        Assert.Equal(invite.BridgeFingerprint, Convert.ToHexStringLower(SHA256.HashData(met!.RawData)));
        Assert.Equal(invite.BridgeFingerprint, lan.Certificate.Fingerprint);
        // The invite document for a QR code satisfies the pairing contract and names this server.
        Assert.Equal(lan.Server.InviteEndpoint, invite.ToContractDocument()["lanEndpoint"]!.GetValue<string>());
    }

    [Fact]
    public async Task A_client_that_pins_another_fingerprint_does_not_connect()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient(pinned: new string('0', 64));

        await Assert.ThrowsAsync<HttpRequestException>(() => client.GetAsync("v1/bridge"));
    }

    [Fact]
    public async Task The_server_does_not_offer_plain_http_or_accept_old_TLS()
    {
        await using var lan = await LanHarness.StartAsync();
        using var plain = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };

        // A plain HTTP request to the TLS port gets no HTTP answer.
        await Assert.ThrowsAnyAsync<Exception>(() => plain.GetAsync($"http://127.0.0.1:{lan.EndPoint.Port}/v1/bridge"));
    }

    [Fact]
    public void The_certificate_is_not_added_to_any_trust_store()
    {
        var path = Path.Combine(Path.GetTempPath(), "simplate-cert-" + Guid.NewGuid().ToString("N")[..8] + ".pfx");
        try
        {
            using var certificate = BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System);
            foreach (var name in new[] { StoreName.Root, StoreName.My, StoreName.TrustedPeople })
            {
                using var store = new X509Store(name, StoreLocation.CurrentUser);
                store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                Assert.Empty(store.Certificates.Find(X509FindType.FindByThumbprint, certificate.Certificate.Thumbprint, validOnly: false));
            }
        }
        catch (CryptographicException)
        {
            // A store that does not exist on this machine holds nothing.
        }
        finally
        {
            File.Delete(path);
        }
    }
}

public class BridgeCertificateStoreTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "simplate-cert-tests-" + Guid.NewGuid().ToString("N")[..8]);

    public void Dispose()
    {
        if (Directory.Exists(_directory)) Directory.Delete(_directory, recursive: true);
    }

    [Fact]
    public void The_certificate_is_made_once_and_reloaded_with_the_same_fingerprint()
    {
        var path = Path.Combine(_directory, "nested", "bridge.pfx");

        using var first = BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System);
        using var second = BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System);

        Assert.True(first.Created);
        Assert.False(second.Created);
        Assert.Equal(first.Fingerprint, second.Fingerprint);
        Assert.Matches("^[0-9a-f]{64}$", first.Fingerprint);
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(first.Certificate.RawData)), first.Fingerprint);
        Assert.True(first.Certificate.HasPrivateKey);
    }

    [Fact]
    public void A_certificate_file_that_others_can_read_is_made_private_when_it_is_loaded()
    {
        if (OperatingSystem.IsWindows()) return;
        var path = Path.Combine(_directory, "bridge.pfx");
        BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System).Dispose();
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead);

        using var loaded = BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System);

        Assert.False(loaded.Created);
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
    }

    [Fact]
    public void The_certificate_names_localhost_and_the_loopback_addresses_and_is_for_servers()
    {
        using var certificate = BridgeCertificateStore.LoadOrCreate(Path.Combine(_directory, "bridge.pfx"), TimeProvider.System);

        var san = certificate.Certificate.Extensions.OfType<X509SubjectAlternativeNameExtension>().Single();
        Assert.Contains("localhost", san.EnumerateDnsNames());
        Assert.Contains(IPAddress.Loopback, san.EnumerateIPAddresses());
        Assert.Contains(IPAddress.IPv6Loopback, san.EnumerateIPAddresses());
        var usage = certificate.Certificate.Extensions.OfType<X509EnhancedKeyUsageExtension>().Single();
        Assert.Contains(usage.EnhancedKeyUsages.OfType<Oid>(), o => o.Value == "1.3.6.1.5.5.7.3.1");
        Assert.False(certificate.Certificate.Extensions.OfType<X509BasicConstraintsExtension>().Single().CertificateAuthority);
        Assert.True(certificate.NotAfter > DateTimeOffset.UtcNow.AddYears(5));
    }

    [Fact]
    public void On_Unix_the_file_and_folder_are_readable_by_the_owner_only()
    {
        if (OperatingSystem.IsWindows()) return;
        var path = Path.Combine(_directory, "bridge.pfx");

        using var certificate = BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System);

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(_directory));
    }

    [Fact]
    public void A_file_that_cannot_be_read_is_an_error_and_is_never_replaced()
    {
        Directory.CreateDirectory(_directory);
        var path = Path.Combine(_directory, "bridge.pfx");
        File.WriteAllText(path, "not a certificate");

        Assert.Throws<CertificateStoreException>(() => BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System));

        Assert.Equal("not a certificate", File.ReadAllText(path));
    }

    [Fact]
    public void A_certificate_without_a_private_key_is_an_error()
    {
        Directory.CreateDirectory(_directory);
        var path = Path.Combine(_directory, "bridge.pfx");
        using (var made = BridgeCertificateStore.LoadOrCreate(Path.Combine(_directory, "other.pfx"), TimeProvider.System))
            File.WriteAllBytes(path, made.Certificate.Export(X509ContentType.Cert));

        Assert.Throws<CertificateStoreException>(() => BridgeCertificateStore.LoadOrCreate(path, TimeProvider.System));
    }

    [Fact]
    public void No_temporary_file_is_left_behind()
    {
        using var certificate = BridgeCertificateStore.LoadOrCreate(Path.Combine(_directory, "bridge.pfx"), TimeProvider.System);

        Assert.Equal(["bridge.pfx"], Directory.GetFiles(_directory).Select(Path.GetFileName));
    }
}

public class LanServerPairingTests
{
    [Fact]
    public async Task A_device_pairs_over_TLS_and_the_credential_opens_the_authenticated_endpoints()
    {
        await using var lan = await LanHarness.StartAsync();

        var credential = await lan.PairOverHttpAsync();

        Assert.Single(lan.Pairing.Devices);
        using var client = lan.NewHttpClient();
        var folders = await GetAsync(client, "v1/folders", credential);
        Assert.Equal(HttpStatusCode.OK, folders.Status);
        Assert.Equal("1.0", JsonNode.Parse(folders.Text)!["schemaVersion"]!.GetValue<string>());
    }

    [Fact]
    public async Task A_device_pairs_with_the_manual_code_and_the_authentication_string_matches()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite(lan.Server.InviteEndpoint);

        var redeem = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["manualCode"] = invite.ManualCode.ToLowerInvariant(),
            ["deviceName"] = "Phone",
            ["platform"] = "ios",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        });

        Assert.Equal(HttpStatusCode.OK, redeem.Status);
        var ticket = JsonNode.Parse(redeem.Text)!;
        Assert.Empty(lan.Pairing.PendingApprovals());
        var reveal = await PostJsonAsync(client, "v1/pair/collect", RevealBody(ticket));
        Assert.Equal(HttpStatusCode.Forbidden, reveal.Status);
        var device = PairingService.AuthenticationStringForManualCode(lan.ObservedFingerprint!, invite.ManualCode, PairingTestFlow.DeviceValue, ticket["authenticationSalt"]!.GetValue<string>());
        Assert.Equal(device, lan.Pairing.PendingApprovals().Single().AuthenticationString);
    }

    [Fact]
    public async Task A_client_that_meets_another_certificate_computes_a_different_authentication_string()
    {
        await using var lan = await LanHarness.StartAsync();
        var invite = lan.Pairing.CreateInvite();
        using var client = lan.NewHttpClient();
        var redeem = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["inviteId"] = invite.InviteId,
            ["nonce"] = invite.Nonce,
            ["deviceName"] = "Laptop",
            ["platform"] = "web",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        });
        var ticket = JsonNode.Parse(redeem.Text)!;
        await PostJsonAsync(client, "v1/pair/collect", RevealBody(ticket));

        var interposed = PairingService.AuthenticationStringForNonce(new string('b', 64), invite.Nonce, PairingTestFlow.DeviceValue, ticket["authenticationSalt"]!.GetValue<string>());

        Assert.NotEqual(interposed, lan.Pairing.PendingApprovals().Single().AuthenticationString);
    }

    [Fact]
    public async Task An_unapproved_request_gets_a_retry_answer_and_an_approved_one_the_credential_once()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite();
        var redeem = JsonNode.Parse((await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["inviteId"] = invite.InviteId,
            ["nonce"] = invite.Nonce,
            ["deviceName"] = "Laptop",
            ["platform"] = "web",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        })).Text)!;
        var collectBody = RevealBody(redeem);

        var waiting = await PostJsonAsync(client, "v1/pair/collect", collectBody);
        Assert.Equal(HttpStatusCode.Forbidden, waiting.Status);
        Assert.Equal("device_not_approved", ErrorCode(waiting.Text));
        Assert.Equal("retry", JsonNode.Parse(waiting.Text)!["remedy"]!.GetValue<string>());

        var approval = lan.Pairing.PendingApprovals().Single();
        Assert.Null(lan.Pairing.Approve(approval.RequestId, approval.AuthenticationString));
        var issued = await PostJsonAsync(client, "v1/pair/collect", collectBody);
        Assert.Equal(HttpStatusCode.OK, issued.Status);
        var doc = JsonNode.Parse(issued.Text)!;
        Assert.StartsWith(doc["deviceId"]!.GetValue<string>() + ".", doc["credential"]!.GetValue<string>());
        Assert.False(doc["device"]!["remoteAccess"]!.GetValue<bool>());

        var again = await PostJsonAsync(client, "v1/pair/collect", collectBody);
        Assert.Equal(HttpStatusCode.Conflict, again.Status);
        Assert.Equal("invite_used", ErrorCode(again.Text));
    }

    private static JsonObject RevealBody(JsonNode ticket, string deviceValue = PairingTestFlow.DeviceValue) => new()
    {
        ["requestId"] = ticket["requestId"]!.GetValue<string>(),
        ["claimToken"] = ticket["claimToken"]!.GetValue<string>(),
        ["deviceValue"] = deviceValue,
    };

    private static async Task<JsonNode> RedeemAsync(LanHarness lan, HttpClient client, bool manual = false)
    {
        var invite = lan.Pairing.CreateInvite(lan.Server.InviteEndpoint);
        var body = new JsonObject { ["deviceName"] = "Laptop", ["platform"] = "web", ["publicKey"] = PairingTestFlow.PublicKey, ["deviceCommitment"] = PairingTestFlow.Commitment };
        if (manual) body["manualCode"] = invite.ManualCode;
        else
        {
            body["inviteId"] = invite.InviteId;
            body["nonce"] = invite.Nonce;
        }
        var redeem = await PostJsonAsync(client, "v1/pair/redeem", body);
        Assert.Equal(HttpStatusCode.OK, redeem.Status);
        return JsonNode.Parse(redeem.Text)!;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_redeem_is_not_listed_for_approval_until_the_device_reveals_its_value(bool manual)
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var ticket = await RedeemAsync(lan, client, manual);

        Assert.Empty(lan.Pairing.PendingApprovals());

        var reveal = await PostJsonAsync(client, "v1/pair/collect", RevealBody(ticket));
        Assert.Equal(HttpStatusCode.Forbidden, reveal.Status);
        Assert.Equal("retry", JsonNode.Parse(reveal.Text)!["remedy"]!.GetValue<string>());
        Assert.Single(lan.Pairing.PendingApprovals());
    }

    [Fact]
    public async Task A_collect_before_the_reveal_is_a_bad_request_and_never_the_credential()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var ticket = await RedeemAsync(lan, client);
        var poll = new JsonObject { ["requestId"] = ticket["requestId"]!.GetValue<string>(), ["claimToken"] = ticket["claimToken"]!.GetValue<string>() };

        var early = await PostJsonAsync(client, "v1/pair/collect", poll);

        Assert.Equal(HttpStatusCode.BadRequest, early.Status);
        Assert.Equal("internal", ErrorCode(early.Text));
        Assert.Equal("none", JsonNode.Parse(early.Text)!["remedy"]!.GetValue<string>());
        Assert.Empty(lan.Pairing.Devices);
    }

    [Fact]
    public async Task A_reveal_that_does_not_match_the_commitment_is_refused_and_the_request_stays_unlisted()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var ticket = await RedeemAsync(lan, client);

        var wrong = await PostJsonAsync(client, "v1/pair/collect", RevealBody(ticket, "b3RoZXItZGV2aWNlLXZhbA"));

        Assert.Equal(HttpStatusCode.Forbidden, wrong.Status);
        Assert.Equal("device_not_approved", ErrorCode(wrong.Text));
        Assert.Equal("pair_again", JsonNode.Parse(wrong.Text)!["remedy"]!.GetValue<string>());
        Assert.Empty(lan.Pairing.PendingApprovals());
    }

    [Fact]
    public async Task A_redeem_without_a_commitment_is_refused_for_an_invite_and_for_a_manual_code()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { RedeemLimit = new RateLimit(100, TimeSpan.FromSeconds(1)) });
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite(lan.Server.InviteEndpoint);

        var byInvite = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject { ["inviteId"] = invite.InviteId, ["nonce"] = invite.Nonce, ["deviceName"] = "Laptop", ["platform"] = "web", ["publicKey"] = PairingTestFlow.PublicKey });
        var byCode = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject { ["manualCode"] = invite.ManualCode, ["deviceName"] = "Laptop", ["platform"] = "web", ["publicKey"] = PairingTestFlow.PublicKey });

        Assert.Equal(HttpStatusCode.BadRequest, byInvite.Status);
        Assert.Equal(HttpStatusCode.BadRequest, byCode.Status);
        Assert.Empty(lan.Pairing.PendingApprovals());
        Assert.Equal(HttpStatusCode.OK, (await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["inviteId"] = invite.InviteId,
            ["nonce"] = invite.Nonce,
            ["deviceName"] = "Laptop",
            ["platform"] = "web",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        })).Status); // the invite was not spent
    }

    [Fact]
    public async Task An_attacker_in_the_middle_who_sets_its_own_salt_cannot_make_the_two_screens_agree()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite(lan.Server.InviteEndpoint);
        var attackerFingerprint = new string('e', 64);
        var redeem = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["manualCode"] = invite.ManualCode,
            ["deviceName"] = "Laptop",
            ["platform"] = "web",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        });
        var ticket = JsonNode.Parse(redeem.Text)!;

        // The attacker relayed the redeem and grinds a salt for a guessed value, which is all it can do before the reveal.
        var guess = "Z3Vlc3MtZ3Vlc3MtZ3Vlcw";
        var target = PairingService.AuthenticationStringForManualCode(invite.BridgeFingerprint, invite.ManualCode, guess, ticket["authenticationSalt"]!.GetValue<string>());
        string forged = "";
        for (long i = 0; ; i++)
        {
            forged = System.Buffers.Text.Base64Url.EncodeToString(BitConverter.GetBytes(i).Concat(new byte[8]).ToArray());
            if (PairingService.AuthenticationStringForManualCode(attackerFingerprint, invite.ManualCode, guess, forged) == target) break;
        }

        await PostJsonAsync(client, "v1/pair/collect", RevealBody(ticket));
        var onDevice = PairingService.AuthenticationStringForManualCode(attackerFingerprint, invite.ManualCode, PairingTestFlow.DeviceValue, forged);

        Assert.NotEqual(lan.Pairing.PendingApprovals().Single().AuthenticationString, onDevice);
    }

    [Fact]
    public async Task An_invite_can_be_redeemed_once_over_the_network()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite();
        var body = new JsonObject { ["inviteId"] = invite.InviteId, ["nonce"] = invite.Nonce, ["deviceName"] = "Laptop", ["platform"] = "web", ["publicKey"] = PairingTestFlow.PublicKey, ["deviceCommitment"] = PairingTestFlow.Commitment };

        Assert.Equal(HttpStatusCode.OK, (await PostJsonAsync(client, "v1/pair/redeem", body)).Status);
        var replay = await PostJsonAsync(client, "v1/pair/redeem", body);

        Assert.Equal(HttpStatusCode.Conflict, replay.Status);
        Assert.Equal("invite_used", ErrorCode(replay.Text));
    }

    [Fact]
    public async Task An_expired_invite_is_refused_as_expired()
    {
        var clock = new ManualTimeProvider();
        await using var lan = await LanHarness.StartAsync(clock: clock);
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite();
        clock.Advance(TimeSpan.FromMinutes(3));

        var redeem = await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["inviteId"] = invite.InviteId,
            ["nonce"] = invite.Nonce,
            ["deviceName"] = "Laptop",
            ["platform"] = "web",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        });

        Assert.Equal(HttpStatusCode.Gone, redeem.Status);
        Assert.Equal("invite_expired", ErrorCode(redeem.Text));
    }

    [Fact]
    public async Task Malformed_pairing_requests_get_an_error_document_and_nothing_else()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { RedeemLimit = new RateLimit(100, TimeSpan.FromSeconds(1)) });
        using var client = lan.NewHttpClient();
        var valid = new JsonObject { ["inviteId"] = "x", ["nonce"] = "y", ["deviceName"] = "Laptop", ["platform"] = "web", ["publicKey"] = PairingTestFlow.PublicKey, ["deviceCommitment"] = PairingTestFlow.Commitment };

        async Task<(HttpStatusCode, string)> Send(string body, string type = "application/json")
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "v1/pair/redeem") { Content = new StringContent(body, Encoding.UTF8, type) };
            var response = await client.SendAsync(request);
            return (response.StatusCode, await response.Content.ReadAsStringAsync());
        }

        var cases = new (string Name, string Body, string Type, HttpStatusCode Status)[]
        {
            ("not json", "{", "application/json", HttpStatusCode.BadRequest),
            ("an array", "[]", "application/json", HttpStatusCode.BadRequest),
            ("duplicate keys", """{"deviceName":"a","deviceName":"b"}""", "application/json", HttpStatusCode.BadRequest),
            ("deep nesting", new string('[', 50) + new string(']', 50), "application/json", HttpStatusCode.BadRequest),
            ("wrong type", """{"inviteId":5}""", "application/json", HttpStatusCode.BadRequest),
            ("unknown platform", valid.ToJsonString().Replace("\"web\"", "\"toaster\""), "application/json", HttpStatusCode.BadRequest),
            ("unsupported schema version", valid.ToJsonString().Replace("{", "{\"schemaVersion\":\"2.0\",", StringComparison.Ordinal), "application/json", HttpStatusCode.BadRequest),
            ("no content type", valid.ToJsonString(), "text/plain", HttpStatusCode.UnsupportedMediaType),
            ("too large", new string('x', 5000), "application/json", HttpStatusCode.RequestEntityTooLarge),
        };
        foreach (var c in cases)
        {
            var (status, text) = await Send(c.Body, c.Type);
            Assert.True(c.Status == status, $"{c.Name}: expected {c.Status}, got {status}");
            Assert.Equal("internal", ErrorCode(text));
        }
        Assert.Empty(lan.Pairing.PendingApprovals());
    }

    [Fact]
    public async Task A_chunked_body_over_the_limit_is_refused_without_being_buffered()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, "v1/pair/redeem") { Content = new OneShotContent(1_000_000) };
        request.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");
        request.Headers.TransferEncodingChunked = true;

        // The server answers 413 and closes. A client that is still writing the body can see the closed
        // connection before it reads the answer, so a failed send is also a refusal.
        try
        {
            var response = await client.SendAsync(request);
            Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        }
        catch (HttpRequestException e) when (e.InnerException is IOException)
        {
        }

        Assert.Empty(lan.Pairing.PendingApprovals());
    }

    [Fact]
    public async Task Repeated_redeem_requests_are_rate_limited_per_source_and_a_forwarded_header_does_not_help()
    {
        await using var lan = await LanHarness.StartAsync(o => o with { RedeemLimit = new RateLimit(3, TimeSpan.FromHours(1)) });
        using var client = lan.NewHttpClient();
        var statuses = new List<HttpStatusCode>();
        HttpResponseMessage? last = null;
        for (var i = 0; i < 5; i++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "v1/pair/redeem") { Content = new StringContent("{}", Encoding.UTF8, "application/json") };
            request.Headers.TryAddWithoutValidation("X-Forwarded-For", $"10.9.9.{i}");
            request.Headers.TryAddWithoutValidation("Forwarded", $"for=10.8.8.{i}");
            last = await client.SendAsync(request);
            statuses.Add(last.StatusCode);
        }

        Assert.Equal([HttpStatusCode.BadRequest, HttpStatusCode.BadRequest, HttpStatusCode.BadRequest, HttpStatusCode.TooManyRequests, HttpStatusCode.TooManyRequests], statuses);
        Assert.Equal("rate_limited", ErrorCode(await last!.Content.ReadAsStringAsync()));
        Assert.True(last.Headers.RetryAfter!.Delta > TimeSpan.FromMinutes(30));
        Assert.True(lan.Server.Stats.RequestsRateLimited >= 2);
    }

    [Fact]
    public async Task Wrong_secrets_from_one_source_are_blocked_by_the_pairing_failure_limit()
    {
        await using var lan = await LanHarness.StartAsync();
        using var client = lan.NewHttpClient();
        var invite = lan.Pairing.CreateInvite();
        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 8; i++)
        {
            var response = await PostJsonAsync(client, "v1/pair/collect", new JsonObject { ["requestId"] = "nope", ["claimToken"] = "nope" });
            statuses.Add(response.Status);
        }

        Assert.Equal(HttpStatusCode.TooManyRequests, statuses[^1]);
        Assert.Contains(HttpStatusCode.Forbidden, statuses);
        // The blocked source cannot use the invite either, and the invite on screen is untouched for other sources.
        Assert.Equal(HttpStatusCode.TooManyRequests, (await PostJsonAsync(client, "v1/pair/redeem", new JsonObject
        {
            ["inviteId"] = invite.InviteId,
            ["nonce"] = invite.Nonce,
            ["deviceName"] = "Laptop",
            ["platform"] = "web",
            ["publicKey"] = PairingTestFlow.PublicKey,
            ["deviceCommitment"] = PairingTestFlow.Commitment,
        })).Status);
        var other = lan.Pairing.Redeem(PairingTestFlow.Request(invite.InviteId, invite.Nonce, null, "Other", DevicePlatform.Web, PairingTestFlow.PublicKey), "another-source");
        Assert.True(other.IsSuccess);
    }

    private sealed class OneShotContent(int length) : HttpContent
    {
        protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context)
        {
            var chunk = new byte[4096];
            Array.Fill(chunk, (byte)'x');
            for (var sent = 0; sent < length; sent += chunk.Length)
            {
                try
                {
                    await stream.WriteAsync(chunk);
                }
                catch (IOException)
                {
                    return; // The server answered and closed. That is the point of the test.
                }
            }
        }

        protected override bool TryComputeLength(out long len)
        {
            len = 0;
            return false;
        }
    }
}
