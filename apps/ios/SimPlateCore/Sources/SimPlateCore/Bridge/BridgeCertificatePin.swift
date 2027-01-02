import CryptoKit
import Foundation
import Security

/// The certificate fingerprint a connection to one SimBridge must present.
///
/// The bridge's certificate is self-signed and is never added to a trust store, so the system does not judge it.
/// This client compares the SHA-256 of the certificate the server presents with the fingerprint it holds. Every connection
/// made through one pin is checked, so all of them, including the one that carries a redeem request, met the same certificate.
@available(iOS 16.0, macOS 13.0, *)
public final class BridgeCertificatePin: @unchecked Sendable {
    private let lock = NSLock()
    private var expected: String?
    private var observed: String?
    private var refused = false

    /// Accepts only the certificate with this fingerprint (64 hex characters, any case).
    public init(fingerprint: String) {
        expected = fingerprint.lowercased()
    }

    /// Accepts the first certificate presented and then only that one. For a manual-code pairing, which has no fingerprint
    /// to start from: the pilot confirms the six-digit string, which is derived from what this pin recorded.
    public static func trustOnFirstUse() -> BridgeCertificatePin {
        BridgeCertificatePin(unpinned: ())
    }

    private init(unpinned: Void) {}

    /// The fingerprint of the certificate the connections met, or `nil` before any connection got that far.
    public var observedFingerprint: String? {
        lock.withLock { observed }
    }

    /// True once a connection presented a certificate other than the pinned one.
    public var didRefuseCertificate: Bool {
        lock.withLock { refused }
    }

    /// Decides one handshake. Records the fingerprint on first use, and records a refusal.
    func accepts(_ fingerprint: String) -> Bool {
        lock.withLock {
            let candidate = fingerprint.lowercased()
            if expected == nil { expected = candidate }
            guard let pinned = expected, BridgeEncoding.constantTimeEquals(pinned, candidate) else {
                refused = true
                return false
            }
            observed = candidate
            return true
        }
    }

    /// SHA-256 of the server's certificate, as the invite spells it.
    static func fingerprint(of trust: SecTrust) -> String? {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first else {
            return nil
        }
        return BridgeEncoding.sha256Hex(SecCertificateCopyData(leaf) as Data)
    }
}

/// Events a telemetry client needs from the WebSocket delegate.
enum BridgeWebSocketEvent: Sendable {
    case opened(negotiatedProtocol: String?)
    case closed(code: Int, reason: Data?)
}

/// `URLSession` delegate that applies a `BridgeCertificatePin`, refuses redirects and reports WebSocket events.
@available(iOS 16.0, macOS 13.0, *)
final class BridgeSessionDelegate: NSObject, URLSessionDelegate, URLSessionTaskDelegate, URLSessionWebSocketDelegate,
    @unchecked Sendable
{
    private let pin: BridgeCertificatePin
    private let webSocketHandler: (@Sendable (BridgeWebSocketEvent) -> Void)?

    init(pin: BridgeCertificatePin, webSocketHandler: (@Sendable (BridgeWebSocketEvent) -> Void)? = nil) {
        self.pin = pin
        self.webSocketHandler = webSocketHandler
    }

    func urlSession(
        _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        handle(challenge, completionHandler)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        handle(challenge, completionHandler)
    }

    private func handle(
        _ challenge: URLAuthenticationChallenge,
        _ completionHandler: @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        // Only the server's certificate is judged here. Any other kind of challenge is refused, so a bridge
        // cannot ask this client for a password or a client certificate.
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
            let trust = challenge.protectionSpace.serverTrust,
            let fingerprint = BridgeCertificatePin.fingerprint(of: trust), pin.accepts(fingerprint)
        else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    /// The credential must never follow a redirect.
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?
    ) {
        webSocketHandler?(.opened(negotiatedProtocol: `protocol`))
    }

    func urlSession(
        _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        webSocketHandler?(.closed(code: closeCode.rawValue, reason: reason))
    }
}
