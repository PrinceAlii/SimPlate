using SimPlate.Core.Pairing;
using SimPlate.Core.Telemetry;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Core.Tests;

// Security review M2 (hub side): revoking a device closes its telemetry subscriptions at once.
public class RevocationEnforcementTests
{
    private const string Fingerprint = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    private readonly ManualTimeProvider _clock = new();
    private readonly PairingService _pairing;
    private readonly TelemetryHub _hub;
    private readonly FakeSimulatorSource _sim;

    public RevocationEnforcementTests()
    {
        _pairing = new PairingService(Fingerprint, new InMemoryPairingStore(), _clock);
        _hub = new TelemetryHub(_clock, revocations: _pairing);
        _sim = new FakeSimulatorSource(_clock);
    }

    [Fact]
    public void A_revoked_device_gets_no_more_telemetry_and_is_told_its_subscription_closed()
    {
        var revoked = PairingTestFlow.Pair(_pairing, "Lost iPad");
        var kept = PairingTestFlow.Pair(_pairing, "Laptop");
        var revokedSeen = new List<long>();
        var keptSeen = new List<long>();
        var closed = 0;
        using var a = _hub.Subscribe(revoked.DeviceId, s => revokedSeen.Add(s.Seq), () => closed++);
        using var b = _hub.Subscribe(kept.DeviceId, s => keptSeen.Add(s.Seq));
        _hub.Publish(_sim.Tick());

        _pairing.Revoke(revoked.DeviceId);
        _hub.Publish(_sim.Tick());

        Assert.Equal([0L], revokedSeen);
        Assert.Equal([0L, 1], keptSeen);
        Assert.Equal(1, closed);
    }

    [Fact]
    public void A_device_with_several_subscriptions_loses_all_of_them()
    {
        var device = PairingTestFlow.Pair(_pairing);
        var seen = 0;
        using var a = _hub.Subscribe(device.DeviceId, _ => seen++);
        using var b = _hub.Subscribe(device.DeviceId, _ => seen++);

        _pairing.Revoke(device.DeviceId);
        _hub.Publish(_sim.Tick());

        Assert.Equal(0, seen);
    }

    [Fact]
    public void A_subscription_made_after_the_revocation_is_closed_at_once()
    {
        var device = PairingTestFlow.Pair(_pairing);
        _pairing.Revoke(device.DeviceId);
        var seen = 0;
        var closed = 0;

        using var late = _hub.Subscribe(device.DeviceId, _ => seen++, () => closed++);
        _hub.Publish(_sim.Tick());

        Assert.Equal(0, seen);
        Assert.Equal(1, closed);
    }

    [Fact]
    public void A_close_callback_that_throws_does_not_keep_the_other_subscriptions_open()
    {
        var device = PairingTestFlow.Pair(_pairing);
        var seen = 0;
        var closed = 0;
        using var a = _hub.Subscribe(device.DeviceId, _ => seen++, () => throw new ObjectDisposedException("socket"));
        using var b = _hub.Subscribe(device.DeviceId, _ => seen++, () => closed++);

        _pairing.Revoke(device.DeviceId);
        _hub.Publish(_sim.Tick());

        Assert.Equal(0, seen);
        Assert.Equal(1, closed);
    }

    [Fact]
    public void A_disposed_subscription_is_not_closed_again_by_a_later_revocation()
    {
        var device = PairingTestFlow.Pair(_pairing);
        var closed = 0;
        _hub.Subscribe(device.DeviceId, _ => { }, () => closed++).Dispose();

        _pairing.Revoke(device.DeviceId);

        Assert.Equal(0, closed);
    }
}
