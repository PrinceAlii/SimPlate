namespace SimPlate.TestSupport;

/// <summary>
/// A clock tests move by hand. The monotonic timestamp and the wall clock are separate, so a test can jump the
/// wall clock and check that nothing that should use monotonic time follows it. Timers fire inside
/// <see cref="Advance"/> in due-time order.
/// </summary>
public sealed class ManualTimeProvider : TimeProvider
{
    private readonly object _gate = new();
    private readonly List<ManualTimer> _timers = [];
    private long _ticks;
    private TimeSpan _wallOffset;

    public ManualTimeProvider(DateTimeOffset? start = null)
    {
        Start = start ?? new DateTimeOffset(2026, 12, 30, 10, 0, 0, TimeSpan.Zero);
    }

    public DateTimeOffset Start { get; }

    public override long TimestampFrequency => TimeSpan.TicksPerSecond;

    public override long GetTimestamp()
    {
        lock (_gate) return _ticks;
    }

    public override DateTimeOffset GetUtcNow()
    {
        lock (_gate) return Start + TimeSpan.FromTicks(_ticks) + _wallOffset;
    }

    /// <summary>Timers that are waiting to fire. Tests wait for this before advancing, because code under test creates its timers on other threads.</summary>
    public int ActiveTimers
    {
        get
        {
            lock (_gate) return _timers.Count(t => t.Due is not null);
        }
    }

    /// <summary>Moves the wall clock only, as a clock change or daylight adjustment would.</summary>
    public void JumpWallClock(TimeSpan by)
    {
        lock (_gate) _wallOffset += by;
    }

    public void Advance(TimeSpan by)
    {
        long target;
        lock (_gate) target = _ticks + by.Ticks;
        while (true)
        {
            ManualTimer? next;
            lock (_gate)
            {
                next = _timers.Where(t => t.Due is not null && t.Due <= target).OrderBy(t => t.Due).FirstOrDefault();
                if (next is null)
                {
                    _ticks = target;
                    return;
                }
                _ticks = Math.Max(_ticks, next.Due!.Value);
                next.Reschedule(_ticks);
            }
            next.Fire();
        }
    }

    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
    {
        var timer = new ManualTimer(this, callback, state);
        timer.Change(dueTime, period);
        return timer;
    }

    private sealed class ManualTimer(ManualTimeProvider owner, TimerCallback callback, object? state) : ITimer
    {
        private long _period;

        public long? Due { get; private set; }

        public bool Change(TimeSpan dueTime, TimeSpan period)
        {
            lock (owner._gate)
            {
                _period = period == Timeout.InfiniteTimeSpan ? 0 : period.Ticks;
                if (dueTime == Timeout.InfiniteTimeSpan)
                {
                    Due = null;
                    owner._timers.Remove(this);
                }
                else
                {
                    Due = owner._ticks + dueTime.Ticks;
                    if (!owner._timers.Contains(this)) owner._timers.Add(this);
                }
            }
            return true;
        }

        public void Reschedule(long now)
        {
            if (_period > 0)
            {
                Due = now + _period;
            }
            else
            {
                Due = null;
                owner._timers.Remove(this);
            }
        }

        public void Fire() => callback(state);

        public void Dispose()
        {
            lock (owner._gate)
            {
                Due = null;
                owner._timers.Remove(this);
            }
        }

        public ValueTask DisposeAsync()
        {
            Dispose();
            return ValueTask.CompletedTask;
        }
    }
}
