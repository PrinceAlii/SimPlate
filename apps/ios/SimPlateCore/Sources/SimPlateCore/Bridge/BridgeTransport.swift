import Foundation

/// One pinned HTTPS connection setup to one SimBridge: a session whose every handshake goes through a `BridgeCertificatePin`.
@available(iOS 16.0, macOS 13.0, *)
final class BridgeTransport: Sendable {
    let endpoint: URL
    let pin: BridgeCertificatePin
    let session: URLSession
    private let delegate: BridgeSessionDelegate

    init(
        endpoint: URL, pin: BridgeCertificatePin, requestTimeout: TimeInterval = 15,
        webSocketHandler: (@Sendable (BridgeWebSocketEvent) -> Void)? = nil
    ) {
        self.endpoint = endpoint
        self.pin = pin
        let delegate = BridgeSessionDelegate(pin: pin, webSocketHandler: webSocketHandler)
        self.delegate = delegate
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = requestTimeout
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.waitsForConnectivity = false
        configuration.tlsMinimumSupportedProtocolVersion = .TLSv12
        session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }

    /// Ends the session and its connections. Call when the owner is done with it.
    func invalidate() {
        session.invalidateAndCancel()
    }

    // MARK: Requests

    /// Unreserved characters only. Every other byte of a path segment, or of a query value, is percent-encoded.
    private static let unreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    func url(segments: [String], query: [(String, String)] = [], scheme: String = "https") throws -> URL {
        guard var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) else {
            throw BridgeClientError.invalidArgument("endpoint")
        }
        components.scheme = scheme
        components.percentEncodedPath =
            "/"
            + segments.map { $0.addingPercentEncoding(withAllowedCharacters: Self.unreserved) ?? "" }.joined(
                separator: "/")
        if !query.isEmpty {
            components.percentEncodedQuery = query.map {
                ($0.0.addingPercentEncoding(withAllowedCharacters: Self.unreserved) ?? "") + "="
                    + ($0.1.addingPercentEncoding(withAllowedCharacters: Self.unreserved) ?? "")
            }.joined(separator: "&")
        }
        guard let url = components.url else { throw BridgeClientError.invalidArgument("path") }
        return url
    }

    func request(
        method: String, segments: [String], query: [(String, String)] = [], body: Data? = nil, credential: String? = nil
    ) throws -> URLRequest {
        var request = URLRequest(url: try url(segments: segments, query: query))
        request.httpMethod = method
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let credential { request.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization") }
        return request
    }

    /// Sends a request and returns the body and status. Non-2xx answers are returned, not thrown.
    func send(_ request: URLRequest) async throws -> (data: Data, response: HTTPURLResponse) {
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw BridgeClientError.invalidResponse }
            return (data, http)
        } catch {
            throw mapped(error)
        }
    }

    /// The error a caller sees for a failed transfer: cancellation stays cancellation, a refused certificate is a
    /// mismatch, and any other transport failure is `unreachable`.
    func mapped(_ error: Error) -> Error {
        if error is CancellationError || error is BridgeClientError { return error }
        if pin.didRefuseCertificate { return BridgeClientError.certificateMismatch }
        if let urlError = error as? URLError {
            if urlError.code == .cancelled, Task.isCancelled { return CancellationError() }
            return BridgeClientError.unreachable
        }
        return BridgeClientError.unreachable
    }

    // MARK: Answers

    /// The body of a 2xx answer, or the error the bridge sent.
    static func successBody(_ data: Data, _ response: HTTPURLResponse) throws -> Data {
        if (200..<300).contains(response.statusCode) { return data }
        throw BridgeClientError.bridge(wireError(data, response))
    }

    static func wireError(_ data: Data, _ response: HTTPURLResponse) -> BridgeWireError {
        let retryAfter = response.value(forHTTPHeaderField: "Retry-After").flatMap { TimeInterval($0) }
        return BridgeWireError.parse(data, httpStatus: response.statusCode, retryAfter: retryAfter)
            ?? .unreadable(httpStatus: response.statusCode, retryAfter: retryAfter)
    }
}
