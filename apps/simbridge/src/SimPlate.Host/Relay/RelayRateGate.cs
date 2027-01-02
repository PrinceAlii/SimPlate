namespace SimPlate.Host.Relay;

/// <summary>
/// Paces frames to the relay's budget. Two token buckets, one for frames and one for bytes, each holding one second's worth. A send waits
/// until both can pay. While it waits the mailbox replaces old telemetry with new, so the wait costs freshness and never grows a queue.
/// </summary>
internal sealed class RelayRateGate(int framesPerSecond, int bytesPerSecond, TimeProvider clock)
{
    private readonly object _gate = new();
    private double _frames = framesPerSecond;
    private double _bytes = bytesPerSecond;
    private long _stamp = clock.GetTimestamp();

    public async Task WaitAsync(int bytes, CancellationToken cancellationToken)
    {
        var cost = Math.Min(bytes, bytesPerSecond);
        while (true)
        {
            TimeSpan wait;
            lock (_gate)
            {
                var now = clock.GetTimestamp();
                var seconds = clock.GetElapsedTime(_stamp, now).TotalSeconds;
                _stamp = now;
                _frames = Math.Min(framesPerSecond, _frames + seconds * framesPerSecond);
                _bytes = Math.Min(bytesPerSecond, _bytes + seconds * bytesPerSecond);
                if (_frames >= 1 && _bytes >= cost)
                {
                    _frames -= 1;
                    _bytes -= cost;
                    return;
                }
                var needSeconds = Math.Max((1 - _frames) / framesPerSecond, (cost - _bytes) / bytesPerSecond);
                wait = TimeSpan.FromSeconds(Math.Max(needSeconds, 0.001));
            }
            await Task.Delay(wait, clock, cancellationToken).ConfigureAwait(false);
        }
    }
}
