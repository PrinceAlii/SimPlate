namespace SimPlate.Adapter.Protocol;

/// <summary>Values of <c>simulator</c> in telemetry.schema.json.</summary>
public enum Simulator { Msfs2020, Msfs2024 }

/// <summary>
/// Values of <c>state</c> that a bridge sends. There is no stale member: stale is derived from
/// receipt time by the reader and is never on the wire.
/// </summary>
public enum SimState { Live, Paused, Disconnected }

/// <summary>Values of <c>event</c> in telemetry.schema.json.</summary>
public enum TelemetryEvent { Slew, Teleport, SessionChange }

public sealed record Position(
    double Lat,
    double Lon,
    double? AltitudeFtMsl = null,
    double? HeadingDegTrue = null,
    double? TrackDegTrue = null,
    double? GroundSpeedKt = null,
    double? VerticalSpeedFpm = null);

/// <summary>One telemetry document (contracts/schemas/telemetry.schema.json). <see cref="Position"/> and <see cref="SimTime"/> are present when the state is live or paused.</summary>
public sealed record TelemetrySnapshot(
    string SessionId,
    long Seq,
    DateTimeOffset BridgeTime,
    DateTimeOffset? SimTime,
    Simulator Simulator,
    SimState State,
    TelemetryEvent? Event = null,
    bool Full = false,
    Position? Position = null);
