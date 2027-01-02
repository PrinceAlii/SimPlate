import CryptoKit
import Foundation
import Testing

@testable import SimPlateCore

/// Collects what a telemetry client reports, so a test can wait for it.
final class TelemetryEvents: @unchecked Sendable {
    private let lock = NSLock()
    private var events: [BridgeTelemetryEvent] = []
    private var ended = false
    private var task: Task<Void, Never>?

    init(_ stream: AsyncStream<BridgeTelemetryEvent>) {
        task = Task { [weak self] in
            for await event in stream { self?.lock.withLock { self?.events.append(event) } }
            self?.lock.withLock { self?.ended = true }
        }
    }

    deinit { task?.cancel() }

    var all: [BridgeTelemetryEvent] { lock.withLock { events } }
    var streamEnded: Bool { lock.withLock { ended } }

    var snapshots: [BridgeTelemetrySnapshot] {
        all.compactMap { if case .snapshot(let snapshot) = $0 { snapshot } else { nil } }
    }

    func wait(
        _ what: String, timeout: Duration = .seconds(20), until condition: @Sendable ([BridgeTelemetryEvent]) -> Bool
    ) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeout)
        while clock.now < deadline {
            if condition(all) { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw HostError.timeout(what, "events: \(all.map { String(describing: $0).prefix(60) })")
    }
}

/// Temporary folders for one host, and the files it shares.
struct HostFixture {
    let root: URL
    let data: URL
    let pairingFile: URL
    let charts: URL
    let port: Int

    static let approachBytes: Data = {
        var generator = SystemRandomNumberGenerator()
        return Data("%PDF-1.7\n".utf8) + Data((0..<300_000).map { _ in UInt8.random(in: 0...255, using: &generator) })
    }()

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(
            "simplate-bridge-test-" + UUID().uuidString)
        data = root.appendingPathComponent("data")
        pairingFile = root.appendingPathComponent("pairing.json")
        charts = root.appendingPathComponent("Charts")
        try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(
            at: charts.appendingPathComponent("sub"), withIntermediateDirectories: true)
        try Self.approachBytes.write(to: charts.appendingPathComponent("approach.pdf"))
        try Data("%PDF-1.7\nsecond".utf8).write(to: charts.appendingPathComponent("sub/Näme with space #1.pdf"))
        port = try BridgeHostProcess.freePort()
    }

    func remove() { try? FileManager.default.removeItem(at: root) }
}

/// Stops every host a test started, including when the test fails.
final class HostHolder: @unchecked Sendable {
    private let lock = NSLock()
    private var hosts: [BridgeHostProcess] = []

    func start(
        _ toolchain: DotNetToolchain, _ fixture: HostFixture, developerControl: Bool = true
    ) async throws -> BridgeHostProcess {
        let host = try await BridgeHostProcess.start(
            toolchain, port: fixture.port, dataDirectory: fixture.data, pairingFile: fixture.pairingFile,
            chartFolder: fixture.charts, developerControl: developerControl)
        lock.withLock { hosts.append(host) }
        return host
    }

    func stopAll() async {
        let running = lock.withLock { hosts }
        for host in running { await host.stop() }
    }
}

func withHosts<T: Sendable>(_ body: (HostHolder) async throws -> T) async throws -> T {
    let holder = HostHolder()
    do {
        let result = try await body(holder)
        await holder.stopAll()
        return result
    } catch {
        await holder.stopAll()
        throw error
    }
}

/// Pairs a device the way a pilot does: the bridge shows a string, the device shows a string, the pilot enters what the device shows.
private func pair(
    host: BridgeHostProcess, method: BridgePairingRequest.Method, endpoint: URL? = nil, name: String
) async throws -> BridgeCredentialRecord {
    let attempt = try await BridgePairing.begin(
        BridgePairingRequest(method: method, endpoint: endpoint, deviceName: name))
    let shown = LockedBox<String?>(nil)
    let task = Task {
        try await attempt.awaitCredential(pollInterval: .milliseconds(400)) { shown.value = $0 }
    }
    let bridgeString = try await host.waitForPending(attempt.requestID)
    try await waitUntil("the device shows its string") { shown.value != nil }
    let deviceString = try #require(shown.value)
    #expect(deviceString == bridgeString, "both screens must show the same six digits")
    #expect((try await host.approve(attempt.requestID, authenticationString: deviceString)).ok)
    return try await task.value
}

final class LockedBox<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: T

    init(_ value: T) { stored = value }

    var value: T {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}

func waitUntil(_ what: String, timeout: Duration = .seconds(20), _ condition: @Sendable () -> Bool) async throws {
    let clock = ContinuousClock()
    let deadline = clock.now.advanced(by: timeout)
    while clock.now < deadline {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(20))
    }
    throw HostError.timeout(what, "")
}

private func sha256(_ data: Data) -> String { BridgeEncoding.sha256Hex(data) }

/// The client against the real host: `SimPlate.Host` from apps/simbridge, started as a process on loopback with the fake
/// adapter, a real certificate and real TLS. Skipped when there is no .NET SDK that `apps/simbridge/global.json` accepts.
/// The first run builds the host, which takes a little longer.
@Suite(
    "SimBridge client against the real host", .serialized,
    .enabled(if: DotNetToolchain.locate() != nil, "no .NET SDK for apps/simbridge on this machine"))
struct BridgeHostIntegrationTests {
    static func toolchain() throws -> DotNetToolchain { try #require(DotNetToolchain.locate()) }

    @Test("QR pairing, approval, telemetry, files, reconnect and revocation")
    func lifecycle() async throws {
        let toolchain = try Self.toolchain()
        let fixture = try HostFixture()
        defer { fixture.remove() }

        try await withHosts { holder in
            let host = try await holder.start(toolchain, fixture)

            // The invite the host puts in the QR code.
            let (qr, manualCode) = try await host.createInvite()
            let invite = try BridgeInvite.parse(qr)
            #expect(invite.bridgeFingerprint == host.fingerprint)
            #expect(invite.endpoint == host.endpoint)
            #expect(BridgeManualCode(manualCode) != nil)

            // Pair. Both screens show the same string, and a wrong string is refused.
            let attempt = try await BridgePairing.begin(
                BridgePairingRequest(method: .invite(invite), deviceName: "Test iPad"))
            #expect(attempt.bridgeFingerprint == host.fingerprint)
            let shown = LockedBox<String?>(nil)
            let pairing = Task {
                try await attempt.awaitCredential(pollInterval: .milliseconds(400)) { shown.value = $0 }
            }
            let bridgeString = try await host.waitForPending(attempt.requestID)
            try await waitUntil("the device shows its string") { shown.value != nil }
            let deviceString = try #require(shown.value)
            #expect(deviceString == bridgeString)
            let wrong = deviceString == "000000" ? "111111" : "000000"
            #expect(
                try await host.approve(attempt.requestID, authenticationString: wrong)
                    == .init(ok: false, code: "device_not_approved"))
            #expect(
                try await host.pending()[attempt.requestID] == bridgeString,
                "a refused approval leaves the request pending")
            #expect(try await host.approve(attempt.requestID, authenticationString: deviceString).ok)
            let record = try await pairing.value
            #expect(record.bridgeFingerprint == host.fingerprint)
            #expect(record.endpoint == host.endpoint)
            #expect(record.deviceName == "Test iPad")
            #expect(record.credential.hasPrefix(record.deviceID + "."))
            #expect(!record.remoteAccess)
            let store = InMemoryBridgeCredentialStore()
            try store.save(record)
            #expect(try store.load(bridgeFingerprint: host.fingerprint) == record)

            // The invite is spent.
            do {
                _ = try await BridgePairing.begin(
                    BridgePairingRequest(method: .invite(invite), deviceName: "Second iPad"))
                Issue.record("a used invite was redeemed")
            } catch let error as BridgeClientError {
                guard case .bridge(let wire) = error else { throw error }
                #expect((wire.code, wire.remedy, wire.httpStatus) == ("invite_used", "pair_again", 409))
                #expect(error.errorCode == .inviteUsed)
            }

            // Waiting for a pilot who does not answer ends with a timeout, and a cancelled wait ends with cancellation.
            let second = try await host.createInvite()
            let idle = try await BridgePairing.begin(
                BridgePairingRequest(method: .invite(try BridgeInvite.parse(second.qr)), deviceName: "Idle iPad"))
            await #expect(throws: BridgeClientError.approvalTimedOut) {
                try await idle.awaitCredential(pollInterval: .milliseconds(200), timeout: .seconds(1))
            }
            let third = try await host.createInvite()
            let cancelled = try await BridgePairing.begin(
                BridgePairingRequest(method: .invite(try BridgeInvite.parse(third.qr)), deviceName: "Cancelled iPad"))
            let waiting = Task { try await cancelled.awaitCredential(pollInterval: .milliseconds(200)) }
            try await Task.sleep(for: .milliseconds(600))
            waiting.cancel()
            await #expect(throws: CancellationError.self) { try await waiting.value }

            // Telemetry from the fake adapter.
            let tracker = BridgeTelemetryTracker()
            let client = BridgeTelemetryClient(
                record: record, tracker: tracker,
                policy: BridgeReconnectPolicy(initialDelay: .milliseconds(200), maximumDelay: .seconds(1), jitter: 0))
            let events = TelemetryEvents(client.events)
            await client.start()
            try await events.wait("three snapshots") {
                $0.count(where: { if case .snapshot = $0 { true } else { false } }) >= 3
            }
            let first = try #require(events.snapshots.first)
            #expect(first.full, "the first snapshot on a connection is a full one")
            #expect(first.simulator == .msfs2024)
            #expect(first.state == .live)
            #expect(abs((first.position?.lat ?? 0) - -33.9461) < 0.1)
            let sequence = events.snapshots.map(\.seq)
            #expect(zip(sequence, sequence.dropFirst()).allSatisfy { $0 < $1 }, "\(sequence)")
            #expect(Set(events.snapshots.map(\.sessionID)).count == 1)
            #expect(events.all.contains(.connected))
            var view = tracker.view()
            #expect(view.display == .live)
            #expect(AuthoredMessages.text(for: view.display!) == "Live")
            #expect(!view.hidden && view.position != nil)
            #expect(view.reading?.state == .fresh)
            let epochBefore = view.trailEpoch

            // A full snapshot on request.
            let before = events.snapshots.count
            await client.requestFull()
            try await events.wait("a requested full snapshot") { _ in
                events.snapshots.dropFirst(before).contains { $0.full }
            }

            // Charts: list, download with the hash the pilot knows, refuse a wrong hash, and never touch the destination.
            let files = BridgeFileClient(record: record)
            let folders = try await files.folders()
            #expect(folders.map(\.name) == ["Charts"])
            let folder = try #require(folders.first)
            let entries = try await files.entries(folderID: folder.id)
            #expect(
                entries.contains {
                    $0.name == "approach.pdf" && !$0.isDirectory && $0.length == Int64(HostFixture.approachBytes.count)
                })
            #expect(entries.contains { $0.name == "sub" && $0.isDirectory && $0.length == nil })
            let nested = try await files.entries(folderID: folder.id, path: "sub")
            #expect(nested.map(\.name) == ["Näme with space #1.pdf"])

            let expected = sha256(HostFixture.approachBytes)
            let destination = fixture.root.appendingPathComponent("Downloads/approach.pdf")
            let downloaded = try await files.download(
                folderID: folder.id, path: "approach.pdf", expectedSHA256: expected.uppercased(),
                expectedLength: Int64(HostFixture.approachBytes.count), to: destination)
            #expect(downloaded.sha256 == expected)
            #expect(downloaded.length == Int64(HostFixture.approachBytes.count))
            #expect(try Data(contentsOf: destination) == HostFixture.approachBytes)

            try Data("earlier copy".utf8).write(to: destination)
            do {
                _ = try await files.download(
                    folderID: folder.id, path: "approach.pdf", expectedSHA256: String(repeating: "0", count: 64),
                    to: destination)
                Issue.record("a file with the wrong hash was accepted")
            } catch let error as BridgeClientError {
                #expect(error == .hashMismatch(expected: String(repeating: "0", count: 64), actual: expected))
                #expect(error.errorCode == .assetHashMismatch)
            }
            #expect(
                try Data(contentsOf: destination) == Data("earlier copy".utf8),
                "a rejected download leaves the destination as it was")
            let leftovers = try FileManager.default.contentsOfDirectory(
                atPath: destination.deletingLastPathComponent().path)
            #expect(leftovers == ["approach.pdf"])

            let renamed = fixture.root.appendingPathComponent("Downloads/nested.pdf")
            let nestedFile = try await files.download(
                folderID: folder.id, path: "sub/Näme with space #1.pdf", to: renamed)
            #expect(nestedFile.sha256 == sha256(Data("%PDF-1.7\nsecond".utf8)))

            do {
                _ = try await files.download(folderID: folder.id, path: "missing.pdf", to: renamed)
            } catch let error as BridgeClientError {
                guard case .bridge(let wire) = error else { throw error }
                #expect((wire.code, wire.httpStatus) == ("asset_missing", 404))
            }
            await #expect(throws: BridgeClientError.invalidArgument("path")) {
                try await files.download(folderID: folder.id, path: "../secret.pdf", to: renamed)
            }
            files.close()

            // The host stops: the client reports the loss, shows an unreachable bridge, and reconnects when it is back.
            let connectedBefore = events.all.count { $0 == .connected }
            await host.stop()
            try await events.wait("the loss of the connection") {
                $0.contains { if case .connectionLost = $0 { true } else { false } }
            }
            try await waitUntil("an unreachable bridge") { tracker.view().display == .bridgeUnreachable }
            #expect(tracker.view().hidden)

            let restarted = try await holder.start(toolchain, fixture)
            #expect(restarted.fingerprint == host.fingerprint, "the certificate is never replaced")
            try await events.wait("a second connection") { $0.count { $0 == .connected } > connectedBefore }
            let snapshotsBefore = events.snapshots.count
            try await events.wait("snapshots from the restarted host") { _ in
                events.snapshots.count >= snapshotsBefore + 2
            }
            view = tracker.view()
            #expect(view.display == .live)
            #expect(view.trailEpoch > epochBefore, "the restarted adapter is a new session, so the trail resets")
            #expect(events.snapshots.last?.sessionID != first.sessionID)

            // Revocation closes the socket with 4001 and the client stops for good.
            #expect(try await restarted.revoke(record.deviceID).ok)
            try await events.wait("revocation") { $0.contains(.revoked) }
            try await waitUntil("the event stream to end") { events.streamEnded }
            #expect(events.all.last == .revoked)
            // The close code 4001 ended the client. It was not a lost connection followed by a refused reconnect.
            let lastConnected = try #require(events.all.lastIndex(of: .connected))
            #expect(!events.all[lastConnected...].contains { if case .connectionLost = $0 { true } else { false } })
            #expect(tracker.view().display == .bridgeUnreachable)
            #expect(try await restarted.revoke("no-such-device") == .init(ok: false, code: nil))

            // A revoked device is refused everywhere: chart requests, and a new telemetry connection (a 403 on the upgrade).
            let revokedFiles = BridgeFileClient(record: record)
            do {
                _ = try await revokedFiles.folders()
                Issue.record("a revoked device listed folders")
            } catch let error as BridgeClientError {
                guard case .bridge(let wire) = error else { throw error }
                #expect((wire.code, wire.remedy, wire.httpStatus) == ("device_revoked", "pair_again", 403))
                #expect(error.errorCode == .deviceRevoked)
            }
            revokedFiles.close()
            let again = BridgeTelemetryClient(
                record: record, policy: BridgeReconnectPolicy(initialDelay: .milliseconds(100)))
            let againEvents = TelemetryEvents(again.events)
            await again.start()
            try await againEvents.wait("a revoked device on a new connection") { $0.contains(.revoked) }
            #expect(!againEvents.all.contains(.connected))
        }
    }

    @Test("a pinned certificate that does not match stops the connection before any request is sent")
    func pinMismatch() async throws {
        let toolchain = try Self.toolchain()
        let fixture = try HostFixture()
        defer { fixture.remove() }

        try await withHosts { holder in
            let host = try await holder.start(toolchain, fixture)
            let (qr, manualCode) = try await host.createInvite()
            let invite = try BridgeInvite.parse(qr)

            // An invite that names another certificate: the handshake is refused, so the invite is not spent.
            var forged = invite
            forged = BridgeInvite(
                inviteID: invite.inviteID, nonce: invite.nonce, expiresAtMilliseconds: invite.expiresAtMilliseconds,
                bridgeFingerprint: String(repeating: "0", count: 64), endpoint: invite.endpoint)
            await #expect(throws: BridgeClientError.certificateMismatch) {
                try await BridgePairing.begin(BridgePairingRequest(method: .invite(forged), deviceName: "iPad"))
            }
            #expect(BridgeClientError.certificateMismatch.errorCode == .bridgeCertificateMismatch)
            #expect(BridgeClientError.certificateMismatch.remedy == .repairPairing)

            // The same invite, by manual code with no fingerprint to start from, still works and pins what it meets.
            let code = try #require(BridgeManualCode(manualCode.lowercased()))
            let record = try await pair(
                host: host, method: .manualCode(code), endpoint: host.endpoint, name: "Manual iPad")
            #expect(record.bridgeFingerprint == host.fingerprint)

            // Every later connection is pinned to it.
            var tampered = record
            tampered.bridgeFingerprint = String(repeating: "f", count: 64)
            let files = BridgeFileClient(record: tampered)
            await #expect(throws: BridgeClientError.certificateMismatch) { try await files.folders() }
            files.close()
            let client = BridgeTelemetryClient(record: tampered)
            let events = TelemetryEvents(client.events)
            await client.start()
            try await events.wait("a certificate mismatch") { $0.contains(.certificateMismatch) }
            try await waitUntil("the event stream to end") { events.streamEnded }
            #expect(!events.all.contains(.connected))
            #expect(client.tracker.view().display == .bridgeUnreachable)

            // A manual code that was used, and one that was never issued.
            await #expect(throws: BridgeClientError.self) {
                try await BridgePairing.begin(
                    BridgePairingRequest(method: .manualCode(code), endpoint: host.endpoint, deviceName: "Again"))
            }
            let unknown = try #require(BridgeManualCode("ZZZZ-ZZZZ"))
            do {
                _ = try await BridgePairing.begin(
                    BridgePairingRequest(method: .manualCode(unknown), endpoint: host.endpoint, deviceName: "Nobody"))
                Issue.record("an unknown code was redeemed")
            } catch let error as BridgeClientError {
                guard case .bridge(let wire) = error else { throw error }
                #expect((wire.code, wire.httpStatus) == ("invite_expired", 410))
            }
        }
    }

    @Test("a denied request ends the wait with a bridge error")
    func denied() async throws {
        let toolchain = try Self.toolchain()
        let fixture = try HostFixture()
        defer { fixture.remove() }

        try await withHosts { holder in
            let host = try await holder.start(toolchain, fixture)
            let (qr, _) = try await host.createInvite()
            let attempt = try await BridgePairing.begin(
                BridgePairingRequest(method: .invite(try BridgeInvite.parse(qr)), deviceName: "Denied iPad"))
            let waiting = Task { try await attempt.awaitCredential(pollInterval: .milliseconds(300)) }
            _ = try await host.waitForPending(attempt.requestID)
            #expect(try await host.command(["command": "deny", "requestId": attempt.requestID]).ok)
            do {
                _ = try await waiting.value
                Issue.record("a denied device received a credential")
            } catch let error as BridgeClientError {
                guard case .bridge(let wire) = error else { throw error }
                #expect((wire.code, wire.remedy, wire.httpStatus) == ("device_not_approved", "pair_again", 403))
                #expect(error.errorCode == .deviceNotApproved)
            }
        }
    }

    @Test("the developer control is off unless asked for, and refused beside a LAN address")
    func developerControlIsOffByDefault() async throws {
        let toolchain = try Self.toolchain()
        let fixture = try HostFixture()
        defer { fixture.remove() }

        try await withHosts { holder in
            let host = try await holder.start(toolchain, fixture, developerControl: false)
            try host.send(["command": "invite"])
            try await Task.sleep(for: .seconds(1.5))
            #expect(host.output.take("developer_invite") == nil)
            #expect(host.output.take("developer_result") == nil)
            #expect(host.output.take("developer_control") == nil)
        }

        let refused = try await BridgeHostProcess.runToExit(
            toolchain, arguments: ["--adapter", "/usr/bin/true", "--developer-control", "--lan-address", "10.0.0.5"])
        #expect(refused.status == 2)
        #expect(refused.output.contains("usage_error"))
    }
}
