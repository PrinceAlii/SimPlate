import Foundation
import Testing

@testable import SimPlateCore

@Suite("Bridge telemetry freshness")
struct BridgeTelemetryTrackerTests {
    static func snapshot(
        session: String = "sess_0001", seq: Int64, state: BridgeTelemetrySnapshot.State = .live,
        event: BridgeTelemetrySnapshot.Event? = nil, full: Bool = false
    ) -> BridgeTelemetrySnapshot {
        BridgeTelemetrySnapshot(
            sessionID: session, seq: seq, bridgeTime: "2026-12-30T10:00:00Z",
            simTime: state == .disconnected ? nil : "2026-12-30T01:00:00Z", simulator: .msfs2024, state: state,
            event: event,
            full: full,
            position: state == .disconnected
                ? nil : BridgeTelemetrySnapshot.Position(lat: -33.9, lon: 151.1, headingDegTrue: 340))
    }

    static func make() -> (BridgeTelemetryTracker, BridgeTestClock) {
        let clock = BridgeTestClock()
        return (BridgeTelemetryTracker(now: { clock.now() }), clock)
    }

    @Test("nothing received reads as an unreachable bridge, hidden")
    func beforeFirstSnapshot() {
        let (tracker, _) = Self.make()
        let view = tracker.view()
        #expect(view.display == .bridgeUnreachable)
        #expect(view.hidden)
        #expect(view.reading == nil)
        #expect(view.position == nil)
    }

    @Test("a link that is up with no snapshot yet is not an unreachable bridge")
    func connectedBeforeFirstSnapshot() {
        let (tracker, clock) = Self.make()
        tracker.transportRestored()
        var view = tracker.view()
        #expect(view.display == nil)
        #expect(view.awaitingSnapshot)
        #expect(view.hidden && view.position == nil)
        #expect(view.reading == nil)
        #expect(view.needsFullSnapshot)
        clock.advance(.seconds(60))
        view = tracker.view()
        #expect(view.awaitingSnapshot, "silence before the first snapshot has no age, so it never reads as stale")
        tracker.ingest(Self.snapshot(seq: 0, full: true))
        #expect(tracker.view().display == .live)
    }

    @Test("waiting for the first snapshot, a disconnected simulator and an unreachable bridge stay three states")
    func threeStatesStayApart() {
        let (tracker, _) = Self.make()
        #expect(tracker.view().display == .bridgeUnreachable)
        tracker.transportRestored()
        #expect(tracker.view().awaitingSnapshot)
        tracker.ingest(Self.snapshot(seq: 0, state: .disconnected, full: true))
        #expect(tracker.view().display == .disconnected)
        tracker.transportLost()
        #expect(tracker.view().display == .bridgeUnreachable)
        tracker.transportRestored()
        #expect(tracker.view().awaitingSnapshot, "the simulator state before the drop says nothing about now")
    }

    @Test("after the link returns, an earlier snapshot is not shown while the new one is awaited")
    func reconnectHidesEarlierSnapshot() {
        let (tracker, clock) = Self.make()
        tracker.ingest(Self.snapshot(seq: 5))
        clock.advance(.milliseconds(500))
        tracker.transportLost()
        tracker.transportRestored()
        let view = tracker.view()
        #expect(view.awaitingSnapshot && view.hidden && view.position == nil)
        #expect(view.reading?.ageMs == 500)
    }

    @Test("a live snapshot is live and keeps its position")
    func live() {
        let (tracker, _) = Self.make()
        #expect(tracker.ingest(Self.snapshot(seq: 1)) == .accepted)
        let view = tracker.view()
        #expect(view.display == .live)
        #expect(!view.hidden)
        #expect(view.position?.lat == -33.9)
        #expect(view.reading?.state == .fresh)
    }

    @Test("a paused snapshot is paused")
    func paused() {
        let (tracker, _) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1, state: .paused))
        #expect(tracker.view().display == .paused)
    }

    @Test("a disconnected simulator is disconnected, hidden, and not a stale age")
    func simulatorDisconnected() {
        let (tracker, clock) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1, state: .disconnected))
        #expect(tracker.view().display == .disconnected)
        #expect(tracker.view().hidden)
        clock.advance(.seconds(30))
        #expect(tracker.view().display == .disconnected)
    }

    @Test("the age is measured from receipt: live under 2 s, stale from 2 s, hidden from 10 s")
    func ageBoundaries() {
        let (tracker, clock) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1))
        clock.advance(.milliseconds(1999))
        #expect(tracker.view().display == .live)
        clock.advance(.milliseconds(1))
        var view = tracker.view()
        #expect(view.display == .stale(ageSeconds: 2))
        #expect(!view.hidden && view.position != nil)
        clock.advance(.milliseconds(7999))
        view = tracker.view()
        #expect(view.display == .stale(ageSeconds: 9))
        #expect(!view.hidden)
        clock.advance(.milliseconds(1))
        view = tracker.view()
        #expect(view.display == .stale(ageSeconds: 10))
        #expect(view.hidden && view.position == nil)
    }

    @Test("a quiet paused simulator goes stale like any other silence")
    func pausedGoesStale() {
        let (tracker, clock) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1, state: .paused))
        clock.advance(.seconds(3))
        #expect(tracker.view().display == .stale(ageSeconds: 3))
    }

    @Test("the stale display words its measured age")
    func staleWording() {
        let (tracker, clock) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1))
        clock.advance(.seconds(8))
        #expect(AuthoredMessages.text(for: tracker.view().display!) == "Aircraft position is 8 seconds old")
    }

    @Test("a lost connection reads as unreachable until a snapshot arrives, and keeps the last age")
    func transportLoss() {
        let (tracker, clock) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1))
        tracker.transportLost()
        clock.advance(.seconds(1))
        var view = tracker.view()
        #expect(view.display == .bridgeUnreachable)
        #expect(view.hidden && view.position == nil)
        #expect(view.reading?.ageMs == 1000)
        tracker.ingest(Self.snapshot(seq: 2))
        view = tracker.view()
        #expect(view.display == .live)
    }

    @Test("a sequence number that does not increase is dropped and does not refresh the age")
    func outOfOrder() {
        let (tracker, clock) = Self.make()
        tracker.ingest(Self.snapshot(seq: 5))
        clock.advance(.seconds(1))
        #expect(tracker.ingest(Self.snapshot(seq: 5)) == .droppedOutOfOrder)
        #expect(tracker.ingest(Self.snapshot(seq: 4)) == .droppedOutOfOrder)
        #expect(tracker.view().reading?.ageMs == 1000)
    }

    @Test("a slew, a teleport and a session change each advance the trail epoch")
    func trailEpoch() {
        let (tracker, _) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1))
        #expect(tracker.view().trailEpoch == 0)
        tracker.ingest(Self.snapshot(seq: 2, event: .slew))
        #expect(tracker.view().trailEpoch == 1)
        tracker.ingest(Self.snapshot(seq: 3, event: .teleport))
        #expect(tracker.view().trailEpoch == 2)
        tracker.ingest(Self.snapshot(session: "sess_0002", seq: 0, event: .sessionChange, full: true))
        #expect(tracker.view().trailEpoch == 3)
        tracker.ingest(Self.snapshot(session: "sess_0002", seq: 1))
        #expect(tracker.view().trailEpoch == 3)
    }

    @Test("a late packet from an earlier session is dropped")
    func earlierSession() {
        let (tracker, _) = Self.make()
        tracker.ingest(Self.snapshot(session: "sess_0001", seq: 9))
        tracker.ingest(Self.snapshot(session: "sess_0002", seq: 0))
        #expect(tracker.ingest(Self.snapshot(session: "sess_0001", seq: 10)) == .droppedOutOfOrder)
        #expect(tracker.view().snapshot?.sessionID == "sess_0002")
    }

    @Test("after a reconnect a full snapshot sets a new baseline even when the bridge restarted its numbering")
    func fullAfterReconnect() {
        let (tracker, _) = Self.make()
        tracker.ingest(Self.snapshot(seq: 100))
        tracker.transportLost()
        tracker.transportRestored()
        #expect(tracker.view().needsFullSnapshot)
        #expect(tracker.ingest(Self.snapshot(seq: 3)) == .droppedOutOfOrder)
        #expect(tracker.ingest(Self.snapshot(seq: 3, full: true)) == .accepted)
        #expect(!tracker.view().needsFullSnapshot)
        #expect(tracker.ingest(Self.snapshot(seq: 4)) == .accepted)
    }

    @Test("returning to the foreground asks for a full snapshot")
    func foreground() {
        let (tracker, _) = Self.make()
        tracker.ingest(Self.snapshot(seq: 1))
        tracker.appForegrounded()
        #expect(tracker.view().needsFullSnapshot)
    }
}

@Suite("Bridge reconnect policy")
struct BridgeReconnectPolicyTests {
    @Test("the delay doubles from the first to the maximum, with no jitter at the middle of the range")
    func doubling() {
        let policy = BridgeReconnectPolicy(initialDelay: .seconds(1), maximumDelay: .seconds(30), jitter: 0.2)
        let seconds = (1...8).map { policy.delay(afterFailures: $0, randomUnit: 0.5) / .seconds(1) }
        #expect(seconds == [1, 2, 4, 8, 16, 30, 30, 30])
    }

    @Test("jitter spreads each delay by at most the configured fraction")
    func jitter() {
        let policy = BridgeReconnectPolicy(initialDelay: .seconds(10), maximumDelay: .seconds(60), jitter: 0.2)
        #expect(policy.delay(afterFailures: 1, randomUnit: 0) / .seconds(1) == 8)
        #expect(policy.delay(afterFailures: 1, randomUnit: 1) / .seconds(1) == 12)
        #expect(policy.delay(afterFailures: 1, randomUnit: 7) / .seconds(1) == 12)
    }

    @Test("a very large failure count does not overflow")
    func largeCounts() {
        let policy = BridgeReconnectPolicy.standard
        #expect(policy.delay(afterFailures: Int.max, randomUnit: 0.5) / .seconds(1) == 30)
        #expect(policy.delay(afterFailures: 0, randomUnit: 0.5) / .seconds(1) == 1)
    }
}
