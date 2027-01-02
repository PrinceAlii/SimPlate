import Foundation
import SimPlateCore
import Testing

@testable import SimPlate

@Suite("SimBridge copy")
struct BridgeTextTests {
    @Test("every fixed string passes the copy lint", arguments: BridgeText.allFixed)
    func fixedStrings(_ text: String) {
        #expect(CopyLint.lint(text, kind: text.hasSuffix(".") ? .message : .label) == [], "\(text)")
    }

    @Test("values are formatted with their units")
    func values() {
        #expect(BridgeText.latitude(-33.9461) == "33.9461° S")
        #expect(BridgeText.latitude(12.5) == "12.5000° N")
        #expect(BridgeText.longitude(151.1772) == "151.1772° E")
        #expect(BridgeText.longitude(-0.1) == "0.1000° W")
        #expect(BridgeText.bearing(340.2) == "340° true")
        #expect(BridgeText.bearing(359.6) == "0° true")
        #expect(BridgeText.speed(120.4) == "120 kt")
        #expect(BridgeText.verticalSpeed(-500) == "-500 fpm")
        #expect(BridgeText.markerLabel(heading: nil) == "Aircraft position")
        #expect(BridgeText.markerLabel(heading: 340) == "Aircraft position, heading 340 degrees true")
        for text in [BridgeText.markerLabel(heading: 90), BridgeText.age(seconds: 8)] {
            #expect(CopyLint.lint(text, kind: .message) == [], "\(text)")
        }
    }
}

@Suite("SimBridge connection")
@MainActor
struct BridgeConnectionTests {
    private func tracker(_ build: (BridgeTelemetryTracker) -> Void) -> BridgeTelemetryView {
        let tracker = BridgeTelemetryTracker()
        build(tracker)
        return tracker.view()
    }

    private func snapshot(seq: Int64, state: BridgeTelemetrySnapshot.State = .live) -> BridgeTelemetrySnapshot {
        let live = """
            ,"simTime":"2026-12-30T01:00:00Z","position":{"lat":-33.9,"lon":151.1,"headingDegTrue":340}
            """
        let json = """
            {"schemaVersion":"1.0","sessionId":"sess_0001","seq":\(seq),"bridgeTime":"2026-12-30T10:00:00Z",\
            "simulator":"msfs2024","state":"\(state.rawValue)","full":true\(state == .disconnected ? "" : live)}
            """
        do { return try BridgeTelemetrySnapshot.decode(Data(json.utf8)) } catch { fatalError("\(error)") }
    }

    private func readout(
        _ view: BridgeTelemetryView, phase: BridgeConnectionModel.Phase = .paired,
        issue: BridgeConnectionModel.Issue? = nil, lost: Bool = false
    ) -> BridgeReadoutState {
        BridgeConnectionModel.readout(phase: phase, issue: issue, telemetry: view, linkWasLost: lost)
    }

    @Test("the readout says what the connection knows and keeps the four states apart")
    func readouts() {
        let idle = tracker { _ in }
        #expect(readout(idle, phase: .unpaired).text == "Not paired")
        #expect(readout(idle, phase: .pairing(.contacting)).text == "Pairing")
        #expect(readout(idle, lost: false).text == "Connecting", "the first attempt has not failed")
        #expect(readout(idle, lost: true).text == "SimBridge is unreachable")
        #expect(readout(idle, issue: .revoked).text == "Pairing needed")

        let awaiting = tracker { $0.transportRestored() }
        #expect(readout(awaiting).text == "Connected, waiting for data")
        #expect(readout(awaiting, lost: true).text == "Connected, waiting for data")

        let live = tracker { $0.ingest(snapshot(seq: 1)) }
        #expect(readout(live) == BridgeReadoutState(text: "Live", tone: .live))
        let paused = tracker { $0.ingest(snapshot(seq: 1, state: .paused)) }
        #expect(readout(paused) == BridgeReadoutState(text: "Simulator paused", tone: .caution))
        let simulator = tracker { $0.ingest(snapshot(seq: 1, state: .disconnected)) }
        #expect(readout(simulator) == BridgeReadoutState(text: "Simulator disconnected", tone: .problem))
        let lostLink = tracker {
            $0.ingest(snapshot(seq: 1))
            $0.transportLost()
        }
        #expect(readout(lostLink, lost: true) == BridgeReadoutState(text: "SimBridge is unreachable", tone: .problem))
    }

    private func problem(code: String, address: String) -> BridgeConnectionModel.ManualInputProblem? {
        if case .failure(let problem) = BridgeConnectionModel.manualRequest(
            code: code, address: address, deviceName: "iPad")
        {
            return problem
        }
        return nil
    }

    @Test("a manual code needs the computer's address, and the bridge's port is the default")
    func manualInput() throws {
        let valid = BridgeConnectionModel.manualRequest(code: "abcd-2345", address: "192.168.1.20", deviceName: "iPad")
        let request = try valid.get()
        #expect(request.endpoint == URL(string: "https://192.168.1.20:47651"))
        guard case .manualCode(let code) = request.method else {
            Issue.record("expected a manual code")
            return
        }
        #expect(code.canonical == "ABCD2345")

        let typedPort = try BridgeConnectionModel.manualRequest(
            code: "ABCD2345", address: "10.0.0.5:5000", deviceName: "iPad"
        ).get()
        #expect(typedPort.endpoint == URL(string: "https://10.0.0.5:5000"))

        #expect(
            problem(code: "ABCD2345", address: "") == .address)
        #expect(
            problem(code: "ABCD2345", address: "http://10.0.0.5") == .address)
        #expect(
            problem(code: "ABC", address: "10.0.0.5") == .code)
        #expect(
            problem(code: "ABCD0OIL", address: "10.0.0.5") == .code, "the alphabet has no 0, O, I or L")
    }

    @Test("the approval digits read in two groups")
    func digits() {
        #expect(BridgeConnectionModel.grouped("482913") == "482 913")
        #expect(BridgeConnectionModel.grouped("4829") == "4829")
    }

    @Test("a scanned code that is not an invite starts nothing")
    func notAnInvite() {
        let model = BridgeConnectionModel(store: InMemoryBridgeCredentialStore(), deviceName: "iPad")
        #expect(!model.pair(scanned: "https://example.com"))
        #expect(!model.pair(scanned: #"{"kind":"invite"}"#))
        #expect(model.phase == .unpaired)
    }

    @Test("a saved pairing is loaded at start, and unpairing removes it from the store")
    func storedPairing() throws {
        let store = InMemoryBridgeCredentialStore()
        let record = BridgeCredentialRecord(
            bridgeFingerprint: String(repeating: "a", count: 64), endpoint: URL(string: "https://127.0.0.1:9")!,
            deviceID: "dev", credential: "dev.secret", deviceName: "iPad", approvedAt: "2026-12-30T10:00:00Z",
            remoteAccess: false, devicePrivateKey: Data(repeating: 1, count: 32))
        try store.save(record)
        let model = BridgeConnectionModel(store: store, deviceName: "iPad")
        model.start()
        #expect(model.phase == .paired)
        #expect(model.record?.bridgeFingerprint == record.bridgeFingerprint)
        model.unpair()
        #expect(model.phase == .unpaired)
        #expect(try store.loadAll().isEmpty)
        #expect(model.readout.text == "Not paired")
    }

    private final class Clock: @unchecked Sendable {
        private let start = ContinuousClock.now
        private let lock = NSLock()
        private var elapsed = Duration.zero
        func now() -> ContinuousClock.Instant { lock.withLock { start.advanced(by: elapsed) } }
        func advance(_ amount: Duration) { lock.withLock { elapsed += amount } }
    }

    @Test("a reading that differs only inside the second does not republish")
    func coarseChange() {
        let clock = Clock()
        let tracker = BridgeTelemetryTracker(now: { clock.now() })
        tracker.ingest(snapshot(seq: 1))
        clock.advance(.milliseconds(100))
        let first = tracker.view()
        clock.advance(.milliseconds(300))
        #expect(!BridgeConnectionModel.differs(first, tracker.view()))
        clock.advance(.milliseconds(700))
        #expect(BridgeConnectionModel.differs(first, tracker.view()), "the whole second moved")
        tracker.ingest(snapshot(seq: 2))
        #expect(BridgeConnectionModel.differs(first, tracker.view()), "a new snapshot is a change")
    }
}
