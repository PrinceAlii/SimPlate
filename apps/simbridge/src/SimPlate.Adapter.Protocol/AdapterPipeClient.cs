using System.IO.Pipes;

namespace SimPlate.Adapter.Protocol;

/// <summary>Adapter side of the pipe. Core passes the pipe name on the command line (<c>--pipe &lt;name&gt;</c>).</summary>
public static class AdapterPipeClient
{
    public const string PipeArgument = "--pipe";

    /// <summary>Finds the pipe name in the adapter's command line, or null when it is missing or not a plain name.</summary>
    public static string? PipeNameFrom(IReadOnlyList<string> args)
    {
        var i = -1;
        for (var n = 0; n < args.Count - 1; n++)
            if (args[n] == PipeArgument) i = n;
        return i >= 0 && IsValidPipeName(args[i + 1]) ? args[i + 1] : null;
    }

    public static bool IsValidPipeName(string name) =>
        name.Length is > 0 and <= 64 && name.All(c => char.IsAsciiLetterOrDigit(c) || c == '-');

    public static async Task<AdapterChannel> ConnectAsync(string pipeName, TimeSpan timeout, CancellationToken ct = default)
    {
        if (!IsValidPipeName(pipeName)) throw new ArgumentException("not a valid pipe name", nameof(pipeName));
        var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        try
        {
            await client.ConnectAsync(timeout, ct).ConfigureAwait(false);
        }
        catch
        {
            await client.DisposeAsync().ConfigureAwait(false);
            throw;
        }
        return new AdapterChannel(client, AdapterDirection.CoreToAdapter);
    }
}
