using System.Text;

namespace SimPlate.Host.Relay;

/// <summary>
/// The routing header on frames between the bridge and the relay (<c>services/cloud/README.md</c>): one length byte n (0 to 64), n ASCII
/// bytes of device id, then at least one payload byte. Bridge to relay, n = 0 means every connected device. Relay to bridge, n &gt; 0 names the sender.
/// </summary>
public static class RelayFrames
{
    public const int MaxFrameBytes = 64 * 1024;
    public const int MaxDeviceIdLength = 64;

    /// <summary>The largest payload of a broadcast frame. A frame for one device carries the id as well.</summary>
    public const int MaxPayloadBytes = MaxFrameBytes - 1;

    /// <summary>6 to 64 characters of <c>A-Za-z0-9_-</c>.</summary>
    public static bool IsValidDeviceId(string? id) =>
        id is { Length: >= 6 and <= MaxDeviceIdLength } && id.All(c => c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or '_' or '-');

    /// <summary>Builds a bridge-to-relay frame. Throws <see cref="ArgumentException"/> for an id or payload the relay would close the socket over.</summary>
    public static byte[] Encode(string? deviceId, ReadOnlySpan<byte> payload)
    {
        if (deviceId is not null && !IsValidDeviceId(deviceId)) throw new ArgumentException("not a device id", nameof(deviceId));
        var idLength = deviceId?.Length ?? 0;
        if (payload.IsEmpty || 1 + idLength + payload.Length > MaxFrameBytes) throw new ArgumentException("the payload is empty or does not fit a frame", nameof(payload));
        var frame = new byte[1 + idLength + payload.Length];
        frame[0] = (byte)idLength;
        if (deviceId is not null) Encoding.ASCII.GetBytes(deviceId, frame.AsSpan(1));
        payload.CopyTo(frame.AsSpan(1 + idLength));
        return frame;
    }

    /// <summary>Reads a relay-to-bridge frame. False for anything the relay should not have sent: no sender, a bad id, or no payload.</summary>
    public static bool TryDecode(ReadOnlySpan<byte> frame, out string deviceId, out byte[] payload)
    {
        deviceId = "";
        payload = [];
        if (frame.Length < 2 || frame.Length > MaxFrameBytes) return false;
        int idLength = frame[0];
        if (idLength is 0 or > MaxDeviceIdLength || frame.Length < 1 + idLength + 1) return false;
        foreach (var b in frame.Slice(1, idLength))
        {
            if (b > 0x7F) return false;
        }
        var id = Encoding.ASCII.GetString(frame.Slice(1, idLength));
        if (!IsValidDeviceId(id)) return false;
        deviceId = id;
        payload = frame[(1 + idLength)..].ToArray();
        return true;
    }
}
