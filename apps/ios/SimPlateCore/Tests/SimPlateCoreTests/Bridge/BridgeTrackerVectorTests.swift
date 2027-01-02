import Foundation
import Testing

@testable import SimPlateCore

/// The shared tracker vectors in `contracts/testdata/freshness/tracker-vectors.synthetic.json`. SimBridge's `FreshnessTracker`
/// runs the same file, so both trackers agree on which state each link and snapshot history is.
struct TrackerVectors: Decodable {
    struct Step: Decodable {
        let action: String?
        let ms: Int?
        let session: String?
        let seq: Int64?
        let state: String?
        let full: Bool?
        let event: String?
        let result: String?
        let expect: Expected?

        enum CodingKeys: String, CodingKey {
            case action = "do"
            case ms, session, seq, state, full, event, result, expect
        }
    }

    struct Expected: Decodable {
        let display: String
        let hidden: Bool
        let hasPosition: Bool
        let ageMs: Int?
        let needsFullSnapshot: Bool
        let trailEpoch: Int
        let ageSeconds: Int?
    }

    struct Sequence: Decodable, CustomTestStringConvertible {
        let id: String
        let steps: [Step]
        var testDescription: String { id }
    }

    let sequences: [Sequence]

    static let shared = DomainVectors.load(TrackerVectors.self, "testdata/freshness/tracker-vectors.synthetic.json")
}

/// The vector name of what a reader shows.
private func name(of view: BridgeTelemetryView) -> String {
    switch view.display {
    case nil: "awaiting_snapshot"
    case .live?: "live"
    case .paused?: "paused"
    case .stale?: "stale"
    case .disconnected?: "simulator_disconnected"
    case .bridgeUnreachable?: "bridge_unreachable"
    }
}

@Suite("Bridge telemetry tracker (shared vectors)")
struct BridgeTrackerVectorTests {
    @Test("sequence", arguments: TrackerVectors.shared.sequences)
    func sequence(_ sequence: TrackerVectors.Sequence) throws {
        let (tracker, clock) = BridgeTelemetryTrackerTests.make()
        for (index, step) in sequence.steps.enumerated() {
            let location = "\(sequence.id) step \(index + 1)"
            switch step.action {
            case "advance":
                let milliseconds = try #require(step.ms)
                clock.advance(.milliseconds(milliseconds))
            case "transportRestored": tracker.transportRestored()
            case "transportLost": tracker.transportLost()
            case "foreground": tracker.appForegrounded()
            case "ingest":
                let stateName = try #require(step.state)
                let state = try #require(BridgeTelemetrySnapshot.State(rawValue: stateName))
                let event = step.event.flatMap(BridgeTelemetrySnapshot.Event.init(rawValue:))
                let session = try #require(step.session)
                let seq = try #require(step.seq)
                let outcome = tracker.ingest(
                    BridgeTelemetryTrackerTests.snapshot(
                        session: session, seq: seq, state: state, event: event, full: step.full ?? false))
                #expect(
                    (outcome == .accepted ? "accepted" : "dropped_out_of_order") == step.result, "\(location)")
            case nil:
                let expected = try #require(step.expect)
                let view = tracker.view()
                #expect(name(of: view) == expected.display, "\(location)")
                #expect(view.hidden == expected.hidden, "\(location)")
                #expect((view.position != nil) == expected.hasPosition, "\(location)")
                #expect(view.reading?.ageMs == expected.ageMs, "\(location)")
                #expect(view.needsFullSnapshot == expected.needsFullSnapshot, "\(location)")
                #expect(view.trailEpoch == expected.trailEpoch, "\(location)")
                if let seconds = expected.ageSeconds {
                    #expect(view.display == .stale(ageSeconds: seconds), "\(location)")
                }
            default:
                Issue.record("unknown action in \(location)")
            }
        }
    }

    @Test("the file holds every state the readers distinguish")
    func coversEveryState() {
        let named = Set(
            TrackerVectors.shared.sequences.flatMap(\.steps).compactMap(\.expect).map(\.display))
        #expect(
            named == [
                "live", "paused", "stale", "simulator_disconnected", "bridge_unreachable", "awaiting_snapshot",
            ])
    }
}
