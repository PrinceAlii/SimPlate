using SimPlate.Contracts;

namespace SimPlate.Adapter.Protocol;

/// <summary>A message on the local adapter pipe. See PROTOCOL.md for the wire form and the rules each side follows.</summary>
public abstract record AdapterMessage;

/// <summary>Adapter to Core, first message. <see cref="Simulator"/> is null until the adapter knows which simulator it reached.</summary>
public sealed record Hello(int ProtocolVersion, string AdapterName, Simulator? Simulator) : AdapterMessage;

/// <summary>Adapter to Core, sent on a fixed interval so Core can tell a hung adapter from a quiet simulator.</summary>
public sealed record Heartbeat : AdapterMessage;

/// <summary>Adapter to Core. The snapshot has already been validated against the telemetry contract.</summary>
public sealed record TelemetryMessage(TelemetrySnapshot Snapshot) : AdapterMessage;

/// <summary>Adapter to Core. Code and remedy are values of the errors contract. No text crosses the pipe.</summary>
public sealed record AdapterFault(string Code, string Remedy) : AdapterMessage;

/// <summary>Core to adapter: the next telemetry message must be a full snapshot.</summary>
public sealed record RequestFull : AdapterMessage;

/// <summary>Core to adapter: close the simulator connection and exit.</summary>
public sealed record Shutdown : AdapterMessage;

public enum ProtocolFailure
{
    /// <summary>The frame is empty or larger than <see cref="AdapterChannel.MaxFrameBytes"/>.</summary>
    FrameSize,
    /// <summary>The stream ended inside a frame.</summary>
    Truncated,
    NotJson,
    UnknownType,
    /// <summary>A known message type that is not valid in this direction.</summary>
    WrongDirection,
    InvalidMessage,
    /// <summary>The embedded telemetry or error document does not validate against its contract.</summary>
    ContractViolation,
    UnsupportedVersion,
}

public sealed class ProtocolException(ProtocolFailure failure, string detail) : Exception($"{failure}: {detail}")
{
    public ProtocolFailure Failure { get; } = failure;
}

/// <summary>Which side wrote a message. A reader accepts only the types its peer may send.</summary>
public enum AdapterDirection { AdapterToCore, CoreToAdapter }
