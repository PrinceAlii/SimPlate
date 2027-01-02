namespace SimPlate.Host.Tests;

/// <summary>
/// A limit for an awaited network operation, so that a connection that is never cut, answered or closed fails the test with a
/// message instead of blocking the whole test run. xunit 2 has no per-test timeout, so each wait on a socket carries its own.
/// </summary>
public static class Bounded
{
    public static readonly TimeSpan Limit = TimeSpan.FromSeconds(20);

    public static async Task WithinAsync(this Task task, string what, TimeSpan? limit = null)
    {
        var bound = limit ?? Limit;
        try
        {
            await task.WaitAsync(bound);
        }
        catch (TimeoutException)
        {
            throw new TimeoutException($"{what} did not finish within {bound.TotalSeconds:0} s");
        }
    }

    public static async Task<T> WithinAsync<T>(this Task<T> task, string what, TimeSpan? limit = null)
    {
        var bound = limit ?? Limit;
        try
        {
            return await task.WaitAsync(bound);
        }
        catch (TimeoutException)
        {
            throw new TimeoutException($"{what} did not finish within {bound.TotalSeconds:0} s");
        }
    }
}
