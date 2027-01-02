namespace SimPlate.Core.Pairing;

/// <summary>
/// Counts failures per key inside a sliding window on the monotonic clock. A key is blocked once it has
/// <c>limit</c> failures in the window. Not thread-safe: callers hold their own lock.
/// </summary>
/// <remarks>
/// The table is bounded. When it is full, a source that has not failed yet is never refused because of that:
/// the entry that is closest to expiring is dropped to make room, preferring entries that are not blocked,
/// so a flood of new sources cannot lock out a source that has not failed, or release one that is blocked.
/// </remarks>
internal sealed class FailureLimiter(TimeProvider clock, int limit, TimeSpan window)
{
    private const int MaxKeys = 4096;

    private readonly Dictionary<string, Queue<long>> _failures = new(StringComparer.Ordinal);

    public bool IsBlocked(string key)
    {
        if (!_failures.TryGetValue(key, out var queue)) return false;
        Prune(queue);
        if (queue.Count == 0)
        {
            _failures.Remove(key);
            return false;
        }
        return queue.Count >= limit;
    }

    public void Record(string key)
    {
        if (!_failures.TryGetValue(key, out var queue))
        {
            if (_failures.Count >= MaxKeys && !PruneAll()) EvictOne();
            queue = new Queue<long>();
            _failures[key] = queue;
        }
        Prune(queue);
        queue.Enqueue(clock.GetTimestamp());
    }

    /// <summary>Drops expired entries. Returns true when there is room for another key.</summary>
    private bool PruneAll()
    {
        foreach (var (key, queue) in _failures.ToArray())
        {
            Prune(queue);
            if (queue.Count == 0) _failures.Remove(key);
        }
        return _failures.Count < MaxKeys;
    }

    /// <summary>Drops the entry whose oldest failure is oldest, taking an entry that is not blocked before one that is.</summary>
    private void EvictOne()
    {
        string? victim = null;
        var victimBlocked = true;
        var victimAge = long.MaxValue;
        foreach (var (key, queue) in _failures)
        {
            var blocked = queue.Count >= limit;
            var age = queue.Peek();
            if (victim is null || (victimBlocked && !blocked) || (blocked == victimBlocked && age < victimAge))
            {
                victim = key;
                victimBlocked = blocked;
                victimAge = age;
            }
        }
        if (victim is not null) _failures.Remove(victim);
    }

    private void Prune(Queue<long> queue)
    {
        while (queue.Count > 0 && clock.GetElapsedTime(queue.Peek()) >= window) queue.Dequeue();
    }
}
