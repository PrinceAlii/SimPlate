import Foundation

/// How long to wait before the next connection attempt.
@available(iOS 16.0, macOS 13.0, *)
public struct BridgeReconnectPolicy: Equatable, Sendable {
    public var initialDelay: Duration
    public var maximumDelay: Duration
    /// Each delay is scaled by a random factor from `1 - jitter` to `1 + jitter`, so several devices do not retry together.
    public var jitter: Double

    public init(initialDelay: Duration = .seconds(1), maximumDelay: Duration = .seconds(30), jitter: Double = 0.2) {
        self.initialDelay = initialDelay
        self.maximumDelay = maximumDelay
        self.jitter = jitter
    }

    public static let standard = BridgeReconnectPolicy()

    /// The delay after `failures` failed attempts in a row (1 or more). Doubles from `initialDelay` up to `maximumDelay`.
    /// `randomUnit` is a value from 0 to 1.
    public func delay(afterFailures failures: Int, randomUnit: Double) -> Duration {
        let doublings = max(0, min(failures - 1, 30))
        let base = min(initialDelay * Int(1 << doublings), maximumDelay)
        let spread = 1 + jitter * (2 * min(max(randomUnit, 0), 1) - 1)
        return base * spread
    }
}

/// Why a connection ended and will be tried again.
public enum BridgeConnectionLoss: Equatable, Sendable {
    /// No connection, or it dropped without a close frame.
    case unreachable
    /// The bridge closed the socket. `code` is the WebSocket close code (1001 is a bridge that is stopping).
    case closed(code: Int)
    /// The bridge limits connections or messages: 429 on connect, or close code 4003.
    case rateLimited
    /// The bridge did not select the telemetry subprotocol.
    case protocolMismatch
}

/// What the telemetry client reports. Reading `BridgeTelemetryClient.tracker` gives the derived display state.
@available(iOS 16.0, macOS 13.0, *)
public enum BridgeTelemetryEvent: Equatable, Sendable {
    case connecting(attempt: Int)
    case connected
    case snapshot(BridgeTelemetrySnapshot)
    /// A frame that breaks the contract was dropped.
    case frameRejected(BridgeFrameProblem)
    case connectionLost(BridgeConnectionLoss)
    /// Waiting before the next attempt.
    case waiting(Duration)
    /// SimBridge no longer allows this device (close code 4001 or a 403 `device_revoked`). No further attempts are made.
    /// The credential is still in its store: the app decides when to remove it.
    case revoked
    /// SimBridge does not know this credential (401). No further attempts are made.
    case credentialRejected
    /// The certificate on the connection is not the paired one. No further attempts are made.
    case certificateMismatch
    /// `stop()` was called.
    case stopped
}

/// The telemetry WebSocket with automatic reconnection.
///
/// It connects to `/v1/telemetry` over the pinned connection with `Authorization: Bearer`, asks for the `simplate-telemetry.v1`
/// subprotocol, feeds every valid frame to `tracker` and reports events. It reconnects with jittered exponential back-off,
/// and stops for good on a revoked or unknown credential or a certificate that is not the paired one.
/// A client is used once: after `stop()` or a terminal event, make another.
@available(iOS 16.0, macOS 13.0, *)
public actor BridgeTelemetryClient {
    public static let subprotocol = "simplate-telemetry.v1"

    public nonisolated let events: AsyncStream<BridgeTelemetryEvent>
    public nonisolated let tracker: BridgeTelemetryTracker

    private let continuation: AsyncStream<BridgeTelemetryEvent>.Continuation
    private let endpoint: URL
    private let fingerprint: String
    private let credential: String
    private let policy: BridgeReconnectPolicy
    private let randomUnit: @Sendable () -> Double
    private var runTask: Task<Void, Never>?
    private var socket: URLSessionWebSocketTask?
    private var finished = false

    public init(
        record: BridgeCredentialRecord, tracker: BridgeTelemetryTracker = BridgeTelemetryTracker(),
        policy: BridgeReconnectPolicy = .standard,
        randomUnit: @escaping @Sendable () -> Double = { Double.random(in: 0...1) }
    ) {
        (events, continuation) = AsyncStream.makeStream(
            of: BridgeTelemetryEvent.self, bufferingPolicy: .bufferingNewest(256))
        self.tracker = tracker
        endpoint = record.endpoint
        fingerprint = record.bridgeFingerprint
        credential = record.credential
        self.policy = policy
        self.randomUnit = randomUnit
    }

    /// Starts connecting. Does nothing when it already runs or has ended.
    public func start() {
        guard runTask == nil, !finished else { return }
        runTask = Task { await self.run() }
    }

    /// Closes the socket and stops reconnecting.
    public func stop() {
        guard !finished else { return }
        runTask?.cancel()
        socket?.cancel(with: .goingAway, reason: nil)
        finish(with: .stopped)
    }

    /// Asks for a full snapshot, as after the app returns to the foreground. The bridge allows a few such messages a second.
    public func requestFull() async {
        tracker.appForegrounded()
        try? await socket?.send(.string(#"{"type":"requestFull"}"#))
    }

    // MARK: Connection loop

    private enum Outcome {
        case retry(BridgeConnectionLoss, gotSnapshot: Bool, retryAfter: TimeInterval?)
        case terminal(BridgeTelemetryEvent)
        case cancelled
    }

    private func finish(with event: BridgeTelemetryEvent) {
        guard !finished else { return }
        finished = true
        continuation.yield(event)
        continuation.finish()
    }

    private func run() async {
        var failures = 0
        while !Task.isCancelled {
            continuation.yield(.connecting(attempt: failures + 1))
            let outcome = await connectOnce()
            tracker.transportLost()
            switch outcome {
            case .cancelled:
                return
            case .terminal(let event):
                finish(with: event)
                return
            case .retry(let loss, let gotSnapshot, let retryAfter):
                continuation.yield(.connectionLost(loss))
                failures = gotSnapshot ? 1 : failures + 1
                var delay = policy.delay(afterFailures: failures, randomUnit: randomUnit())
                if loss == .rateLimited { delay = max(delay, .seconds(min(retryAfter ?? 5, 60))) }
                continuation.yield(.waiting(delay))
                do {
                    try await Task.sleep(for: delay)
                } catch {
                    return
                }
            }
        }
    }

    private final class SocketState: @unchecked Sendable {
        private let lock = NSLock()
        private var negotiated: String?
        private var opened = false
        private var closeCode: Int?
        private var closeReason: Data?

        func open(_ negotiatedProtocol: String?) {
            lock.withLock {
                opened = true
                negotiated = negotiatedProtocol
            }
        }

        func close(_ code: Int, _ reason: Data?) {
            lock.withLock {
                closeCode = code
                closeReason = reason
            }
        }

        var snapshot: (opened: Bool, negotiated: String?, closeCode: Int?, closeReason: Data?) {
            lock.withLock { (opened, negotiated, closeCode, closeReason) }
        }
    }

    private func connectOnce() async -> Outcome {
        let state = SocketState()
        let pin = BridgeCertificatePin(fingerprint: fingerprint)
        let continuation = continuation
        let tracker = tracker
        let transport = BridgeTransport(endpoint: endpoint, pin: pin) { event in
            switch event {
            case .opened(let negotiated):
                state.open(negotiated)
                if negotiated == Self.subprotocol {
                    tracker.transportRestored()
                    continuation.yield(.connected)
                }
            case .closed(let code, let reason):
                state.close(code, reason)
            }
        }
        defer {
            socket = nil
            transport.invalidate()
        }

        let task: URLSessionWebSocketTask
        do {
            var request = try transport.request(method: "GET", segments: ["v1", "telemetry"], credential: credential)
            request.url = try transport.url(segments: ["v1", "telemetry"], scheme: "wss")
            request.setValue(Self.subprotocol, forHTTPHeaderField: "Sec-WebSocket-Protocol")
            task = transport.session.webSocketTask(with: request)
        } catch {
            return .terminal(.credentialRejected)
        }
        socket = task
        task.resume()

        var gotSnapshot = false
        do {
            while true {
                let message = try await task.receive()
                if state.snapshot.negotiated != Self.subprotocol {
                    task.cancel(with: .protocolError, reason: nil)
                    return .retry(.protocolMismatch, gotSnapshot: gotSnapshot, retryAfter: nil)
                }
                switch message {
                case .string(let text):
                    if handle(Data(text.utf8)) { gotSnapshot = true }
                case .data:
                    // The bridge sends text frames only.
                    continuation.yield(.frameRejected(.notJSON))
                @unknown default:
                    continuation.yield(.frameRejected(.notJSON))
                }
            }
        } catch {
            if Task.isCancelled { return .cancelled }
            return await ending(
                after: error, task: task, state: state, pin: pin, transport: transport, gotSnapshot: gotSnapshot)
        }
    }

    /// Decodes one frame. Returns true when it was accepted.
    private func handle(_ data: Data) -> Bool {
        do {
            let snapshot = try BridgeTelemetrySnapshot.decode(data)
            guard tracker.ingest(snapshot) == .accepted else { return false }
            continuation.yield(.snapshot(snapshot))
            return true
        } catch let problem as BridgeFrameProblem {
            continuation.yield(.frameRejected(problem))
        } catch {
            continuation.yield(.frameRejected(.notJSON))
        }
        return false
    }

    /// Works out why the socket ended: a refused certificate, a close code, or a refused upgrade.
    private func ending(
        after error: Error, task: URLSessionWebSocketTask, state: SocketState, pin: BridgeCertificatePin,
        transport: BridgeTransport, gotSnapshot: Bool
    ) async -> Outcome {
        if pin.didRefuseCertificate { return .terminal(.certificateMismatch) }

        // The close callback can arrive a moment after the read fails.
        for _ in 0..<25 where state.snapshot.closeCode == nil && task.closeCode == .invalid && task.response == nil {
            try? await Task.sleep(for: .milliseconds(20))
        }
        let code = state.snapshot.closeCode ?? (task.closeCode == .invalid ? nil : task.closeCode.rawValue)
        if let code {
            switch code {
            case 4001: return .terminal(.revoked)
            case 4003: return .retry(.rateLimited, gotSnapshot: gotSnapshot, retryAfter: nil)
            default: return .retry(.closed(code: code), gotSnapshot: gotSnapshot, retryAfter: nil)
            }
        }
        if let http = task.response as? HTTPURLResponse {
            switch http.statusCode {
            case 401:
                return .terminal(.credentialRejected)
            case 429:
                let retryAfter = http.value(forHTTPHeaderField: "Retry-After").flatMap { TimeInterval($0) }
                return .retry(.rateLimited, gotSnapshot: gotSnapshot, retryAfter: retryAfter)
            case 403:
                // A refused upgrade carries no body this API can read. Ask an endpoint that does whether the device was revoked.
                if await isRevoked(transport) { return .terminal(.revoked) }
                return .retry(.unreachable, gotSnapshot: gotSnapshot, retryAfter: nil)
            default:
                break
            }
        }
        return .retry(.unreachable, gotSnapshot: gotSnapshot, retryAfter: nil)
    }

    private func isRevoked(_ transport: BridgeTransport) async -> Bool {
        guard let request = try? transport.request(method: "GET", segments: ["v1", "folders"], credential: credential),
            let (data, response) = try? await transport.send(request), response.statusCode == 403
        else { return false }
        return BridgeTransport.wireError(data, response).code == "device_revoked"
    }
}
