using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using SimPlate.Core.Pairing;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// Security review M4 and then finding 1: the authentication string binds a pairing to the bridge's certificate, and the device commits
// to a random value before it sees the bridge's salt and reveals it before approval is possible, so an on-path attacker cannot pick
// a salt that makes the two screens agree.
public class PairingAuthenticationStringTests
{
    private const string Fingerprint = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private const string OtherDeviceValue = "b3RoZXItZGV2aWNlLXZhbA";
    private const string Salt = "c2FsdHNhbHRzYWx0c2FsdA";
    private const string Nonce = "bm9uY2Utbm9uY2Utbm9uY2Utbm9uY2U";
    private const string DeviceValue = PairingTestFlow.DeviceValue;

    private readonly ManualTimeProvider _clock = new();
    private readonly PairingService _service;

    public PairingAuthenticationStringTests() => _service = new PairingService(Fingerprint, new InMemoryPairingStore(), _clock);

    private static RedeemRequest ByQr(PairingInvite i, string deviceValue = DeviceValue) =>
        PairingTestFlow.Request(i.InviteId, i.Nonce, null, "Laptop", DevicePlatform.Web, deviceValue: deviceValue);

    private static RedeemRequest ByCode(string code, string deviceValue = DeviceValue) =>
        PairingTestFlow.Request(null, null, code, "Laptop", DevicePlatform.Web, deviceValue: deviceValue);

    private static string RandomValue() => System.Buffers.Text.Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(16));

    private static string RandomFingerprint(Random rng)
    {
        var bytes = new byte[32];
        rng.NextBytes(bytes);
        return Convert.ToHexStringLower(bytes);
    }

    private string Shown(PairingTicket ticket) => _service.PendingApprovals().Single(p => p.RequestId == ticket.RequestId).AuthenticationString;

    // Known answers. A client written in another language checks itself against these, so they must not change
    // without a new version label. The values were computed independently with Python's hashlib and hmac modules.

    [Fact]
    public void The_derivation_matches_the_published_test_vectors()
    {
        Assert.Equal("444356", PairingService.AuthenticationStringForNonce(Fingerprint, Nonce, DeviceValue, Salt));
        Assert.Equal("299584", PairingService.AuthenticationStringForManualCode(Fingerprint, "ABCD-EFGH", DeviceValue, Salt));
        Assert.Equal("138916", PairingService.AuthenticationStringForNonce(new string('b', 64), Nonce, DeviceValue, Salt));
        Assert.Equal("375818", PairingService.AuthenticationStringForNonce(Fingerprint, Nonce, OtherDeviceValue, Salt));
        Assert.Equal("552929", PairingService.AuthenticationStringForNonce(Fingerprint, Nonce, DeviceValue, "YW5vdGhlci1zYWx0LTE2Yg"));
    }

    [Fact]
    public void The_commitment_matches_the_published_test_vectors()
    {
        Assert.Equal("uZSxUGkEXbVWoxl84zZ7LPnvy3NWoAS0B8qWcmmbFis", PairingService.CommitmentTo(DeviceValue));
        Assert.Equal("DtxhTHrQZjazzULTVUO4TUVcFPz-B58XIhW40ZSX38w", PairingService.CommitmentTo(OtherDeviceValue));
    }

    [Theory]
    [InlineData("abcd-efgh")]
    [InlineData("ABCDEFGH")]
    [InlineData(" abcd efgh ")]
    public void The_manual_code_is_canonical_however_it_was_typed(string typed) =>
        Assert.Equal("299584", PairingService.AuthenticationStringForManualCode(Fingerprint, typed, DeviceValue, Salt));

    [Fact]
    public void The_fingerprint_is_compared_in_lower_case_hex()
    {
        var lower = PairingService.AuthenticationStringForNonce(Fingerprint, Nonce, DeviceValue, Salt);
        Assert.Equal(lower, PairingService.AuthenticationStringForNonce(Fingerprint.ToUpperInvariant(), Nonce, DeviceValue, Salt));
        Assert.Throws<ArgumentException>(() => PairingService.AuthenticationStringForNonce("not-a-fingerprint", Nonce, DeviceValue, Salt));
    }

    [Theory]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("ZGV2aWNlLXZhbHVlLTAw+A")]
    [InlineData("ZGV2aWNlLXZhbHVl\0TAwMA")]
    public void A_device_value_or_salt_in_another_format_is_refused_rather_than_mixed_into_the_message(string bad)
    {
        Assert.Throws<ArgumentException>(() => PairingService.AuthenticationStringForNonce(Fingerprint, Nonce, bad, Salt));
        Assert.Throws<ArgumentException>(() => PairingService.AuthenticationStringForNonce(Fingerprint, Nonce, DeviceValue, bad));
        Assert.Throws<ArgumentException>(() => PairingService.CommitmentTo(bad));
    }

    [Fact]
    public void The_string_depends_on_the_device_value()
    {
        var strings = Enumerable.Range(0, 30)
            .Select(_ => PairingService.AuthenticationStringForNonce(Fingerprint, Nonce, RandomValue(), Salt))
            .Distinct().Count();

        Assert.InRange(strings, 25, 30);
    }

    // Both sides agree when nothing sits between them.

    [Fact]
    public void The_device_and_the_bridge_show_the_same_string_after_a_qr_redeem_and_reveal()
    {
        var invite = _service.CreateInvite();
        var value = RandomValue();
        var ticket = _service.Redeem(ByQr(invite, value), "lan-a").Value!;
        Assert.Null(_service.Reveal(ticket.RequestId, ticket.ClaimToken, value, "lan-a"));

        var onDevice = PairingService.AuthenticationStringForNonce(invite.BridgeFingerprint, invite.Nonce, value, ticket.AuthenticationSalt);

        var onBridge = Shown(ticket);
        Assert.Matches("^[0-9]{6}$", onBridge);
        Assert.Equal(onBridge, onDevice);
    }

    [Theory]
    [InlineData("typed exactly")]
    [InlineData("lower case, no hyphen")]
    public void The_device_and_the_bridge_show_the_same_string_after_a_manual_code_redeem_and_reveal(string how)
    {
        var invite = _service.CreateInvite();
        var typed = how.StartsWith("lower", StringComparison.Ordinal) ? invite.ManualCode.Replace("-", "").ToLowerInvariant() : invite.ManualCode;
        var value = RandomValue();
        var ticket = _service.Redeem(ByCode(typed, value), "lan-a").Value!;
        Assert.Null(_service.Reveal(ticket.RequestId, ticket.ClaimToken, value, "lan-a"));

        var onDevice = PairingService.AuthenticationStringForManualCode(invite.BridgeFingerprint, typed, value, ticket.AuthenticationSalt);

        Assert.Equal(Shown(ticket), onDevice);
    }

    // An attacker who terminates the device's TLS with its own certificate leaves the device with another fingerprint.

    [Fact]
    public void A_device_that_saw_another_fingerprint_shows_a_different_string()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByCode(invite.ManualCode), "lan-a").Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        var onBridge = Shown(ticket);
        var rng = new Random(42);

        var same = Enumerable.Range(0, 200)
            .Count(_ => PairingService.AuthenticationStringForManualCode(RandomFingerprint(rng), invite.ManualCode, DeviceValue, ticket.AuthenticationSalt) == onBridge);

        Assert.Equal(0, same); // each attempt has a one in a million chance, so this is not flaky
    }

    // Security review finding 1. The attacker terminates the device's TLS, reads the manual code from the redeem request, relays it, and
    // learns the bridge's salt. Before the fix it could grind a substitute salt until the string for its own certificate equalled the
    // bridge's, because every input of the bridge's string was known to it. Now the string also depends on a value the device committed
    // to and has not revealed, so the grind has nothing to aim at.

    [Fact]
    public void A_salt_ground_before_the_reveal_does_not_make_the_device_show_the_bridge_string()
    {
        var invite = _service.CreateInvite();
        var attackerFingerprint = new string('e', 64);
        var realValue = RandomValue();
        var commitment = PairingService.CommitmentTo(realValue);

        // The attacker relays the redeem, keeping the device's commitment, and gets the real salt.
        var ticket = _service.Redeem(new RedeemRequest(null, null, invite.ManualCode, "Laptop", DevicePlatform.Web, PairingTestFlow.PublicKey, commitment), "attacker").Value!;

        // It cannot compute the bridge's string without the committed value, so it guesses one and grinds a salt for that guess.
        var guess = RandomValue();
        var target = PairingService.AuthenticationStringForManualCode(invite.BridgeFingerprint, invite.ManualCode, guess, ticket.AuthenticationSalt);
        var forged = Grind(attackerFingerprint, invite.ManualCode, guess, target);

        // The device reveals its real value afterwards. The bridge now has its string.
        Assert.Null(_service.Reveal(ticket.RequestId, ticket.ClaimToken, realValue, "attacker"));
        var onBridge = Shown(ticket);
        var onDevice = PairingService.AuthenticationStringForManualCode(attackerFingerprint, invite.ManualCode, realValue, forged);

        Assert.NotEqual(onBridge, onDevice);
    }

    private static string Grind(string fingerprint, string code, string deviceValue, string target)
    {
        // About a million tries on average. The bound is far past that, so a search that runs out is a bug, not bad luck.
        for (long i = 0; i < 100_000_000; i++)
        {
            var salt = System.Buffers.Text.Base64Url.EncodeToString(BitConverter.GetBytes(i).Concat(new byte[8]).ToArray());
            if (PairingService.AuthenticationStringForManualCode(fingerprint, code, deviceValue, salt) == target) return salt;
        }
        throw new InvalidOperationException("no salt found");
    }

    [Fact]
    public void An_attacker_that_fixes_its_salt_before_the_reveal_matches_the_bridge_about_once_in_a_million()
    {
        var matches = 0;
        const int Sessions = 150;
        for (var i = 0; i < Sessions; i++)
        {
            var value = RandomValue();
            var code = _service.CreateInvite().ManualCode;
            var ticket = _service.Redeem(ByCode(code, value), $"attacker-{i}").Value!;
            Assert.Null(_service.Reveal(ticket.RequestId, ticket.ClaimToken, value, $"attacker-{i}"));
            // The best the attacker can do is reuse the bridge's own salt with its certificate.
            var onDevice = PairingService.AuthenticationStringForManualCode(new string('e', 64), code, value, ticket.AuthenticationSalt);
            if (onDevice == Shown(ticket)) matches++;
            _service.Deny(ticket.RequestId);
        }

        Assert.Equal(0, matches); // each session has a one in a million chance, so this is not flaky
    }

    // The bridge cannot show its string, or accept an approval, before the reveal.

    [Fact]
    public void A_request_is_not_in_the_approval_list_until_the_device_has_revealed_its_value()
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;

        Assert.Empty(_service.PendingApprovals());

        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        Assert.Single(_service.PendingApprovals());
    }

    [Fact]
    public void Approval_is_refused_before_the_reveal_even_with_the_string_the_bridge_will_show()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), "lan-a").Value!;
        var willShow = PairingService.AuthenticationStringForNonce(invite.BridgeFingerprint, invite.Nonce, DeviceValue, ticket.AuthenticationSalt);

        Assert.Equal(BridgeError.NotApproved, _service.Approve(ticket.RequestId, willShow));

        Assert.Empty(_service.Devices);
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        Assert.Equal(BridgeError.AwaitingApproval, _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, "lan-a").Error);
        Assert.Null(_service.Approve(ticket.RequestId, willShow));
    }

    [Fact]
    public void The_credential_is_not_collected_before_the_reveal_and_the_answer_says_a_reveal_is_missing()
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;

        var early = _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, "lan-a");

        Assert.Equal(BridgeError.BadRequest, early.Error);
        Assert.NotEqual(BridgeError.AwaitingApproval, early.Error);
    }

    // The reveal has to match the commitment and come from the device that redeemed.

    [Fact]
    public void A_reveal_that_does_not_match_the_commitment_is_refused_and_leaves_the_request_unrevealed()
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;

        Assert.Equal(BridgeError.NotApproved, _service.Reveal(ticket.RequestId, ticket.ClaimToken, OtherDeviceValue, "lan-a"));

        Assert.Empty(_service.PendingApprovals());
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        Assert.Single(_service.PendingApprovals());
    }

    [Fact]
    public void Wrong_reveals_count_against_the_source()
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;

        for (var i = 0; i < 5; i++) _service.Reveal(ticket.RequestId, ticket.ClaimToken, RandomValue(), "guesser");

        Assert.Equal(BridgeError.RateLimited, _service.Reveal(ticket.RequestId, ticket.ClaimToken, DeviceValue, "guesser"));
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
    }

    [Fact]
    public void A_reveal_needs_the_claim_token_of_that_request()
    {
        var a = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;
        var b = _service.Redeem(ByQr(_service.CreateInvite()), "lan-b").Value!;

        Assert.Equal(BridgeError.NotApproved, _service.Reveal(a.RequestId, b.ClaimToken, DeviceValue, "lan-c"));
        Assert.Equal(BridgeError.NotApproved, _service.Reveal("no-such-request", a.ClaimToken, DeviceValue, "lan-c"));
        Assert.Empty(_service.PendingApprovals());
    }

    [Fact]
    public void A_reveal_may_be_repeated_with_the_same_value_and_never_changed()
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        var shown = Shown(ticket);

        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        Assert.Equal(BridgeError.NotApproved, _service.Reveal(ticket.RequestId, ticket.ClaimToken, OtherDeviceValue, "lan-a"));

        Assert.Equal(shown, Shown(ticket));
    }

    [Fact]
    public void A_request_cannot_be_revealed_after_it_expired_or_was_denied_or_collected()
    {
        var expired = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;
        _clock.Advance(TimeSpan.FromMinutes(6));
        Assert.Equal(BridgeError.NotApproved, PairingTestFlow.Reveal(_service, expired));

        var denied = _service.Redeem(ByQr(_service.CreateInvite()), "lan-b").Value!;
        Assert.Null(_service.Deny(denied.RequestId));
        Assert.Equal(BridgeError.NotApproved, PairingTestFlow.Reveal(_service, denied, source: "lan-b"));

        var issued = _service.Redeem(ByQr(_service.CreateInvite()), "lan-c").Value!;
        Assert.Null(PairingTestFlow.Approve(_service, issued));
        Assert.True(_service.CollectCredential(issued.RequestId, issued.ClaimToken, "lan-c").IsSuccess);
        Assert.Equal(BridgeError.InviteUsed, PairingTestFlow.Reveal(_service, issued, source: "lan-c"));
    }

    // Both kinds of redeem commit, so there is one flow.

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("too-short")]
    [InlineData("uZSxUGkEXbVWoxl84zZ7LPnvy3NWoAS0B8qWcmmbFi+")]
    [InlineData("uZSxUGkEXbVWoxl84zZ7LPnvy3NWoAS0B8qWcmmbFisA")]
    public void A_redeem_without_a_well_formed_commitment_is_refused_by_invite_and_by_code(string? commitment)
    {
        var invite = _service.CreateInvite();
        var byQr = new RedeemRequest(invite.InviteId, invite.Nonce, null, "Laptop", DevicePlatform.Web, PairingTestFlow.PublicKey, commitment!);
        var byCode = new RedeemRequest(null, null, invite.ManualCode, "Laptop", DevicePlatform.Web, PairingTestFlow.PublicKey, commitment!);

        Assert.Equal(BridgeError.Internal, _service.Redeem(byQr, "lan-a").Error);
        Assert.Equal(BridgeError.Internal, _service.Redeem(byCode, "lan-b").Error);

        // The invite was not spent by either.
        Assert.True(_service.Redeem(ByQr(invite), "lan-c").IsSuccess);
    }

    [Fact]
    public void The_ticket_carries_a_salt_but_never_the_string_the_bridge_expects()
    {
        var names = typeof(PairingTicket).GetProperties(BindingFlags.Public | BindingFlags.Instance).Select(p => p.Name).ToArray();
        Assert.Contains("AuthenticationSalt", names);
        Assert.DoesNotContain("AuthenticationString", names);

        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), "lan-a").Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        Assert.DoesNotContain(Shown(ticket), ticket.ToString());
    }

    [Fact]
    public void Every_redeem_gets_a_fresh_salt_so_an_invite_cannot_be_ground_against_a_known_string()
    {
        var salts = new HashSet<string>();
        for (var i = 0; i < 30; i++)
        {
            var ticket = _service.Redeem(ByQr(_service.CreateInvite(), RandomValue()), $"lan-{i}").Value!;
            salts.Add(ticket.AuthenticationSalt);
            _service.Deny(ticket.RequestId);
        }

        Assert.Equal(30, salts.Count);
        Assert.All(salts, salt => Assert.Matches("^[A-Za-z0-9_-]{22}$", salt));
    }

    // Approval carries the string the pilot confirmed.

    [Fact]
    public void Approval_needs_the_string_the_approval_list_shows_for_that_request()
    {
        var invite = _service.CreateInvite();
        var ticket = _service.Redeem(ByQr(invite), "lan-a").Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        var shown = Shown(ticket);
        var wrong = shown == "000000" ? "000001" : "000000";

        Assert.Equal(BridgeError.NotApproved, _service.Approve(ticket.RequestId, wrong));
        Assert.Equal(BridgeError.NotApproved, _service.Approve(ticket.RequestId, ""));
        Assert.Equal(BridgeError.NotApproved, _service.Approve(ticket.RequestId, shown + "0"));
        Assert.Single(_service.PendingApprovals());
        Assert.Equal(BridgeError.AwaitingApproval, _service.CollectCredential(ticket.RequestId, ticket.ClaimToken, "lan-a").Error);
        Assert.Empty(_service.Devices);

        Assert.Null(_service.Approve(ticket.RequestId, shown));
        Assert.True(_service.CollectCredential(ticket.RequestId, ticket.ClaimToken, "lan-a").IsSuccess);
    }

    [Fact]
    public void A_string_from_another_pending_request_does_not_approve_this_one()
    {
        var valueA = RandomValue();
        var valueB = RandomValue();
        var a = _service.Redeem(ByQr(_service.CreateInvite(), valueA), "lan-a").Value!;
        var b = _service.Redeem(ByQr(_service.CreateInvite(), valueB), "lan-b").Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, a, valueA));
        Assert.Null(PairingTestFlow.Reveal(_service, b, valueB, "lan-b"));
        var shownForA = Shown(a);
        var shownForB = Shown(b);
        if (shownForA == shownForB) return; // one in a million

        Assert.Equal(BridgeError.NotApproved, _service.Approve(a.RequestId, shownForB));
        Assert.Null(_service.Approve(a.RequestId, shownForA));
    }

    [Theory]
    [InlineData("{0}")]
    [InlineData("{1} {2}")]
    [InlineData("{1}-{2}")]
    [InlineData(" {1}{2} ")]
    public void The_string_may_be_confirmed_as_it_is_displayed_in_groups(string format)
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, ticket));
        var shown = Shown(ticket);

        var confirmed = string.Format(format, shown, shown[..3], shown[3..]);

        Assert.Null(_service.Approve(ticket.RequestId, confirmed));
    }

    [Fact]
    public void An_unknown_or_used_request_is_reported_as_before_whatever_string_is_given()
    {
        Assert.Equal(BridgeError.InviteExpired, _service.Approve("no-such-request", "123456"));
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;
        Assert.Null(PairingTestFlow.Approve(_service, ticket));
        Assert.Equal(BridgeError.InviteUsed, _service.Approve(ticket.RequestId, "123456"));
    }

    [Fact]
    public void Denying_does_not_need_the_string_or_the_reveal()
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;
        Assert.Null(_service.Deny(ticket.RequestId));
    }

    [Fact]
    public void The_pairing_secret_is_wiped_from_the_request_once_the_string_is_known()
    {
        var ticket = _service.Redeem(ByQr(_service.CreateInvite()), "lan-a").Value!;
        var requests = (System.Collections.IEnumerable)typeof(PairingService).GetField("_requests", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(_service)!;
        var request = requests.Cast<object>().Single();
        var key = request.GetType().GetProperty("Key", BindingFlags.Public | BindingFlags.Instance)!;

        Assert.Contains(((byte[]?)key.GetValue(request))!, b => b != 0); // the bridge holds it until the reveal

        Assert.Null(PairingTestFlow.Reveal(_service, ticket));

        var after = (byte[]?)key.GetValue(request);
        Assert.True(after is null || after.All(b => b == 0));
    }
}
