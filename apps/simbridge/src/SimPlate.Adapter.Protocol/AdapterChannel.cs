using System.Buffers.Binary;

namespace SimPlate.Adapter.Protocol;

/// <summary>
/// Length-prefixed message framing over a duplex stream (a named pipe in production). Each frame is a
/// 4-byte big-endian payload length and a UTF-8 JSON payload. One reader and any number of writers may use a channel.
/// </summary>
public sealed class AdapterChannel : IAsyncDisposable
{
    public const int MaxFrameBytes = 256 * 1024;

    private readonly Stream _stream;
    private readonly AdapterDirection _receives;
    private readonly SemaphoreSlim _writeLock = new(1, 1);

    /// <param name="stream">Connected duplex stream. The channel owns it.</param>
    /// <param name="receives">Which side the peer is. An adapter's peer writes <see cref="AdapterDirection.CoreToAdapter"/> messages.</param>
    public AdapterChannel(Stream stream, AdapterDirection receives)
    {
        _stream = stream;
        _receives = receives;
    }

    public async ValueTask SendAsync(AdapterMessage message, CancellationToken ct = default)
    {
        var payload = AdapterMessageCodec.Encode(message);
        if (payload.Length > MaxFrameBytes) throw new ProtocolException(ProtocolFailure.FrameSize, "outgoing frame too large");
        var frame = new byte[4 + payload.Length];
        BinaryPrimitives.WriteInt32BigEndian(frame, payload.Length);
        payload.CopyTo(frame, 4);
        await _writeLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            await _stream.WriteAsync(frame, ct).ConfigureAwait(false);
            await _stream.FlushAsync(ct).ConfigureAwait(false);
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>The next message, or null when the peer closed the stream between frames. Throws <see cref="ProtocolException"/> for a malformed frame or message.</summary>
    public async ValueTask<AdapterMessage?> ReceiveAsync(CancellationToken ct = default)
    {
        var header = new byte[4];
        var first = await _stream.ReadAsync(header.AsMemory(0, 1), ct).ConfigureAwait(false);
        if (first == 0) return null;
        try
        {
            await _stream.ReadExactlyAsync(header.AsMemory(1), ct).ConfigureAwait(false);
            var length = BinaryPrimitives.ReadInt32BigEndian(header);
            if (length is <= 0 or > MaxFrameBytes) throw new ProtocolException(ProtocolFailure.FrameSize, $"frame length {length}");
            var payload = new byte[length];
            await _stream.ReadExactlyAsync(payload, ct).ConfigureAwait(false);
            return AdapterMessageCodec.Decode(payload, _receives);
        }
        catch (EndOfStreamException)
        {
            throw new ProtocolException(ProtocolFailure.Truncated, "stream ended inside a frame");
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _stream.DisposeAsync().ConfigureAwait(false);
        _writeLock.Dispose();
    }
}
