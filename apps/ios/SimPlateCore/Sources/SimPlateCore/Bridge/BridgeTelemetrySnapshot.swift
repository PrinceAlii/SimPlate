import Foundation

/// Why a telemetry frame was not used.
public enum BridgeFrameProblem: Error, Equatable, Sendable {
    case notJSON
    case unsupportedVersion
    /// A member is missing, has the wrong type or range, or is not in the schema. The name is the member.
    case invalid(String)
}

/// One telemetry document from SimBridge (`telemetry.schema.json`). Nothing is extrapolated or merged: the position is
/// exactly what the simulator reported at `bridgeTime`.
public struct BridgeTelemetrySnapshot: Equatable, Sendable {
    public enum Simulator: String, Sendable { case msfs2020, msfs2024 }
    /// `stale` is never on the wire. The client derives it from receipt time.
    public enum State: String, Sendable { case live, paused, disconnected }
    public enum Event: String, Sendable {
        case slew, teleport
        case sessionChange = "session_change"
    }

    public struct Position: Equatable, Sendable {
        public var lat: Double
        public var lon: Double
        public var altitudeFtMsl: Double?
        public var headingDegTrue: Double?
        public var trackDegTrue: Double?
        public var groundSpeedKt: Double?
        public var verticalSpeedFpm: Double?
    }

    public var sessionID: String
    /// Increases with every document inside one session.
    public var seq: Int64
    public var bridgeTime: String
    public var simTime: String?
    public var simulator: Simulator
    public var state: State
    public var event: Event?
    /// The bridge set this after a request for a full snapshot, a reconnect or a new session.
    public var full: Bool
    public var position: Position?

    /// Reads one text frame. Every rule of the schema is applied, including the ones that only hold in some states,
    /// and members the schema does not list are refused.
    public static func decode(_ data: Data) throws -> BridgeTelemetrySnapshot {
        guard let value = try? JSONValue.parse(data), case .object(let object) = value else {
            throw BridgeFrameProblem.notJSON
        }
        guard let version = BridgeJSON.string(object, "schemaVersion") else {
            throw BridgeFrameProblem.invalid("schemaVersion")
        }
        if BridgeJSON.hasUnsupportedMajor(version) { throw BridgeFrameProblem.unsupportedVersion }
        guard BridgeJSON.majorVersionIsSupported(version) else { throw BridgeFrameProblem.invalid("schemaVersion") }
        let allowed: Set<String> = [
            "schemaVersion", "sessionId", "seq", "bridgeTime", "simTime", "simulator", "state", "event", "full",
            "position",
        ]
        if let extra = object.keys.sorted().first(where: { !allowed.contains($0) }) {
            throw BridgeFrameProblem.invalid(extra)
        }

        guard let sessionID = BridgeJSON.string(object, "sessionId"),
            BridgeEncoding.isBase64URL(sessionID, lengths: 6...64)
        else {
            throw BridgeFrameProblem.invalid("sessionId")
        }
        guard let seq = BridgeJSON.integer(object["seq"]), seq >= 0 else { throw BridgeFrameProblem.invalid("seq") }
        guard let bridgeTime = BridgeJSON.string(object, "bridgeTime"), BridgeJSON.isTimestamp(bridgeTime) else {
            throw BridgeFrameProblem.invalid("bridgeTime")
        }
        var simTime: String?
        if let raw = object["simTime"] {
            guard case .string(let text) = raw, BridgeJSON.isTimestamp(text) else {
                throw BridgeFrameProblem.invalid("simTime")
            }
            simTime = text
        }
        guard let simulator = BridgeJSON.string(object, "simulator").flatMap(Simulator.init(rawValue:)) else {
            throw BridgeFrameProblem.invalid("simulator")
        }
        guard let state = BridgeJSON.string(object, "state").flatMap(State.init(rawValue:)) else {
            throw BridgeFrameProblem.invalid("state")
        }
        var event: Event?
        if let raw = object["event"] {
            guard case .string(let text) = raw, let parsed = Event(rawValue: text) else {
                throw BridgeFrameProblem.invalid("event")
            }
            event = parsed
        }
        var full = false
        if let raw = object["full"] {
            guard case .bool(let flag) = raw else { throw BridgeFrameProblem.invalid("full") }
            full = flag
        }
        var position: Position?
        if let raw = object["position"] {
            guard case .object(let fields) = raw, let parsed = decodePosition(fields) else {
                throw BridgeFrameProblem.invalid("position")
            }
            position = parsed
        }
        if state != .disconnected {
            guard position != nil else { throw BridgeFrameProblem.invalid("position") }
            guard simTime != nil else { throw BridgeFrameProblem.invalid("simTime") }
        }
        return BridgeTelemetrySnapshot(
            sessionID: sessionID, seq: seq, bridgeTime: bridgeTime, simTime: simTime, simulator: simulator,
            state: state,
            event: event, full: full, position: position)
    }

    private static func decodePosition(_ fields: [String: JSONValue]) -> Position? {
        let allowed: Set<String> = [
            "lat", "lon", "altitudeFtMsl", "headingDegTrue", "trackDegTrue", "groundSpeedKt", "verticalSpeedFpm",
        ]
        guard Set(fields.keys).isSubset(of: allowed), let lat = number(fields["lat"]), (-90...90).contains(lat),
            let lon = number(fields["lon"]), (-180...180).contains(lon)
        else { return nil }
        func optional(_ key: String, _ valid: (Double) -> Bool = { _ in true }) -> Double?? {
            guard let raw = fields[key] else { return .some(nil) }
            guard let value = number(raw), valid(value) else { return nil }
            return .some(value)
        }
        guard let altitude = optional("altitudeFtMsl"),
            let heading = optional("headingDegTrue", { $0 >= 0 && $0 < 360 }),
            let track = optional("trackDegTrue", { $0 >= 0 && $0 < 360 }),
            let speed = optional("groundSpeedKt", { $0 >= 0 }),
            let vertical = optional("verticalSpeedFpm")
        else { return nil }
        return Position(
            lat: lat, lon: lon, altitudeFtMsl: altitude, headingDegTrue: heading, trackDegTrue: track,
            groundSpeedKt: speed,
            verticalSpeedFpm: vertical)
    }

    private static func number(_ value: JSONValue?) -> Double? {
        if case .number(let number)? = value, number.isFinite { return number }
        return nil
    }
}
