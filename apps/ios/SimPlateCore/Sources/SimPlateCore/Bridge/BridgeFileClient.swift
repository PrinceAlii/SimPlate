import CryptoKit
import Foundation

/// A folder the pilot shared on the bridge. `id` is opaque: a device never sees where the folder is.
public struct BridgeSharedFolder: Equatable, Sendable {
    public let id: String
    public let name: String
}

/// One file or folder inside a shared folder. `name` is untrusted text: show it as text, and keep it as data.
public struct BridgeFileEntry: Equatable, Sendable {
    public let name: String
    public let isDirectory: Bool
    /// Size in bytes. `nil` for a directory.
    public let length: Int64?
    /// RFC 3339 time.
    public let lastModified: String
}

/// A file that was downloaded and whose SHA-256 was computed from the bytes on disk.
public struct BridgeDownloadedFile: Equatable, Sendable {
    public let url: URL
    /// 64 lower-case hex characters.
    public let sha256: String
    public let length: Int64
}

/// Read-only access to the folders a pilot shared on SimBridge. There is no call that writes, renames or deletes.
@available(iOS 16.0, macOS 13.0, *)
public final class BridgeFileClient: Sendable {
    private let transport: BridgeTransport
    private let credential: String

    public init(record: BridgeCredentialRecord) {
        transport = BridgeTransport(
            endpoint: record.endpoint, pin: BridgeCertificatePin(fingerprint: record.bridgeFingerprint))
        credential = record.credential
    }

    deinit {
        transport.invalidate()
    }

    /// Ends open connections. The client is not usable afterwards.
    public func close() {
        transport.invalidate()
    }

    public func folders() async throws -> [BridgeSharedFolder] {
        let request = try transport.request(method: "GET", segments: ["v1", "folders"], credential: credential)
        let (data, response) = try await transport.send(request)
        return try Self.decodeFolders(try BridgeTransport.successBody(data, response))
    }

    /// The entries in one folder of a shared folder. `path` is relative, with `/` between names, and empty for the top.
    public func entries(folderID: String, path: String = "") async throws -> [BridgeFileEntry] {
        try Self.checkFolderID(folderID)
        let segments = try Self.pathSegments(path, allowEmpty: true)
        let query = segments.isEmpty ? [] : [("path", segments.joined(separator: "/"))]
        let request = try transport.request(
            method: "GET", segments: ["v1", "folders", folderID, "entries"], query: query, credential: credential)
        let (data, response) = try await transport.send(request)
        return try Self.decodeEntries(try BridgeTransport.successBody(data, response))
    }

    /// Downloads one file to `destination` and checks it before it appears there.
    ///
    /// The bridge does not send a hash, so the expected SHA-256 comes from where the pilot learned of the file, such as a
    /// catalog or a saved binding. The bytes are written to a temporary file, hashed from disk, compared, and only then moved
    /// to `destination`. A file that does not match is deleted, `destination` is left as it was, and the error is `hashMismatch`.
    ///
    /// - Parameters:
    ///   - expectedSHA256: 64 hex characters. When `nil` nothing is compared, and the returned `sha256` is the file's own.
    ///   - expectedLength: Size from the entry list. A different size is reported as `hashMismatch` with the measured hash.
    public func download(
        folderID: String, path: String, expectedSHA256: String? = nil, expectedLength: Int64? = nil, to destination: URL
    ) async throws -> BridgeDownloadedFile {
        try Self.checkFolderID(folderID)
        let segments = try Self.pathSegments(path, allowEmpty: false)
        var expected: String?
        if let expectedSHA256 {
            let lowered = expectedSHA256.lowercased()
            guard BridgeEncoding.isSHA256Hex(lowered) else { throw BridgeClientError.invalidArgument("expectedSHA256") }
            expected = lowered
        }
        let request = try transport.request(
            method: "GET", segments: ["v1", "folders", folderID, "files"] + segments, credential: credential)

        let temporary: URL
        let response: URLResponse
        do {
            (temporary, response) = try await transport.session.download(for: request)
        } catch {
            throw transport.mapped(error)
        }
        defer { try? FileManager.default.removeItem(at: temporary) }
        guard let http = response as? HTTPURLResponse else { throw BridgeClientError.invalidResponse }
        guard http.statusCode == 200 else {
            // An error body is a few hundred bytes. Read at most a page of it.
            let body = (try? FileHandle(forReadingFrom: temporary).read(upToCount: 4096)) ?? Data()
            throw BridgeClientError.bridge(BridgeTransport.wireError(body, http))
        }

        let (digest, length) = try await Task.detached(priority: .utility) { try Self.hash(of: temporary) }.value
        if let expected, expected != digest { throw BridgeClientError.hashMismatch(expected: expected, actual: digest) }
        if let expectedLength, expectedLength != length {
            throw BridgeClientError.hashMismatch(expected: expected ?? "", actual: digest)
        }

        let manager = FileManager.default
        try manager.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if manager.fileExists(atPath: destination.path) {
            _ = try manager.replaceItemAt(destination, withItemAt: temporary)
        } else {
            try manager.moveItem(at: temporary, to: destination)
        }
        return BridgeDownloadedFile(url: destination, sha256: digest, length: length)
    }

    // MARK: Checks and decoding

    /// `^[A-Za-z0-9_-]{1,64}$`, the form the bridge routes.
    static func checkFolderID(_ id: String) throws {
        guard BridgeEncoding.isBase64URL(id, lengths: 1...64) else {
            throw BridgeClientError.invalidArgument("folderID")
        }
    }

    /// Splits a relative path. A client never sends an empty name, `.` or `..`, whatever the bridge would do with it.
    static func pathSegments(_ path: String, allowEmpty: Bool) throws -> [String] {
        if path.isEmpty {
            if allowEmpty { return [] }
            throw BridgeClientError.invalidArgument("path")
        }
        let segments = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard segments.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.unicodeScalars.contains("\u{0}") })
        else {
            throw BridgeClientError.invalidArgument("path")
        }
        return segments
    }

    /// SHA-256 and size of a file, read in 256 KiB pieces.
    static func hash(of url: URL) throws -> (String, Int64) {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        var total: Int64 = 0
        while let chunk = try handle.read(upToCount: 256 * 1024), !chunk.isEmpty {
            hasher.update(data: chunk)
            total += Int64(chunk.count)
        }
        return (BridgeEncoding.hex(hasher.finalize()), total)
    }

    /// `folder-list.schema.json`
    static func decodeFolders(_ data: Data) throws -> [BridgeSharedFolder] {
        guard let object = BridgeJSON.object(data), Set(object.keys).isSubset(of: ["schemaVersion", "folders"]),
            let version = BridgeJSON.string(object, "schemaVersion"), BridgeJSON.majorVersionIsSupported(version),
            case .array(let items)? = object["folders"]
        else { throw BridgeClientError.invalidResponse }
        return try items.map { item in
            guard case .object(let fields) = item, Set(fields.keys) == ["id", "name"],
                let id = BridgeJSON.string(fields, "id"), BridgeEncoding.isBase64URL(id, lengths: 16...16),
                let name = BridgeJSON.string(fields, "name"), !name.isEmpty
            else { throw BridgeClientError.invalidResponse }
            return BridgeSharedFolder(id: id, name: name)
        }
    }

    /// `folder-entries.schema.json`
    static func decodeEntries(_ data: Data) throws -> [BridgeFileEntry] {
        guard let object = BridgeJSON.object(data), Set(object.keys).isSubset(of: ["schemaVersion", "entries"]),
            let version = BridgeJSON.string(object, "schemaVersion"), BridgeJSON.majorVersionIsSupported(version),
            case .array(let items)? = object["entries"]
        else { throw BridgeClientError.invalidResponse }
        return try items.map { item in
            guard case .object(let fields) = item,
                Set(fields.keys).isSubset(of: ["name", "isDirectory", "length", "lastModified"]),
                let name = BridgeJSON.string(fields, "name"), !name.isEmpty,
                let isDirectory = BridgeJSON.bool(fields, "isDirectory"),
                let modified = BridgeJSON.string(fields, "lastModified"), BridgeJSON.isTimestamp(modified)
            else { throw BridgeClientError.invalidResponse }
            var length: Int64?
            if let raw = fields["length"] {
                guard !isDirectory, let value = BridgeJSON.integer(raw), value >= 0 else {
                    throw BridgeClientError.invalidResponse
                }
                length = value
            } else if !isDirectory {
                throw BridgeClientError.invalidResponse
            }
            return BridgeFileEntry(name: name, isDirectory: isDirectory, length: length, lastModified: modified)
        }
    }
}
