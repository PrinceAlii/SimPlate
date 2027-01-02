import Foundation

/// What a reader draws for the aircraft, derived from the last snapshot, its age and the state of the connection.
public struct BridgeTelemetryView: Equatable, Sendable {
    /// One of the five states `AuthoredMessages.text(for:)` words. `nil` while the link to SimBridge is up and no snapshot has
    /// arrived on it yet: nothing is known about the simulator, and the bridge is not unreachable either.
    public var display: TelemetryDisplay?
    /// Age of the last accepted snapshot, measured from receipt on a monotonic clock. `nil` before the first.
    public var reading: DataFreshnessReading?
    /// True when the link is up and the first snapshot on it has not arrived. `display` is `nil` then.
    public var awaitingSnapshot: Bool { display == nil }
    /// True when the reader must not draw the aircraft: the simulator or the bridge is disconnected, no snapshot has arrived
    /// yet, or the data has expired.
    public var hidden: Bool
    /// The last reported position, exactly as received. `nil` when hidden.
    public var position: BridgeTelemetrySnapshot.Position?
    public var snapshot: BridgeTelemetrySnapshot?
    /// True only for a position that is current: the simulator is live or paused and snapshots are arriving under the
    /// stale age. A stale, expired, disconnected or unreachable state never plots an aircraft, and neither does a link
    /// that is waiting for its first snapshot.
    public var canPlotPosition: Bool {
        guard !hidden, position != nil, reading?.state == .fresh else { return false }
        return display == .live || display == .paused
    }
    /// Increases on a slew, a teleport and a session change. A reader clears its trail when it changes.
    public var trailEpoch: Int
    /// True after a reconnect or a return to the foreground, until a snapshot with `full` set is accepted.
    public var needsFullSnapshot: Bool
}

public enum BridgeTelemetryIngest: Equatable, Sendable {
    case accepted
    /// The sequence number did not increase inside the session, or the session is an earlier one.
    case droppedOutOfOrder
}

/// The reader-side freshness state machine for telemetry, the Swift counterpart of `FreshnessTracker` in SimBridge Core.
///
/// Age comes from the receipt time on a monotonic clock. `bridgeTime` and `simTime` are never used for freshness.
/// Three things are kept apart: the link to SimBridge is down (`bridgeUnreachable`), the link is up and nothing has arrived
/// yet (`display` is `nil`), and SimBridge reports the simulator as disconnected (`disconnected`).
/// Thresholds come from `DataFreshnessPolicy.telemetry`. A paused simulator that goes quiet is stale like any other silence,
/// because the bridge keeps sending while the simulator is paused (adapter protocol rules).
@available(iOS 16.0, macOS 13.0, *)
public final class BridgeTelemetryTracker: @unchecked Sendable {
    private let lock = NSLock()
    private let policy: DataFreshnessPolicy
    private let now: @Sendable () -> ContinuousClock.Instant
    private let sessionMemory: Int

    private var last: BridgeTelemetrySnapshot?
    private var receivedAt: ContinuousClock.Instant?
    private var lastSeq: Int64 = -1
    private var link = Link.down
    private var needsFull = false
    private var trailEpoch = 0
    private var earlierSessions: [String] = []

    private enum Link {
        /// No link yet, or it dropped.
        case down
        /// The link is up and no snapshot has arrived on it.
        case awaiting
        /// A snapshot arrived on this link.
        case receiving
    }

    public init(
        policy: DataFreshnessPolicy = .telemetry, sessionMemory: Int = 16,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now }
    ) {
        self.policy = policy
        self.sessionMemory = sessionMemory
        self.now = now
    }

    @discardableResult
    public func ingest(_ snapshot: BridgeTelemetrySnapshot) -> BridgeTelemetryIngest {
        lock.withLock {
            var sessionChanged = false
            if let previous = last, snapshot.sessionID != previous.sessionID {
                if earlierSessions.contains(snapshot.sessionID) { return .droppedOutOfOrder }
                earlierSessions.append(previous.sessionID)
                while earlierSessions.count > sessionMemory { earlierSessions.removeFirst() }
                sessionChanged = true
            } else if last != nil, snapshot.seq <= lastSeq {
                // After a reconnect the bridge may have restarted, so a full snapshot we asked for sets a new baseline.
                if !(needsFull && snapshot.full) { return .droppedOutOfOrder }
            }
            last = snapshot
            lastSeq = snapshot.seq
            receivedAt = now()
            link = .receiving
            if snapshot.full { needsFull = false }
            if sessionChanged || snapshot.event != nil { trailEpoch += 1 }
            return .accepted
        }
    }

    /// The link to the bridge dropped. The display is `bridgeUnreachable` until the link is restored.
    public func transportLost() {
        lock.withLock { link = .down }
    }

    /// The link is up. The next snapshot is expected to be a full one. Until it arrives, `display` is `nil`: the bridge is
    /// reachable, and an earlier snapshot says nothing about the simulator now.
    public func transportRestored() {
        lock.withLock {
            needsFull = true
            if link == .down { link = .awaiting }
        }
    }

    public func appForegrounded() {
        lock.withLock { needsFull = true }
    }

    public func view() -> BridgeTelemetryView {
        lock.withLock {
            let reading = receivedAt.map { Self.reading(since: $0, now: now(), policy: policy) }
            switch link {
            case .down:
                return BridgeTelemetryView(
                    display: .bridgeUnreachable, reading: reading, hidden: true, position: nil, snapshot: last,
                    trailEpoch: trailEpoch, needsFullSnapshot: needsFull)
            case .awaiting:
                return BridgeTelemetryView(
                    display: nil, reading: reading, hidden: true, position: nil, snapshot: last,
                    trailEpoch: trailEpoch, needsFullSnapshot: needsFull)
            case .receiving:
                break
            }
            guard let snapshot = last, let reading else {
                // Unreachable: a snapshot is always accepted before the link is `receiving`.
                return BridgeTelemetryView(
                    display: nil, reading: nil, hidden: true, position: nil, snapshot: last, trailEpoch: trailEpoch,
                    needsFullSnapshot: needsFull)
            }
            if snapshot.state == .disconnected {
                return BridgeTelemetryView(
                    display: .disconnected, reading: reading, hidden: true, position: nil, snapshot: snapshot,
                    trailEpoch: trailEpoch, needsFullSnapshot: needsFull)
            }
            switch reading.state {
            case .fresh:
                return BridgeTelemetryView(
                    display: snapshot.state == .paused ? .paused : .live, reading: reading, hidden: false,
                    position: snapshot.position, snapshot: snapshot, trailEpoch: trailEpoch,
                    needsFullSnapshot: needsFull)
            case .stale, .expired:
                let hidden = reading.state == .expired
                return BridgeTelemetryView(
                    display: .stale(ageSeconds: reading.ageSeconds ?? 0), reading: reading, hidden: hidden,
                    position: hidden ? nil : snapshot.position, snapshot: snapshot, trailEpoch: trailEpoch,
                    needsFullSnapshot: needsFull)
            }
        }
    }

    private static func reading(
        since received: ContinuousClock.Instant, now: ContinuousClock.Instant, policy: DataFreshnessPolicy
    ) -> DataFreshnessReading {
        let age = received.duration(to: now)
        let milliseconds = Double(age.components.seconds) * 1000 + Double(age.components.attoseconds) / 1e15
        return DataFreshnessReading(ageMs: milliseconds, policy: policy)
    }
}
