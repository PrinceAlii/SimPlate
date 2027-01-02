using SimPlate.Adapter.Protocol;
using SimPlate.Core.Telemetry;

namespace SimPlate.Core.Supervision;

/// <summary>
/// Connects the supervisor to the telemetry hub: adapter snapshots are published, and a stopped adapter
/// publishes <c>disconnected</c>. Other observers (diagnostics, the tray) can be added through <see cref="Observer"/>.
/// </summary>
public sealed class HubAdapterEvents(TelemetryHub hub, IAdapterEvents? observer = null) : IAdapterEvents
{
    public IAdapterEvents? Observer { get; } = observer;

    public void OnAdapterStarted(Hello hello) => Observer?.OnAdapterStarted(hello);

    public bool OnTelemetry(TelemetrySnapshot snapshot)
    {
        var accepted = hub.Publish(snapshot);
        if (accepted) Observer?.OnTelemetry(snapshot);
        return accepted;
    }

    public void OnAdapterFault(AdapterFault fault) => Observer?.OnAdapterFault(fault);

    public void OnAdapterStopped(AdapterStop stop)
    {
        hub.AdapterDown();
        Observer?.OnAdapterStopped(stop);
    }
}
