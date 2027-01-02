using System.Net.WebSockets;
using SimPlate.Host.Lan;
using Xunit;

namespace SimPlate.Host.Tests;

// A write blocked on a full socket may ignore its token, so the deadline aborts the connection instead.
public class DeadlineSendTests
{
    [Fact]
    public async Task A_write_that_finishes_is_sent()
    {
        var outcome = await DeadlineSend.RunAsync(_ => Task.CompletedTask, TimeSpan.FromSeconds(5), () => throw new InvalidOperationException("no abort"), CancellationToken.None);

        Assert.Equal(SendOutcome.Sent, outcome);
    }

    [Fact]
    public async Task A_write_that_ignores_its_token_is_ended_by_the_abort_within_the_deadline()
    {
        var blocked = new TaskCompletionSource();
        var aborted = 0;

        var started = DateTime.UtcNow;
        var outcome = await DeadlineSend.RunAsync(
            _ => blocked.Task,
            TimeSpan.FromMilliseconds(200),
            () =>
            {
                aborted++;
                blocked.SetException(new WebSocketException(WebSocketError.ConnectionClosedPrematurely));
            },
            CancellationToken.None);

        Assert.Equal(SendOutcome.Stalled, outcome);
        Assert.Equal(1, aborted);
        Assert.True(DateTime.UtcNow - started < TimeSpan.FromSeconds(3));
    }

    [Fact]
    public async Task A_write_that_fails_before_the_deadline_is_failed_not_stalled()
    {
        var outcome = await DeadlineSend.RunAsync(_ => throw new WebSocketException(WebSocketError.ConnectionClosedPrematurely), TimeSpan.FromSeconds(5), () => { }, CancellationToken.None);

        Assert.Equal(SendOutcome.Failed, outcome);
    }

    [Fact]
    public async Task Cancelling_the_caller_is_reported_as_cancelled_and_does_not_abort()
    {
        using var cts = new CancellationTokenSource();
        var aborted = false;
        var run = DeadlineSend.RunAsync(token => Task.Delay(Timeout.Infinite, token), TimeSpan.FromSeconds(30), () => aborted = true, cts.Token);

        await cts.CancelAsync();

        Assert.Equal(SendOutcome.Cancelled, await run.WithinAsync("the cancelled send"));
        Assert.False(aborted);
    }
}
