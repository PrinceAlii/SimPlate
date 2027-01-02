using System.Net.WebSockets;

namespace SimPlate.Host.Lan;

internal enum SendOutcome { Sent, Stalled, Cancelled, Failed }

/// <summary>
/// Runs one write with a deadline. A write that is blocked on a full socket may not observe its cancellation token, so when the
/// deadline passes the connection is aborted, which fails the write at once. The caller is never held longer than the deadline plus the abort.
/// </summary>
internal static class DeadlineSend
{
    public static async Task<SendOutcome> RunAsync(Func<CancellationToken, Task> send, TimeSpan timeout, Action abort, CancellationToken cancellationToken)
    {
        var stalled = false;
        using var deadline = new CancellationTokenSource(timeout);
        using var onDeadline = deadline.Token.Register(() =>
        {
            Volatile.Write(ref stalled, true);
            abort();
        });
        try
        {
            await send(cancellationToken).ConfigureAwait(false);
            return Volatile.Read(ref stalled) ? SendOutcome.Stalled : SendOutcome.Sent;
        }
        catch (Exception e) when (e is OperationCanceledException or WebSocketException or IOException or ObjectDisposedException or InvalidOperationException)
        {
            if (Volatile.Read(ref stalled)) return SendOutcome.Stalled;
            return e is OperationCanceledException ? SendOutcome.Cancelled : SendOutcome.Failed;
        }
    }
}
