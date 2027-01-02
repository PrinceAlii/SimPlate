using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Text;
using SimPlate.Adapter.Protocol;
using SimPlate.Host.Relay;

namespace SimPlate.Host.Tests;

/// <summary>
/// TEST ONLY. It does not encrypt anything. It exists so the uplink can be exercised while the end-to-end protocol (DR-0003) is undecided.
/// A payload is a fixed marker and the snapshot's sequence number, so the relay can see ordering in tests and never sees aircraft state.
/// No production type implements <see cref="IRelayPayloadProtector"/>, and a test checks that.
/// </summary>
public sealed class InsecureTestOnlyPayloadProtector : IRelayPayloadProtector
{
    public const string Marker = "INSECURE-TEST-ONLY-NOT-ENCRYPTED";

    private static readonly byte[] MarkerBytes = Encoding.ASCII.GetBytes(Marker);

    public bool PerDevice { get; set; }

    public bool Throw { get; set; }

    /// <summary>When set, the protector returns these instead of its normal output.</summary>
    public Func<IReadOnlyCollection<string>, IReadOnlyList<RelayOutbound>>? Override { get; set; }

    public ConcurrentQueue<TelemetrySnapshot> Snapshots { get; } = new();

    public ConcurrentQueue<IReadOnlyCollection<string>> Recipients { get; } = new();

    public ConcurrentQueue<(string DeviceId, byte[] Payload)> Inbound { get; } = new();

    public int Calls => Snapshots.Count;

    public static long SequenceOf(byte[] payload) =>
        payload.AsSpan().StartsWith(MarkerBytes) && payload.Length == MarkerBytes.Length + 8
            ? BinaryPrimitives.ReadInt64BigEndian(payload.AsSpan(MarkerBytes.Length))
            : -1;

    public ValueTask<IReadOnlyList<RelayOutbound>> ProtectAsync(TelemetrySnapshot snapshot, IReadOnlyCollection<string> connectedDeviceIds, CancellationToken cancellationToken)
    {
        Snapshots.Enqueue(snapshot);
        Recipients.Enqueue(connectedDeviceIds);
        if (Throw) throw new InvalidOperationException("protector failed");
        if (Override is not null) return ValueTask.FromResult(Override(connectedDeviceIds));

        var payload = new byte[MarkerBytes.Length + 8];
        MarkerBytes.CopyTo(payload, 0);
        BinaryPrimitives.WriteInt64BigEndian(payload.AsSpan(MarkerBytes.Length), snapshot.Seq);
        IReadOnlyList<RelayOutbound> outbound = PerDevice
            ? [.. connectedDeviceIds.Select(id => new RelayOutbound(id, payload))]
            : [new RelayOutbound(null, payload)];
        return ValueTask.FromResult(outbound);
    }

    public ValueTask<RelayInboundResult> ReceiveAsync(string deviceId, ReadOnlyMemory<byte> payload, CancellationToken cancellationToken)
    {
        Inbound.Enqueue((deviceId, payload.ToArray()));
        var text = Encoding.ASCII.GetString(payload.Span);
        return ValueTask.FromResult(text switch
        {
            "full" => new RelayInboundResult([], true),
            "hello" => new RelayInboundResult([new RelayOutbound(deviceId, "ack"u8.ToArray())], false),
            _ => RelayInboundResult.Nothing,
        });
    }
}

/// <summary>Polling helpers for tests that wait on another thread.</summary>
public static class Wait
{
    public static async Task UntilAsync(Func<bool> condition, int seconds = 10, string? what = null)
    {
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(seconds);
        while (!condition())
        {
            if (DateTime.UtcNow > deadline) throw new TimeoutException("did not happen in time: " + what);
            await Task.Delay(10);
        }
    }
}
