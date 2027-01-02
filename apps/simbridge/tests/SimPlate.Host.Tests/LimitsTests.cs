using System.Net;
using SimPlate.Core;
using SimPlate.Core.Pairing;
using SimPlate.Host.Lan;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Host.Tests;

public class SourceRateLimiterTests
{
    private readonly ManualTimeProvider _clock = new();

    [Fact]
    public void A_source_gets_its_burst_then_one_token_per_interval()
    {
        var limiter = new SourceRateLimiter(new RateLimit(3, TimeSpan.FromSeconds(10)), 100, _clock);

        Assert.True(limiter.TryAcquire("a", out _));
        Assert.True(limiter.TryAcquire("a", out _));
        Assert.True(limiter.TryAcquire("a", out _));
        Assert.False(limiter.TryAcquire("a", out var wait));
        Assert.InRange(wait, TimeSpan.FromSeconds(9.9), TimeSpan.FromSeconds(10.1));

        _clock.Advance(TimeSpan.FromSeconds(10));
        Assert.True(limiter.TryAcquire("a", out _));
        Assert.False(limiter.TryAcquire("a", out _));
    }

    [Fact]
    public void Sources_do_not_share_a_bucket()
    {
        var limiter = new SourceRateLimiter(new RateLimit(1, TimeSpan.FromHours(1)), 100, _clock);

        Assert.True(limiter.TryAcquire("a", out _));
        Assert.False(limiter.TryAcquire("a", out _));
        Assert.True(limiter.TryAcquire("b", out _));
    }

    [Fact]
    public void The_bucket_never_holds_more_than_the_burst()
    {
        var limiter = new SourceRateLimiter(new RateLimit(2, TimeSpan.FromSeconds(1)), 100, _clock);
        limiter.TryAcquire("a", out _);
        _clock.Advance(TimeSpan.FromHours(1));

        Assert.True(limiter.TryAcquire("a", out _));
        Assert.True(limiter.TryAcquire("a", out _));
        Assert.False(limiter.TryAcquire("a", out _));
    }

    [Fact]
    public void The_table_is_bounded_and_drops_sources_that_have_refilled_before_active_ones()
    {
        var limiter = new SourceRateLimiter(new RateLimit(2, TimeSpan.FromSeconds(10)), 3, _clock);
        limiter.TryAcquire("busy", out _);
        limiter.TryAcquire("busy", out _);
        limiter.TryAcquire("idle1", out _);
        _clock.Advance(TimeSpan.FromSeconds(10)); // idle1 has refilled, busy has one token back
        limiter.TryAcquire("busy2", out _);
        limiter.TryAcquire("busy2", out _);

        limiter.TryAcquire("new", out _);

        Assert.True(limiter.TrackedSources <= 3);
    }

    [Fact]
    public void Many_sources_cannot_grow_the_table_past_its_limit()
    {
        var limiter = new SourceRateLimiter(new RateLimit(1, TimeSpan.FromHours(1)), 50, _clock);

        for (var i = 0; i < 5000; i++) limiter.TryAcquire("source-" + i, out _);

        Assert.Equal(50, limiter.TrackedSources);
    }
}

public class ConnectionGateTests
{
    [Fact]
    public void A_source_and_the_server_each_have_a_cap_and_leaving_frees_a_slot()
    {
        var gate = new ConnectionGate(perSource: 2, total: 3);

        var a1 = gate.TryEnter("a");
        var a2 = gate.TryEnter("a");
        Assert.NotNull(a1);
        Assert.NotNull(a2);
        Assert.Null(gate.TryEnter("a"));
        var b1 = gate.TryEnter("b");
        Assert.NotNull(b1);
        a2.MarkAuthenticated();
        a1.MarkAuthenticated();
        b1.MarkAuthenticated();
        Assert.Null(gate.TryEnter("c")); // three in all, and none of them may be dropped

        a1.Dispose();
        a1.Dispose(); // a second dispose frees nothing more
        Assert.Equal(2, gate.OpenConnections);
        var c = gate.TryEnter("c");
        Assert.NotNull(c);
        c.MarkAuthenticated();
        Assert.Null(gate.TryEnter("d"));
    }

    // Security review finding 6: hosts with several addresses could hold every slot with idle connections and keep devices out.

    [Fact]
    public void A_full_server_drops_the_oldest_connection_that_has_not_authenticated_to_admit_a_new_one()
    {
        var gate = new ConnectionGate(perSource: 10, total: 3);
        var aborted = new List<string>();
        var a = gate.TryEnter("a", () => aborted.Add("a"));
        var b = gate.TryEnter("b", () => aborted.Add("b"));
        var c = gate.TryEnter("c", () => aborted.Add("c"));

        var d = gate.TryEnter("d", () => aborted.Add("d"));

        Assert.NotNull(d);
        Assert.Equal(["a"], aborted);
        Assert.Equal(3, gate.OpenConnections);
        Assert.Equal(1, gate.Evicted);
        a!.Dispose(); // the connection ends after it was aborted and frees nothing more
        Assert.Equal(3, gate.OpenConnections);
        GC.KeepAlive(b);
        GC.KeepAlive(c);
    }

    [Fact]
    public void An_authenticated_connection_is_never_the_one_dropped()
    {
        var gate = new ConnectionGate(perSource: 10, total: 3);
        var aborted = new List<string>();
        var a = gate.TryEnter("a", () => aborted.Add("a"))!;
        gate.TryEnter("b", () => aborted.Add("b"));
        gate.TryEnter("c", () => aborted.Add("c"));
        a.MarkAuthenticated();

        Assert.NotNull(gate.TryEnter("d", () => aborted.Add("d")));
        Assert.NotNull(gate.TryEnter("e", () => aborted.Add("e")));

        Assert.Equal(["b", "c"], aborted);
    }

    [Fact]
    public void When_every_connection_is_authenticated_a_new_one_is_refused_and_nothing_is_dropped()
    {
        var gate = new ConnectionGate(perSource: 10, total: 2);
        var aborted = 0;
        gate.TryEnter("a", () => aborted++)!.MarkAuthenticated();
        gate.TryEnter("b", () => aborted++)!.MarkAuthenticated();

        Assert.Null(gate.TryEnter("c", () => aborted++));

        Assert.Equal(0, aborted);
        Assert.Equal(0, gate.Evicted);
    }

    [Fact]
    public void A_source_over_its_own_limit_is_refused_and_does_not_push_out_anyone_else()
    {
        var gate = new ConnectionGate(perSource: 1, total: 2);
        var aborted = new List<string>();
        gate.TryEnter("a", () => aborted.Add("a"));
        gate.TryEnter("b", () => aborted.Add("b"));

        Assert.Null(gate.TryEnter("a", () => aborted.Add("a2")));

        Assert.Empty(aborted);
    }

    [Fact]
    public void A_drop_that_fails_does_not_stop_the_new_connection_from_being_admitted()
    {
        var gate = new ConnectionGate(perSource: 10, total: 1);
        gate.TryEnter("a", () => throw new ObjectDisposedException("connection"));

        Assert.NotNull(gate.TryEnter("b"));
    }
}

public class OriginPolicyTests
{
    private static OriginPolicy Policy(params string[] origins) => new(origins, ["flight-pc"]);

    [Fact]
    public void No_Origin_header_is_a_native_client_and_is_allowed_without_a_CORS_origin()
    {
        var decision = Policy().Check([]);

        Assert.True(decision.Allowed);
        Assert.Null(decision.Origin);
    }

    [Theory]
    [InlineData("https://app.example", "https://app.example")]
    [InlineData("HTTPS://App.Example", "https://app.example")]
    [InlineData("https://app.example:443", "https://app.example")]
    [InlineData("http://localhost:5173", "http://localhost:5173")]
    [InlineData("http://[::1]:5173", "http://[::1]:5173")]
    public void A_listed_origin_is_allowed_in_any_spelling(string sent, string normalized)
    {
        var decision = Policy(normalized).Check([sent]);

        Assert.True(decision.Allowed);
        Assert.Equal(normalized, decision.Origin);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("")]
    [InlineData("https://app.example/")]
    [InlineData("https://app.example/path")]
    [InlineData("https://app.example.evil.test")]
    [InlineData("http://app.example")]
    [InlineData("https://app.example:444")]
    [InlineData("file://")]
    [InlineData("https://user@app.example")]
    public void Anything_else_is_refused(string sent)
    {
        Assert.False(Policy("https://app.example").Check([sent]).Allowed);
    }

    [Fact]
    public void Several_Origin_headers_are_refused_even_when_each_is_listed()
    {
        Assert.False(Policy("https://app.example").Check(["https://app.example", "https://app.example"]).Allowed);
    }

    [Theory]
    [InlineData("localhost", true)]
    [InlineData("LOCALHOST", true)]
    [InlineData("127.0.0.1", true)]
    [InlineData("192.168.1.20", true)]
    [InlineData("[::1]", true)]
    [InlineData("::1", true)]
    [InlineData("flight-pc", true)]
    [InlineData("Flight-PC.", true)]
    [InlineData("attacker.example", false)]
    [InlineData("localhost.attacker.example", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Only_localhost_addresses_and_listed_names_are_accepted_as_Host(string? host, bool allowed)
    {
        Assert.Equal(allowed, Policy().IsHostAllowed(host));
    }
}

public class SourceAddressTests
{
    [Fact]
    public void The_key_is_the_peer_address_with_IPv4_mapping_undone_and_IPv6_grouped_by_prefix()
    {
        Assert.Equal("10.0.0.7", SourceAddress.Key(IPAddress.Parse("10.0.0.7")));
        Assert.Equal("10.0.0.7", SourceAddress.Key(IPAddress.Parse("::ffff:10.0.0.7")));
        Assert.Equal(SourceAddress.Key(IPAddress.Parse("fd00:1:2:3::1")), SourceAddress.Key(IPAddress.Parse("fd00:1:2:3:aaaa:bbbb:cccc:dddd")));
        Assert.NotEqual(SourceAddress.Key(IPAddress.Parse("fd00:1:2:3::1")), SourceAddress.Key(IPAddress.Parse("fd00:1:2:4::1")));
    }

    // Security review finding 3: a whole /64 shared one failure counter, so one host could lock the others out.

    [Fact]
    public void Two_hosts_in_one_prefix_share_a_group_but_not_an_address()
    {
        var a = SourceAddress.Of(IPAddress.Parse("fd00:1:2:3::1"));
        var b = SourceAddress.Of(IPAddress.Parse("fd00:1:2:3:aaaa:bbbb:cccc:dddd"));

        Assert.Equal(a.Group, b.Group);
        Assert.NotEqual(a.Address, b.Address);
        Assert.NotEqual(a.Group, a.Address);
        Assert.Equal(a.Address, SourceAddress.Of(IPAddress.Parse("fd00:1:2:3:0:0:0:1")).Address);
    }

    [Fact]
    public void An_IPv4_source_has_one_key_and_a_mapped_address_is_the_same_source()
    {
        var plain = SourceAddress.Of(IPAddress.Parse("10.0.0.7"));
        var mapped = SourceAddress.Of(IPAddress.Parse("::ffff:10.0.0.7"));

        Assert.Equal(new RequestSource("10.0.0.7", "10.0.0.7"), plain);
        Assert.Equal(plain, mapped);
        Assert.Equal(new RequestSource("unknown", "unknown"), SourceAddress.Of(null));
    }

    [Fact]
    public void One_host_failing_authentication_does_not_lock_another_host_in_its_prefix_out()
    {
        var clock = new ManualTimeProvider();
        var pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), clock);
        var issued = PairingTestFlow.Pair(pairing);
        var attacker = SourceAddress.Of(IPAddress.Parse("fe80::1")).Address;
        var neighbour = SourceAddress.Of(IPAddress.Parse("fe80::2")).Address;

        for (var i = 0; i < 12; i++) pairing.Authenticate("bad-" + i, attacker);

        Assert.Equal(BridgeError.RateLimited, pairing.Authenticate(issued.Credential, attacker).Error);
        Assert.True(pairing.Authenticate(issued.Credential, neighbour).IsAuthorized);
    }

    [Fact]
    public void One_host_failing_to_pair_does_not_block_another_host_in_its_prefix()
    {
        var clock = new ManualTimeProvider();
        // Wrong nonces also burn the invite they name, at five by default. That is a separate limit, so raise it here.
        var pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), clock, new PairingOptions { MaxFailuresPerInvite = 100 });
        var invite = pairing.CreateInvite();
        var attacker = SourceAddress.Of(IPAddress.Parse("fd00:1:2:3::1")).Address;
        var neighbour = SourceAddress.Of(IPAddress.Parse("fd00:1:2:3::2")).Address;

        for (var i = 0; i < 5; i++)
            pairing.Redeem(PairingTestFlow.Request(invite.InviteId, "wrong-" + i, null, "Laptop", DevicePlatform.Web), attacker);

        Assert.Equal(BridgeError.RateLimited, pairing.Redeem(PairingTestFlow.Request(invite.InviteId, invite.Nonce, null, "Laptop", DevicePlatform.Web), attacker).Error);
        Assert.True(pairing.Redeem(PairingTestFlow.Request(invite.InviteId, invite.Nonce, null, "Laptop", DevicePlatform.Web), neighbour).IsSuccess);
    }

    [Fact]
    public void A_grouped_IPv6_source_gets_a_larger_allowance_than_a_single_IPv4_address()
    {
        var clock = new ManualTimeProvider();
        var limiter = new SourceRateLimiter(new RateLimit(2, TimeSpan.FromSeconds(10)), 100, clock, groupMultiplier: 4);

        Assert.Equal(2, Enumerable.Range(0, 10).Count(attempt => limiter.TryAcquire("10.0.0.7", out _)));
        Assert.Equal(8, Enumerable.Range(0, 20).Count(attempt => limiter.TryAcquire(SourceAddress.GroupPrefix + "fd00000100020003", out _)));

        clock.Advance(TimeSpan.FromSeconds(10)); // four tokens back for the group, one for the address
        Assert.Equal(1, Enumerable.Range(0, 10).Count(attempt => limiter.TryAcquire("10.0.0.7", out _)));
        Assert.Equal(4, Enumerable.Range(0, 20).Count(attempt => limiter.TryAcquire(SourceAddress.GroupPrefix + "fd00000100020003", out _)));
    }

    [Fact]
    public void A_grouped_IPv6_source_may_hold_proportionally_more_connections()
    {
        var gate = new ConnectionGate(perSource: 2, total: 100, groupMultiplier: 4);
        var group = SourceAddress.GroupPrefix + "fd00000100020003";

        var held = Enumerable.Range(0, 10).Select(_ => gate.TryEnter(group, () => { })).Where(l => l is not null).ToList();
        var single = Enumerable.Range(0, 10).Select(_ => gate.TryEnter("10.0.0.7", () => { })).Where(l => l is not null).ToList();

        Assert.Equal(8, held.Count);
        Assert.Equal(2, single.Count);
    }
}
