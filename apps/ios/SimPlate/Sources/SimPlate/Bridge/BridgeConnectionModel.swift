import Foundation
import SimPlateCore
import SwiftUI
import UIKit

/// One line for the header and the telemetry strip.
struct BridgeReadoutState: Equatable {
    enum Tone: Equatable {
        /// Nothing is wrong and nothing is live: not paired, connecting, waiting for data.
        case neutral
        case live
        /// Paused or stale: the position is known but not current.
        case caution
        /// The bridge or the simulator cannot be reached, or pairing is no longer accepted.
        case problem
    }

    var text: String
    var tone: Tone
}

/// The app's connection to SimBridge: pairing, the credential in the Keychain, the telemetry link and what it last showed.
/// The pilot pairs once. After that the app reconnects on its own, and asks for a full snapshot when it returns to the
/// foreground.
@MainActor
final class BridgeConnectionModel: ObservableObject {
    enum Phase: Equatable {
        case unpaired
        case pairing(PairingStage)
        case paired
    }

    enum PairingStage: Equatable {
        case contacting
        /// SimBridge has the revealed value. The pilot compares these six digits with the ones SimBridge shows.
        case confirming(code: String)
    }

    /// Why a paired device can no longer connect. The link is not retried until the pilot pairs again.
    enum Issue: Equatable {
        case revoked
        case credentialRejected
        case certificateMismatch

        var errorCode: ErrorCode {
            switch self {
            case .revoked: .deviceRevoked
            case .credentialRejected: .deviceNotApproved
            case .certificateMismatch: .bridgeCertificateMismatch
            }
        }

        var remedy: Remedy {
            switch self {
            case .revoked, .credentialRejected: .pairAgain
            case .certificateMismatch: .repairPairing
            }
        }
    }

    enum ManualInputProblem: Error, Equatable {
        case address
        case code
    }

    @Published private(set) var phase = Phase.unpaired
    @Published private(set) var record: BridgeCredentialRecord?
    @Published private(set) var telemetry: BridgeTelemetryView
    @Published private(set) var issue: Issue?
    /// True from the first dropped or refused connection until a connection opens again. Before that the first attempt is
    /// still in progress, and the app says it is connecting rather than that SimBridge is unreachable.
    @Published private(set) var linkWasLost = false
    @Published private(set) var pairingError: BridgeClientError?
    @Published private(set) var saveFailed = false

    private let store: any BridgeCredentialStore
    private let deviceName: String
    private var tracker = BridgeTelemetryTracker()
    private var client: BridgeTelemetryClient?
    private var eventTask: Task<Void, Never>?
    private var tickTask: Task<Void, Never>?
    private var pairingTask: Task<Void, Never>?
    private var started = false

    init(
        store: any BridgeCredentialStore = KeychainBridgeCredentialStore(),
        deviceName: String? = nil
    ) {
        self.store = store
        self.deviceName = deviceName ?? UIDevice.current.name
        telemetry = BridgeTelemetryTracker().view()
    }

    // MARK: What the screens show

    var isPaired: Bool { phase == .paired }

    /// The one-line status. It never says more than the connection knows.
    var readout: BridgeReadoutState {
        Self.readout(phase: phase, issue: issue, telemetry: telemetry, linkWasLost: linkWasLost)
    }

    static func readout(phase: Phase, issue: Issue?, telemetry: BridgeTelemetryView, linkWasLost: Bool)
        -> BridgeReadoutState
    {
        switch phase {
        case .unpaired:
            return BridgeReadoutState(text: BridgeText.notPaired, tone: .neutral)
        case .pairing:
            return BridgeReadoutState(text: BridgeText.pairing, tone: .neutral)
        case .paired:
            break
        }
        if issue != nil { return BridgeReadoutState(text: BridgeText.pairingNeeded, tone: .problem) }
        guard let display = telemetry.display else {
            return BridgeReadoutState(text: BridgeText.awaitingData, tone: .neutral)
        }
        switch display {
        case .live:
            return BridgeReadoutState(text: AuthoredMessages.text(for: display), tone: .live)
        case .paused, .stale:
            return BridgeReadoutState(text: AuthoredMessages.text(for: display), tone: .caution)
        case .disconnected:
            return BridgeReadoutState(text: AuthoredMessages.text(for: display), tone: .problem)
        case .bridgeUnreachable:
            if !linkWasLost { return BridgeReadoutState(text: BridgeText.connecting, tone: .neutral) }
            return BridgeReadoutState(text: AuthoredMessages.text(for: display), tone: .problem)
        }
    }

    /// The pilot can ask for a new connection attempt now instead of waiting for the next retry.
    var canReconnect: Bool {
        isPaired && issue == nil && telemetry.display == .bridgeUnreachable && linkWasLost
    }

    // MARK: Lifecycle

    /// Reads the saved pairing and connects. Safe to call again.
    func start() {
        guard !started else { return }
        started = true
        do {
            guard let saved = try store.loadAll().first else { return }
            record = saved
            phase = .paired
            connect()
        } catch {
            saveFailed = true
        }
    }

    /// Call when the app becomes active. A paired device asks for a full snapshot, or connects again if nothing runs.
    func appBecameActive() {
        guard isPaired else { return }
        if let client {
            Task { await client.requestFull() }
        } else if issue == nil {
            connect()
        }
    }

    // MARK: Pairing

    /// Starts pairing from the text of a scanned QR code. Returns false, and starts nothing, when the text is not a
    /// SimBridge invite.
    @discardableResult
    func pair(scanned text: String) -> Bool {
        guard let invite = try? BridgeInvite.parse(text) else { return false }
        beginPairing(BridgePairingRequest(method: .invite(invite), endpoint: nil, deviceName: deviceName))
        return true
    }

    /// Reads what the pilot typed. A manual code carries no address, so both are needed.
    static func manualRequest(code: String, address: String, deviceName: String) -> Result<
        BridgePairingRequest, ManualInputProblem
    > {
        guard let endpoint = BridgeEndpoint.parse(address, defaultPort: BridgeEndpoint.defaultPort) else {
            return .failure(.address)
        }
        guard let manual = BridgeManualCode(code) else { return .failure(.code) }
        return .success(BridgePairingRequest(method: .manualCode(manual), endpoint: endpoint, deviceName: deviceName))
    }

    func pairManually(code: String, address: String) -> ManualInputProblem? {
        switch Self.manualRequest(code: code, address: address, deviceName: deviceName) {
        case .success(let request):
            beginPairing(request)
            return nil
        case .failure(let problem):
            return problem
        }
    }

    func cancelPairing() {
        pairingTask?.cancel()
        pairingTask = nil
        if case .pairing = phase { phase = .unpaired }
    }

    /// Clears the error shown after a failed pairing.
    func dismissPairingError() {
        pairingError = nil
        saveFailed = false
    }

    private func beginPairing(_ request: BridgePairingRequest) {
        guard phase == .unpaired else { return }
        pairingError = nil
        saveFailed = false
        phase = .pairing(.contacting)
        let confirm: @Sendable (String) -> Void = { [weak self] digits in
            Task { @MainActor in self?.showConfirmation(digits) }
        }
        pairingTask = Task { [weak self] in
            do {
                let attempt = try await BridgePairing.begin(request)
                let record = try await attempt.awaitCredential(authenticationStringHandler: confirm)
                try Task.checkCancellation()
                self?.finishPairing(with: record)
            } catch is CancellationError {
                return
            } catch let error as BridgeClientError {
                self?.failPairing(error)
            } catch {
                self?.failPairing(.internalFailure)
            }
        }
    }

    private func showConfirmation(_ digits: String) {
        guard case .pairing = phase else { return }
        phase = .pairing(.confirming(code: Self.grouped(digits)))
    }

    /// `482913` reads as `482 913`.
    static func grouped(_ digits: String) -> String {
        guard digits.count == 6 else { return digits }
        return "\(digits.prefix(3)) \(digits.suffix(3))"
    }

    private func finishPairing(with saved: BridgeCredentialRecord) {
        guard case .pairing = phase else { return }
        do {
            try store.save(saved)
        } catch {
            saveFailed = true
            phase = .unpaired
            return
        }
        record = saved
        issue = nil
        phase = .paired
        connect()
    }

    private func failPairing(_ error: BridgeClientError) {
        guard case .pairing = phase else { return }
        pairingError = error
        phase = .unpaired
    }

    // MARK: Connection

    /// Tries again now, without waiting for the back-off.
    func reconnect() {
        guard isPaired else { return }
        issue = nil
        connect()
    }

    /// Forgets this pairing on this device. SimBridge keeps listing the device until the pilot removes it there.
    func unpair() {
        disconnect()
        if let fingerprint = record?.bridgeFingerprint { try? store.delete(bridgeFingerprint: fingerprint) }
        record = nil
        issue = nil
        linkWasLost = false
        phase = .unpaired
        telemetry = tracker.view()
    }

    /// After the pilot chose to pair again because SimBridge no longer accepts this pairing.
    func pairAgain() {
        unpair()
    }

    private func connect() {
        guard let record else { return }
        disconnect()
        tracker = BridgeTelemetryTracker()
        linkWasLost = false
        let client = BridgeTelemetryClient(record: record, tracker: tracker)
        self.client = client
        Task { await client.start() }
        eventTask = Task { [weak self] in
            for await event in client.events { self?.handle(event) }
        }
        tickTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.refresh()
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
        refresh()
    }

    private func disconnect() {
        eventTask?.cancel()
        tickTask?.cancel()
        eventTask = nil
        tickTask = nil
        if let client { Task { await client.stop() } }
        client = nil
        tracker.transportLost()
    }

    private func handle(_ event: BridgeTelemetryEvent) {
        switch event {
        case .connected:
            linkWasLost = false
            issue = nil
        case .connectionLost:
            linkWasLost = true
        case .revoked:
            issue = .revoked
        case .credentialRejected:
            issue = .credentialRejected
        case .certificateMismatch:
            issue = .certificateMismatch
        case .connecting, .snapshot, .frameRejected, .waiting, .stopped:
            break
        }
        refresh()
    }

    /// Publishes the tracker's view when something a screen shows has changed. The age moves in whole seconds on screen,
    /// so sub-second changes alone do not republish.
    private func refresh() {
        let view = tracker.view()
        if Self.differs(view, telemetry) { telemetry = view }
    }

    static func differs(_ a: BridgeTelemetryView, _ b: BridgeTelemetryView) -> Bool {
        func coarse(_ view: BridgeTelemetryView) -> BridgeTelemetryView {
            var copy = view
            if var reading = copy.reading {
                reading.ageMs = reading.ageSeconds.map { $0 * 1000 }
                copy.reading = reading
            }
            return copy
        }
        return coarse(a) != coarse(b)
    }
}
