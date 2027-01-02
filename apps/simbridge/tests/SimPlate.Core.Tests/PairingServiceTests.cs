using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using SimPlate.Contracts;
using SimPlate.Core.Pairing;
using SimPlate.Messages;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// VC-PAIR-1 (expiry), VC-PAIR-2 (single use, replay), VC-PAIR-3 (per-device credential, approval),
// VC-PAIR-4 (revocation), VC-PAIR-6 (remote access off by default), VC-PAIR-7 (re-pairing, rate limits).
public class PairingServiceTests
{
    private const string Fingerprint = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private const string PublicKey = "kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk";
    private const string Lan = "lan-a";

    private readonly ManualTimeProvider _clock = new();
    private readonly InMemoryPairingStore _store = new();
    private readonly PairingService _service;

    public PairingServiceTests() => _service = new PairingService(Fingerprint, _store, _clock);

    private static RedeemRequest ByQr(PairingInvite i, string name = "Laptop", DevicePlatform platform = DevicePlatform.Web) =>
        PairingTestFlow.Request(i.InviteId, i.Nonce, null, name, platform, PublicKey);

    private static RedeemRequest ByCode(string code, string name = "Laptop") =>
        PairingTestFlow.Request(null, null, code, name, DevicePlatform.Web, PublicKey);

    /// <summary>Runs the whole flow and returns the issued credential.</summary>
    private IssuedCredential Pair(bool remoteAccess = false, string name = "Laptop", string source = Lan)
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite, name), source).Value!;
        Assert.Null(PairingTestFlow.Approve(_service, ticket, remoteAccess));
        return _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, source).Value!;
    }

    // Invite

    [Fact]
    public void The_invite_document_validates_against_the_pairing_contract()
    {
        var invite = _service.CreateInvite("192.168.1.20:8443");
        var doc = invite.ToContractDocument();
        Assert.True(ContractSchemas.Validator.Validate("pairing", doc.ToJsonString()).IsValid);
        Assert.Equal("invite", doc["kind"]!.GetValue<string>());
        Assert.True(doc["singleUse"]!.GetValue<bool>());
        Assert.Equal(Fingerprint, doc["bridgeFingerprint"]!.GetValue<string>());
        Assert.Equal("192.168.1.20:8443", doc["lanEndpoint"]!.GetValue<string>());
        Assert.True(doc["nonce"]!.GetValue<string>().Length >= 16);
        Assert.Equal(_clock.GetUtcNow() + TimeSpan.FromMinutes(2), invite.ExpiresAt);
    }

    [Fact]
    public void The_invite_without_an_endpoint_still_validates_and_leaves_the_field_out()
    {
        var doc = _service.CreateInvite().ToContractDocument();
        Assert.Null(doc["lanEndpoint"]);
        Assert.True(ContractSchemas.Validator.Validate("pairing", doc.ToJsonString()).IsValid);
    }

    [Fact]
    public void Every_invite_has_fresh_secrets_and_the_manual_code_uses_only_unambiguous_characters()
    {
        var invites = Enumerable.Range(0, 50).Select(_ => _service.CreateInvite()).ToArray();
        Assert.Equal(50, invites.Select(i => i.InviteId).Distinct().Count());
        Assert.Equal(50, invites.Select(i => i.Nonce).Distinct().Count());
        Assert.Equal(50, invites.Select(i => i.ManualCode).Distinct().Count());
        Assert.All(invites, i => Assert.Matches("^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$", i.ManualCode));
    }

    [Fact]
    public void The_manual_code_can_be_typed_in_lower_case_without_the_hyphen_or_with_spaces()
    {
        foreach (var variant in new Func<string, string>[]
        {
            c => c,
            c => c.ToLowerInvariant(),
            c => c.Replace("-", ""),
            c => c.Replace("-", " ").ToLowerInvariant(),
            c => "  " + c + " ",
        })
        {
            var invite = _service.CreateInvite();
            Assert.True(_service.Redeem(ByCode(variant(invite.ManualCode)), Lan).IsSuccess, variant(invite.ManualCode));
        }
    }

    [Fact]
    public void The_fingerprint_must_be_64_lowercase_hex_characters()
    {
        Assert.Throws<ArgumentException>(() => new PairingService("abc", _store, _clock));
        Assert.Throws<ArgumentException>(() => new PairingService(new string('A', 64), _store, _clock));
        Assert.Equal("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", PairingService.FingerprintOf([]));
    }

    // Expiry (VC-PAIR-1)

    [Fact]
    public void An_invite_can_be_redeemed_until_it_expires_and_not_after()
    {
        var invite = _service.CreateInvite();
        _clock.Advance(TimeSpan.FromMinutes(2) - TimeSpan.FromMilliseconds(1));
        Assert.True(_service.Redeem(ByQr(invite), Lan).IsSuccess);

        var late = _service.CreateInvite();
        _clock.Advance(TimeSpan.FromMinutes(2));
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByQr(late), Lan).Error);
    }

    [Fact]
    public void An_expired_manual_code_is_rejected()
    {
        var invite = _service.CreateInvite();
        _clock.Advance(TimeSpan.FromMinutes(3));
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByCode(invite.ManualCode), Lan).Error);
    }

    [Fact]
    public void Changing_the_wall_clock_does_not_extend_or_cut_an_invite()
    {
        var invite = _service.CreateInvite();
        _clock.JumpWallClock(TimeSpan.FromHours(-2));
        _clock.Advance(TimeSpan.FromMinutes(3));
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByQr(invite), Lan).Error);

        var fresh = _service.CreateInvite();
        _clock.JumpWallClock(TimeSpan.FromHours(5));
        Assert.True(_service.Redeem(ByQr(fresh), Lan).IsSuccess);
    }

    [Fact]
    public void A_new_invite_replaces_the_old_one()
    {
        var first = _service.CreateInvite();
        var second = _service.CreateInvite();
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByQr(first), Lan).Error);
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByCode(first.ManualCode), Lan).Error);
        Assert.True(_service.Redeem(ByQr(second), Lan).IsSuccess);
    }

    // Single use and replay (VC-PAIR-2)

    [Fact]
    public void An_invite_works_once_by_qr()
    {
        var invite = _service.CreateInvite();
        Assert.True(_service.Redeem(ByQr(invite), Lan).IsSuccess);
        Assert.Equal(BridgeError.InviteUsed, _service.Redeem(ByQr(invite), Lan).Error);
        Assert.Equal(BridgeError.InviteUsed, _service.Redeem(ByQr(invite), "lan-b").Error);
    }

    [Fact]
    public void An_invite_used_by_qr_cannot_be_reused_by_its_manual_code_and_the_other_way_round()
    {
        var a = _service.CreateInvite();
        Assert.True(_service.Redeem(ByQr(a), Lan).IsSuccess);
        Assert.Equal(BridgeError.InviteUsed, _service.Redeem(ByCode(a.ManualCode), "lan-b").Error);

        var b = _service.CreateInvite();
        Assert.True(_service.Redeem(ByCode(b.ManualCode), Lan).IsSuccess);
        Assert.Equal(BridgeError.InviteUsed, _service.Redeem(ByQr(b), "lan-c").Error);
    }

    [Fact]
    public void A_captured_invite_replayed_after_pairing_finished_gets_nothing()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), Lan).Value!;
        PairingTestFlow.Approve(_service, ticket);
        var issued = _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).Value!;

        var replay = _service.Redeem(ByQr(invite, "Attacker"), "lan-evil");
        Assert.Equal(BridgeError.InviteUsed, replay.Error);
        Assert.Single(_service.Devices);
        Assert.Empty(_service.PendingApprovals());
        Assert.True(_service.Authenticate(issued.Credential, Lan).IsAuthorized);
    }

    [Fact]
    public void The_credential_is_returned_once()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), Lan).Value!;
        PairingTestFlow.Approve(_service, ticket);
        Assert.True(_service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).IsSuccess);
        Assert.Equal(BridgeError.InviteUsed, _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).Error);
        Assert.Single(_service.Devices);
    }

    [Fact]
    public void The_credential_cannot_be_collected_without_the_claim_token()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), Lan).Value!;
        PairingTestFlow.Approve(_service, ticket);
        Assert.Equal(BridgeError.NotApproved, _service.CollectCredential(ticket.RequestId, "", "lan-evil").Error);
        Assert.Equal(BridgeError.NotApproved, _service.CollectCredential(ticket.RequestId, ticket.RequestId, "lan-evil").Error);
        Assert.Equal(BridgeError.NotApproved, _service.CollectCredential("unknown-request", ticket.ClaimToken, "lan-evil").Error);
        Assert.Empty(_service.Devices);
        Assert.True(_service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).IsSuccess);
    }

    [Theory]
    [InlineData("wrong-nonce")]
    [InlineData("")]
    public void A_wrong_nonce_is_refused_without_saying_why(string nonce)
    {
        var invite = _service.CreateInvite();
        var result = _service.Redeem(PairingTestFlow.Request(invite.InviteId, nonce, null, "Laptop", DevicePlatform.Web, PublicKey), Lan);
        Assert.Equal(BridgeError.InviteExpired, result.Error);
    }

    [Fact]
    public void An_unknown_invite_id_gets_the_same_answer_as_a_wrong_nonce()
    {
        var invite = _service.CreateInvite();
        var unknown = _service.Redeem(PairingTestFlow.Request("no-such-invite", invite.Nonce, null, "Laptop", DevicePlatform.Web, PublicKey), Lan);
        Assert.Equal(BridgeError.InviteExpired, unknown.Error);
    }

    [Fact]
    public void A_request_with_neither_a_nonce_nor_a_code_is_refused()
    {
        _service.CreateInvite();
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(PairingTestFlow.Request(null, null, null, "Laptop", DevicePlatform.Web, PublicKey), Lan).Error);
        Assert.False(_service.Redeem(PairingTestFlow.Request("only-id", null, null, "Laptop", DevicePlatform.Web, PublicKey), Lan).IsSuccess);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("bad\nname")]
    public void A_device_name_that_is_empty_or_has_control_characters_is_refused(string name)
    {
        var invite = _service.CreateInvite();
        Assert.False(_service.Redeem(ByQr(invite, name), Lan).IsSuccess);
    }

    [Fact]
    public void A_device_name_is_limited_to_the_contract_length_and_undefined_platforms_are_refused()
    {
        var invite = _service.CreateInvite();
        Assert.False(_service.Redeem(ByQr(invite, new string('n', 81)), Lan).IsSuccess);
        Assert.False(_service.Redeem(PairingTestFlow.Request(invite.InviteId, invite.Nonce, null, "ok", (DevicePlatform)99, PublicKey), Lan).IsSuccess);
        Assert.False(_service.Redeem(PairingTestFlow.Request(invite.InviteId, invite.Nonce, null, "ok", DevicePlatform.Ios, "short"), Lan).IsSuccess);
        Assert.True(_service.Redeem(ByQr(invite, new string('n', 80)), Lan).IsSuccess);
    }

    // Approval (VC-PAIR-3)

    [Fact]
    public void Redeeming_does_not_pair_the_device_until_windows_approves()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite, "Kitchen iPad", DevicePlatform.Ios), Lan).Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, ticket, source: Lan));

        var pending = Assert.Single(_service.PendingApprovals());
        Assert.Equal("Kitchen iPad", pending.DeviceName);
        Assert.Equal(DevicePlatform.Ios, pending.Platform);
        Assert.Empty(_service.Devices);

        var early = _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan);
        Assert.Equal(BridgeError.AwaitingApproval, early.Error);
        Assert.Equal("retry", early.Error!.Remedy);
        Assert.Empty(_service.Devices);
    }

    [Fact]
    public void A_denied_request_never_gets_a_credential()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), Lan).Value!;
        Assert.Null(_service.Deny(ticket.RequestId));
        Assert.Equal(BridgeError.NotApproved, _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).Error);
        Assert.Equal(BridgeError.InviteUsed, PairingTestFlow.Approve(_service, ticket));
        Assert.Empty(_service.Devices);
        Assert.Empty(_service.PendingApprovals());
    }

    [Fact]
    public void An_approval_that_is_not_collected_in_time_expires_and_issues_nothing()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), Lan).Value!;
        _clock.Advance(TimeSpan.FromMinutes(5));
        Assert.Equal(BridgeError.InviteExpired, PairingTestFlow.Approve(_service, ticket));
        Assert.Equal(BridgeError.NotApproved, _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).Error);
        Assert.Empty(_service.Devices);
        Assert.Empty(_service.PendingApprovals());
    }

    [Fact]
    public void An_approved_request_that_is_collected_late_is_refused()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), Lan).Value!;
        PairingTestFlow.Approve(_service, ticket);
        _clock.Advance(TimeSpan.FromMinutes(5));
        Assert.False(_service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).IsSuccess);
        Assert.Empty(_service.Devices);
    }

    [Fact]
    public void Each_device_gets_its_own_credential_and_id()
    {
        var a = Pair(name: "Laptop");
        var b = Pair(name: "iPad");
        Assert.NotEqual(a.DeviceId, b.DeviceId);
        Assert.NotEqual(a.Credential, b.Credential);
        Assert.Equal(a.DeviceId, _service.Authenticate(a.Credential, Lan).Device!.DeviceId);
        Assert.Equal(b.DeviceId, _service.Authenticate(b.Credential, Lan).Device!.DeviceId);
        Assert.Matches("^[A-Za-z0-9_-]{6,64}$", a.DeviceId);
    }

    [Fact]
    public void Too_many_pending_requests_are_refused()
    {
        for (var i = 0; i < 8; i++) Assert.True(_service.Redeem(ByQr(_service.CreateInvite()), $"lan-{i}").IsSuccess);
        Assert.Equal(BridgeError.RateLimited, _service.Redeem(ByQr(_service.CreateInvite()), "lan-9").Error);
    }

    // Credential storage and use

    [Fact]
    public void Only_a_hash_of_the_credential_is_kept()
    {
        var issued = Pair();
        var secret = issued.Credential[(issued.DeviceId.Length + 1)..];
        var stored = Assert.Single(_store.Load());
        Assert.Equal(SHA256.HashData(Encoding.UTF8.GetBytes(secret)), stored.CredentialHash);
        Assert.DoesNotContain(secret, System.Text.Json.JsonSerializer.Serialize(stored.ToContractDocument()));
        Assert.DoesNotContain(secret, stored.ToString());
    }

    [Fact]
    public void The_device_document_validates_against_the_pairing_contract_and_carries_no_credential_material()
    {
        var issued = Pair(name: "Laptop");
        var doc = issued.Device.ToContractDocument();
        Assert.True(ContractSchemas.Validator.Validate("pairing", doc.ToJsonString()).IsValid);
        Assert.Equal("device", doc["kind"]!.GetValue<string>());
        Assert.Equal("web", doc["platform"]!.GetValue<string>());
        Assert.Equal(PublicKey, doc["publicKey"]!.GetValue<string>());
        Assert.Equal(_clock.GetUtcNow(), DateTimeOffset.Parse(doc["approvedAt"]!.GetValue<string>()));
        Assert.Null(doc["revokedAt"]);
        Assert.DoesNotContain("redential", doc.ToJsonString());
    }

    [Fact]
    public void Authenticates_only_the_exact_credential()
    {
        var issued = Pair();
        Assert.True(_service.Authenticate(issued.Credential, Lan).IsAuthorized);

        var wrong = new[]
        {
            null, "", ".", issued.DeviceId, issued.DeviceId + ".", issued.Credential + "x", issued.Credential[..^1],
            issued.DeviceId + ".AAAA", "other-device." + issued.Credential[(issued.DeviceId.Length + 1)..],
            issued.Credential.ToUpperInvariant(), ".secret", issued.Credential[(issued.DeviceId.Length + 1)..],
        };
        foreach (var credential in wrong)
        {
            var result = _service.Authenticate(credential, "probe-" + Guid.NewGuid().ToString("N")[..6]);
            Assert.False(result.IsAuthorized, credential);
            Assert.Equal(BridgeError.NotApproved, result.Error);
        }
    }

    [Fact]
    public void An_unknown_device_and_a_wrong_secret_get_the_same_answer()
    {
        var issued = Pair();
        var unknownDevice = _service.Authenticate("nobody-at-all.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "p1");
        var wrongSecret = _service.Authenticate(issued.DeviceId + ".AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "p2");
        Assert.Equal(unknownDevice.Error, wrongSecret.Error);
    }

    // Revocation (VC-PAIR-4, VC-PAIR-7)

    [Fact]
    public void Revoking_a_device_stops_its_credential_at_once_and_raises_an_event()
    {
        var issued = Pair();
        var revoked = new List<string>();
        _service.DeviceRevoked += revoked.Add;
        Assert.True(_service.Authenticate(issued.Credential, Lan).IsAuthorized);

        Assert.True(_service.Revoke(issued.DeviceId));

        Assert.Equal([issued.DeviceId], revoked);
        var after = _service.Authenticate(issued.Credential, Lan);
        Assert.Equal(BridgeError.DeviceRevoked, after.Error);
        Assert.Null(after.Device);
        Assert.NotNull(Assert.Single(_service.Devices).RevokedAt);
    }

    [Fact]
    public void A_revoked_device_stays_revoked_after_time_passes_and_after_a_restart()
    {
        var issued = Pair();
        _service.Revoke(issued.DeviceId);
        _clock.Advance(TimeSpan.FromDays(30));
        Assert.Equal(BridgeError.DeviceRevoked, _service.Authenticate(issued.Credential, Lan).Error);

        var restarted = new PairingService(Fingerprint, _store, _clock);
        Assert.Equal(BridgeError.DeviceRevoked, restarted.Authenticate(issued.Credential, Lan).Error);
    }

    [Fact]
    public void Revoking_twice_or_an_unknown_device_is_harmless()
    {
        var issued = Pair();
        var count = 0;
        _service.DeviceRevoked += _ => count++;
        Assert.True(_service.Revoke(issued.DeviceId));
        var firstRevokedAt = _service.Devices[0].RevokedAt;
        _clock.Advance(TimeSpan.FromMinutes(1));
        Assert.True(_service.Revoke(issued.DeviceId));
        Assert.Equal(firstRevokedAt, _service.Devices[0].RevokedAt);
        Assert.False(_service.Revoke("no-such-device"));
        Assert.Equal(1, count);
    }

    [Fact]
    public void Revoking_one_device_leaves_the_others_paired()
    {
        var a = Pair(name: "Laptop");
        var b = Pair(name: "iPad");
        _service.Revoke(a.DeviceId);
        Assert.False(_service.Authenticate(a.Credential, Lan).IsAuthorized);
        Assert.True(_service.Authenticate(b.Credential, Lan).IsAuthorized);
    }

    [Fact]
    public void A_lost_device_is_replaced_by_pairing_again_and_the_old_credential_stays_dead()
    {
        var lost = Pair(name: "Laptop");
        _service.Revoke(lost.DeviceId);

        var replacement = Pair(name: "Laptop");
        Assert.NotEqual(lost.DeviceId, replacement.DeviceId);
        Assert.True(_service.Authenticate(replacement.Credential, Lan).IsAuthorized);
        Assert.Equal(BridgeError.DeviceRevoked, _service.Authenticate(lost.Credential, Lan).Error);
        // The old credential cannot be attached to the new device id either.
        var mixed = replacement.DeviceId + "." + lost.Credential[(lost.DeviceId.Length + 1)..];
        Assert.False(_service.Authenticate(mixed, Lan).IsAuthorized);
    }

    // Remote access (VC-PAIR-6)

    [Fact]
    public void Remote_access_is_off_unless_windows_turns_it_on_during_approval()
    {
        var plain = Pair(name: "Laptop");
        Assert.False(plain.Device.RemoteAccess);
        Assert.False(plain.Device.ToContractDocument()["remoteAccess"]!.GetValue<bool>());

        var remote = Pair(remoteAccess: true, name: "iPad");
        Assert.True(remote.Device.RemoteAccess);
        Assert.True(remote.Device.ToContractDocument()["remoteAccess"]!.GetValue<bool>());
    }

    [Fact]
    public void Changing_remote_access_later_leaves_lan_pairing_and_the_credential_intact()
    {
        var issued = Pair();
        Assert.True(_service.SetRemoteAccess(issued.DeviceId, true));
        Assert.True(_service.Devices[0].RemoteAccess);
        Assert.True(_service.Authenticate(issued.Credential, Lan).IsAuthorized);

        Assert.True(_service.SetRemoteAccess(issued.DeviceId, false));
        Assert.False(_service.Devices[0].RemoteAccess);
        Assert.True(_service.Authenticate(issued.Credential, Lan).IsAuthorized);
        Assert.Equal(issued.Device.CredentialHash, _service.Devices[0].CredentialHash);
    }

    [Fact]
    public void Remote_access_cannot_be_changed_for_a_revoked_or_unknown_device()
    {
        var issued = Pair();
        _service.Revoke(issued.DeviceId);
        Assert.False(_service.SetRemoteAccess(issued.DeviceId, true));
        Assert.False(_service.SetRemoteAccess("no-such-device", true));
        Assert.False(_service.Devices[0].RemoteAccess);
    }

    // Brute force and rate limits (VC-PAIR-7)

    [Fact]
    public void Wrong_codes_from_many_sources_switch_off_manual_entry_for_that_invite_once_the_budget_is_spent()
    {
        var invite = _service.CreateInvite();
        var budget = new PairingOptions().MaxManualCodeFailuresPerInvite;
        for (var i = 0; i < budget; i++)
            Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByCode("AAAA-AAAA"), $"guesser-{i}").Error);
        // The right code now fails too, but the QR code for the same invite still works.
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByCode(invite.ManualCode), "lan-a").Error);
        Assert.True(_service.Redeem(ByQr(invite), "lan-a").IsSuccess);
        // A new invite has a fresh budget.
        Assert.True(_service.Redeem(ByCode(_service.CreateInvite().ManualCode), "lan-a").IsSuccess);
    }

    [Fact]
    public void Wrong_nonces_burn_the_invite_too()
    {
        var invite = _service.CreateInvite();
        for (var i = 0; i < 5; i++)
            _service.Redeem(PairingTestFlow.Request(invite.InviteId, "guess-" + i, null, "Laptop", DevicePlatform.Web, PublicKey), $"guesser-{i}");
        Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByQr(invite), Lan).Error);
    }

    [Fact]
    public void A_thousand_guesses_never_succeed_and_the_real_code_is_dead_after_the_budget()
    {
        var invite = _service.CreateInvite();
        var rng = new Random(1234);
        const string alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
        var successes = 0;
        for (var i = 0; i < 1000; i++)
        {
            var guess = new string(Enumerable.Range(0, 8).Select(_ => alphabet[rng.Next(alphabet.Length)]).ToArray());
            if (_service.Redeem(ByCode(guess), $"guesser-{i}").IsSuccess) successes++;
        }
        Assert.Equal(0, successes);
        Assert.False(_service.Redeem(ByCode(invite.ManualCode), Lan).IsSuccess);
    }

    [Fact]
    public void One_source_is_refused_after_five_failures_in_a_minute_even_with_the_right_code()
    {
        var service = new PairingService(Fingerprint, _store, _clock, new PairingOptions { MaxFailuresPerInvite = 100 });
        var invite = service.CreateInvite();
        for (var i = 0; i < 5; i++) Assert.Equal(BridgeError.InviteExpired, service.Redeem(ByCode("AAAA-AAAA"), "attacker").Error);

        var blocked = service.Redeem(ByCode(invite.ManualCode), "attacker");
        Assert.Equal(BridgeError.RateLimited, blocked.Error);
        Assert.Equal("retry", blocked.Error!.Remedy);

        // Another source is not affected, and the block ends with the window.
        Assert.True(service.Redeem(ByCode(invite.ManualCode), "someone-else").IsSuccess);
        _clock.Advance(TimeSpan.FromMinutes(1));
        var next = service.CreateInvite();
        Assert.True(service.Redeem(ByCode(next.ManualCode), "attacker").IsSuccess);
    }

    [Fact]
    public void Trying_to_collect_with_wrong_claim_tokens_is_rate_limited_per_source()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), Lan).Value!;
        PairingTestFlow.Approve(_service, ticket);
        for (var i = 0; i < 5; i++) Assert.Equal(BridgeError.NotApproved, _service.CollectCredential(ticket.RequestId, "guess" + i, "attacker").Error);
        Assert.Equal(BridgeError.RateLimited, _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, "attacker").Error);
        Assert.True(_service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).IsSuccess);
    }

    [Fact]
    public void Credential_guessing_is_rate_limited_per_source_and_recovers()
    {
        var issued = Pair();
        for (var i = 0; i < 10; i++) Assert.Equal(BridgeError.NotApproved, _service.Authenticate("x.y" + i, "attacker").Error);
        Assert.Equal(BridgeError.RateLimited, _service.Authenticate(issued.Credential, "attacker").Error);
        Assert.True(_service.Authenticate(issued.Credential, "lan-a").IsAuthorized);

        _clock.Advance(TimeSpan.FromMinutes(1));
        Assert.True(_service.Authenticate(issued.Credential, "attacker").IsAuthorized);
    }

    [Fact]
    public void Valid_use_does_not_count_against_the_limit()
    {
        var issued = Pair();
        for (var i = 0; i < 200; i++) Assert.True(_service.Authenticate(issued.Credential, Lan).IsAuthorized);
    }

    [Fact]
    public void A_flood_of_distinct_sources_cannot_grow_memory_without_bound_lock_out_new_sources_or_unblock_an_attacker()
    {
        var limiter = new FailureLimiter(_clock, 3, TimeSpan.FromMinutes(1));
        for (var i = 0; i < 3; i++) limiter.Record("attacker");
        for (var i = 0; i < 10_000; i++) limiter.Record("src-" + i);

        var table = (System.Collections.ICollection)typeof(FailureLimiter)
            .GetField("_failures", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(limiter)!;
        Assert.InRange(table.Count, 1, 4096);
        // A source that has not failed is never refused because the table is full, and a blocked source stays blocked.
        Assert.False(limiter.IsBlocked("brand-new"));
        Assert.True(limiter.IsBlocked("attacker"));
        _clock.Advance(TimeSpan.FromMinutes(1));
        Assert.False(limiter.IsBlocked("attacker"));
    }

    // Persistence

    [Fact]
    public void Pairing_survives_a_restart_through_the_json_file_store()
    {
        var path = Path.Combine(Path.GetTempPath(), "simplate-pairing-" + Guid.NewGuid().ToString("N"), "pairing.json");
        try
        {
            var service = new PairingService(Fingerprint, new JsonFilePairingStore(path), _clock);
            var invite = service.CreateInvite();
            var ticket = service.Redeem(ByQr(invite), Lan).Value!;
            PairingTestFlow.Approve(service, ticket, remoteAccess: true);
            var issued = service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).Value!;

            var text = File.ReadAllText(path);
            var secret = issued.Credential[(issued.DeviceId.Length + 1)..];
            Assert.DoesNotContain(secret, text);
            Assert.DoesNotContain(ticket.ClaimToken, text);
            Assert.DoesNotContain(invite.Nonce, text);
            Assert.DoesNotContain(invite.ManualCode, text);

            var restarted = new PairingService(Fingerprint, new JsonFilePairingStore(path), _clock);
            var device = Assert.Single(restarted.Devices);
            Assert.True(device.RemoteAccess);
            Assert.True(restarted.Authenticate(issued.Credential, Lan).IsAuthorized);
            // Invites and pending requests do not survive a restart.
            Assert.Equal(BridgeError.InviteExpired, restarted.Redeem(ByQr(invite), Lan).Error);

            restarted.Revoke(issued.DeviceId);
            var again = new PairingService(Fingerprint, new JsonFilePairingStore(path), _clock);
            Assert.Equal(BridgeError.DeviceRevoked, again.Authenticate(issued.Credential, Lan).Error);
            Assert.Empty(Directory.GetFiles(Path.GetDirectoryName(path)!, "*.tmp"));

            if (!OperatingSystem.IsWindows())
                Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        }
        finally
        {
            Directory.Delete(Path.GetDirectoryName(path)!, recursive: true);
        }
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("[]")]
    [InlineData("{\"version\":2,\"devices\":[]}")]
    [InlineData("{\"version\":1}")]
    [InlineData("{\"version\":1,\"devices\":[1]}")]
    [InlineData("{\"version\":1,\"devices\":[{\"deviceId\":\"d\"}]}")]
    public void A_pairing_file_that_cannot_be_read_is_an_error_and_is_left_alone(string content)
    {
        var path = Path.Combine(Path.GetTempPath(), "simplate-pairing-" + Guid.NewGuid().ToString("N") + ".json");
        File.WriteAllText(path, content);
        try
        {
            Assert.Throws<PairingStoreException>(() => new PairingService(Fingerprint, new JsonFilePairingStore(path), _clock));
            Assert.Equal(content, File.ReadAllText(path));
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void A_store_that_cannot_save_does_not_hand_out_a_credential()
    {
        var service = new PairingService(Fingerprint, new FailingStore(), _clock);
        var invite = service.CreateInvite();
        var ticket = service.Redeem(ByQr(invite), Lan).Value!;
        PairingTestFlow.Approve(service, ticket);
        Assert.Throws<PairingStoreException>(() => service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan));
        Assert.Empty(service.Devices);
    }

    [Fact]
    public void A_revocation_that_cannot_be_saved_is_reported_and_still_takes_effect()
    {
        var store = new FailingStore();
        var service = new PairingService(Fingerprint, store, _clock);
        store.Fail = false;
        var invite = service.CreateInvite();
        var ticket = service.Redeem(ByQr(invite), Lan).Value!;
        PairingTestFlow.Approve(service, ticket);
        var issued = service.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).Value!;

        store.Fail = true;
        Assert.Throws<PairingStoreException>(() => service.Revoke(issued.DeviceId));
        Assert.Equal(BridgeError.DeviceRevoked, service.Authenticate(issued.Credential, Lan).Error);
    }

    private sealed class FailingStore : IPairingStore
    {
        private readonly List<DeviceRecord> _saved = [];

        public bool Fail { get; set; } = true;

        public IReadOnlyList<DeviceRecord> Load() => _saved;

        public void Save(IReadOnlyList<DeviceRecord> devices)
        {
            if (Fail) throw new PairingStoreException("disk full");
            _saved.Clear();
            _saved.AddRange(devices);
        }
    }
}

public class BridgeErrorTests
{
    public static TheoryData<string> Errors()
    {
        var data = new TheoryData<string>();
        foreach (var f in typeof(BridgeError).GetFields(BindingFlags.Public | BindingFlags.Static).Where(f => f.FieldType == typeof(BridgeError)))
            data.Add(f.Name);
        return data;
    }

    private static BridgeError Get(string name) => (BridgeError)typeof(BridgeError).GetField(name)!.GetValue(null)!;

    [Theory]
    [MemberData(nameof(Errors))]
    public void Every_error_is_a_valid_errors_contract_document(string name)
    {
        var error = Get(name);
        var doc = error.ToDocument();
        Assert.True(ContractSchemas.Validator.Validate("errors", doc.ToJsonString()).IsValid);
        Assert.Equal(error.Code, doc["code"]!.GetValue<string>());
        Assert.Equal(error.Remedy, doc["remedy"]!.GetValue<string>());
        Assert.Equal(["schemaVersion", "code", "remedy"], doc.Select(p => p.Key).ToArray());
    }

    [Theory]
    [MemberData(nameof(Errors))]
    public void Every_error_has_authored_text_in_the_messages_catalog(string name)
    {
        var error = Get(name);
        Assert.True(Wire.TryParse<ErrorCode>(error.Code, out var code), error.Code);
        Assert.True(Wire.TryParse<Remedy>(error.Remedy, out var remedy), error.Remedy);
        Assert.False(string.IsNullOrWhiteSpace(AuthoredMessages.Message(code)));
        // "none" has no visible label. Every other remedy needs one.
        if (remedy == Remedy.None)
            Assert.Null(AuthoredMessages.Label(remedy));
        else
            Assert.False(string.IsNullOrWhiteSpace(AuthoredMessages.Label(remedy)));
    }
}
