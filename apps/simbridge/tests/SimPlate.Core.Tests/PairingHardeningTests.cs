using SimPlate.Core.Pairing;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// Security review M1, L3, L4 and L5.
public class PairingHardeningTests
{
    private const string Fingerprint = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private const string Lan = "lan-a";

    private readonly ManualTimeProvider _clock = new();
    private readonly InMemoryPairingStore _store = new();
    private readonly PairingService _service;

    public PairingHardeningTests() => _service = new PairingService(Fingerprint, _store, _clock);

    private static RedeemRequest ByQr(PairingInvite i, string name = "Laptop") =>
        PairingTestFlow.Request(i.InviteId, i.Nonce, null, name, DevicePlatform.Web, PairingTestFlow.PublicKey);

    private static RedeemRequest ByCode(string code, string name = "Laptop") =>
        PairingTestFlow.Request(null, null, code, name, DevicePlatform.Web, PairingTestFlow.PublicKey);

    // M1: junk from other sources must not burn the invite the pilot is about to scan.

    [Fact]
    public void Wrong_nonces_for_an_unknown_invite_id_do_not_burn_the_active_invite()
    {
        var invite = _service.CreateInvite();
        for (var i = 0; i < 20; i++)
        {
            var junk = PairingTestFlow.Request("no-such-invite", "junk-" + i, null, "Laptop", DevicePlatform.Web, PairingTestFlow.PublicKey);
            Assert.Equal(BridgeError.InviteExpired, _service.Redeem(junk, $"attacker-{i}").Error);
        }

        Assert.True(_service.Redeem(ByQr(invite), Lan).IsSuccess);
    }

    [Fact]
    public void Wrong_manual_codes_in_the_everyday_range_do_not_burn_the_active_invite()
    {
        var invite = _service.CreateInvite();
        for (var i = 0; i < 20; i++)
            Assert.Equal(BridgeError.InviteExpired, _service.Redeem(ByCode("AAAA-AAAA"), $"attacker-{i}").Error);

        Assert.True(_service.Redeem(ByCode(invite.ManualCode), Lan).IsSuccess);
    }

    [Fact]
    public void Wrong_manual_codes_past_the_budget_stop_manual_entry_for_that_invite_but_not_the_qr_code()
    {
        var service = new PairingService(Fingerprint, _store, _clock, new PairingOptions { MaxManualCodeFailuresPerInvite = 30 });
        var invite = service.CreateInvite();
        for (var i = 0; i < 30; i++) service.Redeem(ByCode("AAAA-AAAA"), $"attacker-{i}");

        Assert.Equal(BridgeError.InviteExpired, service.Redeem(ByCode(invite.ManualCode), Lan).Error);
        Assert.True(service.Redeem(ByQr(invite), Lan).IsSuccess);
    }

    // L3: a flood of failing sources must not lock out a source that has not failed.

    [Fact]
    public void A_valid_credential_from_a_new_source_works_after_thousands_of_sources_failed()
    {
        var issued = PairingTestFlow.Pair(_service);
        for (var i = 0; i < 5000; i++) Assert.Equal(BridgeError.NotApproved, _service.Authenticate("bad.credential", $"flood-{i}").Error);

        Assert.True(_service.Authenticate(issued.Credential, "a-new-source").IsAuthorized);
    }

    [Fact]
    public void A_new_source_can_redeem_an_invite_after_thousands_of_sources_failed()
    {
        for (var i = 0; i < 5000; i++) _service.Redeem(ByCode("AAAA-AAAA"), $"flood-{i}");
        var invite = _service.CreateInvite();

        Assert.True(_service.Redeem(ByQr(invite), "a-new-source").IsSuccess);
    }

    [Fact]
    public void A_source_that_keeps_failing_stays_blocked_while_other_sources_flood()
    {
        var issued = PairingTestFlow.Pair(_service);
        for (var i = 0; i < 10; i++) _service.Authenticate("bad.credential", "attacker");
        Assert.Equal(BridgeError.RateLimited, _service.Authenticate(issued.Credential, "attacker").Error);

        for (var i = 0; i < 5000; i++) _service.Authenticate("bad.credential", $"flood-{i}");

        Assert.Equal(BridgeError.RateLimited, _service.Authenticate(issued.Credential, "attacker").Error);
    }

    // L4: a revocation holds even when the store cannot write it.

    private sealed class FailingStore : IPairingStore
    {
        private IReadOnlyList<DeviceRecord> _devices = [];

        public bool FailSaves { get; set; }

        public IReadOnlyList<DeviceRecord> Load() => _devices;

        public void Save(IReadOnlyList<DeviceRecord> devices)
        {
            if (FailSaves) throw new PairingStoreException("disk full");
            _devices = [.. devices];
        }
    }

    [Fact]
    public void A_revocation_takes_effect_and_is_announced_even_when_the_store_write_fails()
    {
        var store = new FailingStore();
        var service = new PairingService(Fingerprint, store, _clock);
        var issued = PairingTestFlow.Pair(service);
        var revoked = new List<string>();
        service.DeviceRevoked += revoked.Add;
        store.FailSaves = true;

        var failure = Assert.Throws<PairingStoreException>(() => service.Revoke(issued.DeviceId));

        Assert.Contains("revoked", failure.Message);
        Assert.Equal([issued.DeviceId], revoked);
        Assert.Equal(Core.BridgeError.DeviceRevoked, service.Authenticate(issued.Credential, Lan).Error);
        Assert.True(service.HasUnsavedChanges);
    }

    [Fact]
    public void A_revocation_that_could_not_be_saved_is_saved_by_the_next_successful_write()
    {
        var store = new FailingStore();
        var service = new PairingService(Fingerprint, store, _clock);
        var issued = PairingTestFlow.Pair(service);
        var other = PairingTestFlow.Pair(service, "iPad");
        store.FailSaves = true;
        Assert.Throws<PairingStoreException>(() => service.Revoke(issued.DeviceId));
        store.FailSaves = false;

        Assert.True(service.Revoke(issued.DeviceId));

        Assert.False(service.HasUnsavedChanges);
        var restarted = new PairingService(Fingerprint, store, _clock);
        Assert.Equal(Core.BridgeError.DeviceRevoked, restarted.Authenticate(issued.Credential, Lan).Error);
        Assert.True(restarted.Authenticate(other.Credential, Lan).IsAuthorized);
    }

    // L5: names a pilot cannot read must not reach the approval list.

    [Theory]
    [InlineData("Ali\u202Eapi")] // right-to-left override
    [InlineData("\u2066Ali\u2069")] // isolates
    [InlineData("Ali\u200E")] // left-to-right mark
    [InlineData("Ali\u2028iPad")] // line separator
    [InlineData("Ali\u2029iPad")] // paragraph separator
    [InlineData("Ali\u200BiPad")] // zero-width space
    [InlineData("Ali\uFEFF")] // byte order mark
    [InlineData("\u200B\u200B\u200B")] // nothing visible
    [InlineData("\u200B")]
    [InlineData("\u00A0\u2003")] // only spaces
    [InlineData("\u200D")] // a joiner alone
    public void A_device_name_with_invisible_direction_or_separator_characters_is_refused(string name)
    {
        var invite = _service.CreateInvite();

        Assert.False(_service.Redeem(ByQr(invite, name), Lan).IsSuccess);
        Assert.Empty(_service.PendingApprovals());
    }

    [Fact]
    public void A_device_name_with_a_lone_surrogate_is_refused()
    {
        var invite = _service.CreateInvite();

        Assert.False(_service.Redeem(ByQr(invite, "Ali" + '\uD800' + "iPad"), Lan).IsSuccess);
    }

    [Theory]
    [InlineData("Ali's iPad")]
    [InlineData("Kitchen iPad (2)")]
    [InlineData("\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645")] // Persian text that needs a zero-width non-joiner
    [InlineData("Laptop \U0001F4BB")]
    [InlineData("\u30CE\u30FC\u30C8PC")]
    public void Ordinary_device_names_in_other_scripts_are_accepted(string name)
    {
        var invite = _service.CreateInvite();

        var ticket = _service.Redeem(ByQr(invite, name), Lan).Value!;
        Assert.Null(PairingTestFlow.Reveal(_service, ticket, source: Lan));
        Assert.Equal(name, _service.PendingApprovals().Single().DeviceName);
    }
}
