import Foundation
import Security

/// Where a paired device keeps its credential. The Keychain implementation is the one the app uses. Tests and previews use
/// `InMemoryBridgeCredentialStore`. One record per bridge, keyed by the bridge's certificate fingerprint.
public protocol BridgeCredentialStore: Sendable {
    func save(_ record: BridgeCredentialRecord) throws
    /// The record for one bridge, or `nil` when none is stored.
    func load(bridgeFingerprint: String) throws -> BridgeCredentialRecord?
    func loadAll() throws -> [BridgeCredentialRecord]
    /// Removes the record for one bridge. Removing a record that is not there is not an error.
    func delete(bridgeFingerprint: String) throws
}

/// A store that keeps records in memory only.
public final class InMemoryBridgeCredentialStore: BridgeCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var records: [String: BridgeCredentialRecord] = [:]

    public init() {}

    public func save(_ record: BridgeCredentialRecord) throws {
        lock.withLock { records[record.bridgeFingerprint] = record }
    }

    public func load(bridgeFingerprint: String) throws -> BridgeCredentialRecord? {
        lock.withLock { records[bridgeFingerprint] }
    }

    public func loadAll() throws -> [BridgeCredentialRecord] {
        lock.withLock { records.values.sorted { $0.bridgeFingerprint < $1.bridgeFingerprint } }
    }

    public func delete(bridgeFingerprint: String) throws {
        lock.withLock { _ = records.removeValue(forKey: bridgeFingerprint) }
    }
}

/// A Keychain failure. `status` is the `OSStatus`.
public struct BridgeKeychainError: Error, Equatable, Sendable {
    public let status: OSStatus
}

/// Stores each record as one generic-password item. The item is readable after the first unlock since the last restart, stays
/// on this device (no iCloud Keychain, no backup restore to another device), and is found by service and bridge fingerprint.
public final class KeychainBridgeCredentialStore: BridgeCredentialStore, @unchecked Sendable {
    public let service: String

    /// - Parameter service: Separates this app's items from others. Tests pass a service of their own.
    public init(service: String = "app.simplate.bridge-credential") {
        self.service = service
    }

    public func save(_ record: BridgeCredentialRecord) throws {
        let data = try JSONEncoder().encode(record)
        let identity = query(bridgeFingerprint: record.bridgeFingerprint)
        let update: [String: Any] = [kSecValueData as String: data]
        var status = SecItemUpdate(identity as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var item = identity
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw BridgeKeychainError(status: status) }
    }

    public func load(bridgeFingerprint: String) throws -> BridgeCredentialRecord? {
        var request = query(bridgeFingerprint: bridgeFingerprint)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw BridgeKeychainError(status: status) }
        return try JSONDecoder().decode(BridgeCredentialRecord.self, from: data)
    }

    public func loadAll() throws -> [BridgeCredentialRecord] {
        // macOS does not return the data of several items in one query, so list the accounts and read each item.
        var request = baseQuery()
        request[kSecReturnAttributes as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitAll
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = result as? [[String: Any]] else {
            throw BridgeKeychainError(status: status)
        }
        return try items.compactMap { $0[kSecAttrAccount as String] as? String }
            .compactMap { try load(bridgeFingerprint: $0) }
            .sorted { $0.bridgeFingerprint < $1.bridgeFingerprint }
    }

    public func delete(bridgeFingerprint: String) throws {
        let status = SecItemDelete(query(bridgeFingerprint: bridgeFingerprint) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw BridgeKeychainError(status: status) }
    }

    private func baseQuery() -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: false,
        ]
        #if os(iOS)
            // The data-protection keychain is the only one on iOS. On macOS it needs an entitlement that a test runner lacks.
            query[kSecUseDataProtectionKeychain as String] = true
        #endif
        return query
    }

    private func query(bridgeFingerprint: String) -> [String: Any] {
        var query = baseQuery()
        query[kSecAttrAccount as String] = bridgeFingerprint
        return query
    }
}
