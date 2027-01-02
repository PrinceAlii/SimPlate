import Foundation
import Security
import Testing

@testable import SimPlateCore

private func sampleRecord(
    fingerprint: String = String(repeating: "a", count: 64),
    credential: String = "DhYGlufwwbkL_7-EbXfswU.DKFOsW2qMoUQyRoy2QB4B_2HB31L41mGRAJKplG1BIK"
) -> BridgeCredentialRecord {
    BridgeCredentialRecord(
        bridgeFingerprint: fingerprint, endpoint: URL(string: "https://192.168.1.20:47651")!,
        deviceID: "DhYGlufwwbkL_7-EbXfswU",
        credential: credential, deviceName: "iPad", approvedAt: "2026-12-30T10:01:00.000Z", remoteAccess: false,
        devicePrivateKey: Data(repeating: 7, count: 32))
}

/// Runs one shared contract against both implementations.
private func exercise(_ store: some BridgeCredentialStore) throws {
    let a = sampleRecord()
    let b = sampleRecord(fingerprint: String(repeating: "b", count: 64))
    #expect(try store.load(bridgeFingerprint: a.bridgeFingerprint) == nil)
    #expect(try store.loadAll().isEmpty)

    try store.save(a)
    try store.save(b)
    #expect(try store.load(bridgeFingerprint: a.bridgeFingerprint) == a)
    #expect(try store.loadAll() == [a, b])

    // Saving again replaces the record for that bridge.
    var changed = a
    changed.credential = "DhYGlufwwbkL_7-EbXfswU.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    changed.endpoint = URL(string: "https://192.168.1.99:47651")!
    try store.save(changed)
    #expect(try store.load(bridgeFingerprint: a.bridgeFingerprint) == changed)
    #expect(try store.loadAll().count == 2)

    try store.delete(bridgeFingerprint: a.bridgeFingerprint)
    #expect(try store.load(bridgeFingerprint: a.bridgeFingerprint) == nil)
    #expect(try store.load(bridgeFingerprint: b.bridgeFingerprint) == b)
    // Deleting what is not there is not an error.
    try store.delete(bridgeFingerprint: a.bridgeFingerprint)
    try store.delete(bridgeFingerprint: b.bridgeFingerprint)
    #expect(try store.loadAll().isEmpty)
}

@Suite("Bridge credential storage")
struct BridgeCredentialStoreTests {
    @Test("the in-memory store keeps one record per bridge")
    func inMemory() throws {
        try exercise(InMemoryBridgeCredentialStore())
    }

    /// The Keychain is not available in every test environment, such as a runner with no login keychain. The probe decides.
    static let keychainAvailable: Bool = {
        let service = "app.simplate.tests.probe." + UUID().uuidString
        let store = KeychainBridgeCredentialStore(service: service)
        defer { try? store.delete(bridgeFingerprint: sampleRecord().bridgeFingerprint) }
        do {
            try store.save(sampleRecord())
            return try store.load(bridgeFingerprint: sampleRecord().bridgeFingerprint) != nil
        } catch {
            return false
        }
    }()

    @Test(
        "the Keychain store keeps one record per bridge",
        .enabled(if: keychainAvailable, "the Keychain is not available here"))
    func keychain() throws {
        let store = KeychainBridgeCredentialStore(service: "app.simplate.tests." + UUID().uuidString)
        defer {
            for record in (try? store.loadAll()) ?? [] {
                try? store.delete(bridgeFingerprint: record.bridgeFingerprint)
            }
        }
        try exercise(store)
    }

    @Test("a record never prints its credential or key")
    func redaction() {
        let record = sampleRecord()
        for text in [String(describing: record), String(reflecting: record), "\(record)"] {
            #expect(!text.contains("DKFOsW2q"))
            #expect(!text.contains("BwcHBwc"))
            #expect(text.contains(record.deviceID))
        }
    }

    @Test("a record round-trips through JSON with its version")
    func codable() throws {
        let record = sampleRecord()
        let decoded = try JSONDecoder().decode(BridgeCredentialRecord.self, from: try JSONEncoder().encode(record))
        #expect(decoded == record)
        #expect(decoded.recordVersion == BridgeCredentialRecord.currentVersion)
    }
}
