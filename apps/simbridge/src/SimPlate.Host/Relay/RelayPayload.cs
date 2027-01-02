using SimPlate.Adapter.Protocol;

namespace SimPlate.Host.Relay;

/// <summary>An opaque payload for the relay. <see cref="DeviceId"/> null means every connected device.</summary>
public readonly record struct RelayOutbound(string? DeviceId, ReadOnlyMemory<byte> Payload);

/// <summary>What the protector made of an inbound frame: frames to send back, and whether the device asked for a full snapshot.</summary>
public sealed record RelayInboundResult(IReadOnlyList<RelayOutbound> Replies, bool RequestFullSnapshot)
{
    public static readonly RelayInboundResult Nothing = new([], false);
}

/// <summary>
/// The only way aircraft state reaches the relay. The uplink hands the protector a snapshot and sends exactly the bytes it returns, so
/// no code path puts a serialized snapshot on the wire. The end-to-end protocol (DR-0003) is not chosen, so <b>this interface has no
/// production implementation</b>. Until one exists the uplink cannot be given a protector and sends nothing. Tests use
/// <c>InsecureTestOnlyPayloadProtector</c>, which does not encrypt.
/// </summary>
/// <remarks>
/// An implementation owns everything the protocol needs: key agreement with each device, session state, and the wire format of a
/// payload. A payload has at least one byte and fits a relay frame with its routing header (<see cref="RelayFrames.MaxPayloadBytes"/> for a broadcast).
/// An exception from either method drops that snapshot or frame and is counted. It never causes a fallback to an unprotected send.
/// </remarks>
public interface IRelayPayloadProtector
{
    /// <summary>The payloads to send for one snapshot to the devices that are connected and allowed remote access. It may return none, for example for a device with no session yet.</summary>
    ValueTask<IReadOnlyList<RelayOutbound>> ProtectAsync(TelemetrySnapshot snapshot, IReadOnlyCollection<string> connectedDeviceIds, CancellationToken cancellationToken);

    /// <summary>An opaque payload a device sent through the relay.</summary>
    ValueTask<RelayInboundResult> ReceiveAsync(string deviceId, ReadOnlyMemory<byte> payload, CancellationToken cancellationToken);
}
