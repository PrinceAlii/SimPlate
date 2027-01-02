using Microsoft.Extensions.Hosting;

namespace SimPlate.Host.Lan;

/// <summary>
/// A host lifetime that does nothing. The default one, <c>ConsoleLifetime</c>, registers handlers for SIGTERM and Ctrl+C that cancel the
/// default termination and stop only the embedded web application. A process that embeds one, such as this host or a test run, then
/// ignores SIGTERM and stays alive with nothing listening. The owner of the process decides what a signal does, and stops the embedded
/// application itself.
/// </summary>
internal sealed class NoSignalLifetime : IHostLifetime
{
    public Task WaitForStartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
