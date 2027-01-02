import Foundation
import Testing

@testable import SimPlateCore

private struct FreshnessFixture: Decodable {
    struct Policy: Decodable {
        let staleAfterMs: Double
        let expiredAfterMs: Double

        var value: DataFreshnessPolicy {
            DataFreshnessPolicy(staleAfterMs: staleAfterMs, expiredAfterMs: expiredAfterMs)
        }
    }

    struct Expected: Decodable {
        let state: String
        let ageMs: Int?
        let ageSeconds: Int?
        let futureDated: Bool

        var value: DataFreshnessReading {
            DataFreshnessReading(
                state: DataFreshness(rawValue: state) ?? .expired,
                ageMs: ageMs,
                ageSeconds: ageSeconds,
                futureDated: futureDated
            )
        }
    }

    /// A number, or one of the strings NaN, Infinity and -Infinity.
    struct AgeValue: Decodable {
        let value: Double

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let number = try? container.decode(Double.self) {
                value = number
                return
            }
            switch try container.decode(String.self) {
            case "NaN": value = .nan
            case "Infinity": value = .infinity
            case "-Infinity": value = -.infinity
            default: throw DecodingError.dataCorruptedError(in: container, debugDescription: "unknown number")
            }
        }
    }

    struct AgeVector: Decodable, CustomTestStringConvertible {
        let id: String
        let policy: String
        let ageMs: AgeValue
        let expected: Expected

        var testDescription: String { id }
    }

    struct InstantVector: Decodable, CustomTestStringConvertible {
        let id: String
        let observedAt: String
        let nowMs: Double
        let policy: String
        let expected: Expected

        var testDescription: String { id }
    }

    let policies: [String: Policy]
    let ageVectors: [AgeVector]
    let instantVectors: [InstantVector]

    static let shared = DomainVectors.load(FreshnessFixture.self, "testdata/freshness/freshness-vectors.synthetic.json")

    func policy(_ name: String) -> DataFreshnessPolicy {
        guard let found = policies[name] else { fatalError("missing policy \(name)") }
        return found.value
    }
}

@Suite("Data freshness (golden vectors)")
struct DataFreshnessTests {
    @Test("age", arguments: FreshnessFixture.shared.ageVectors)
    fileprivate func age(_ vector: FreshnessFixture.AgeVector) {
        let policy = FreshnessFixture.shared.policy(vector.policy)
        #expect(DataFreshnessReading(ageMs: vector.ageMs.value, policy: policy) == vector.expected.value)
    }

    @Test("instant", arguments: FreshnessFixture.shared.instantVectors)
    fileprivate func instant(_ vector: FreshnessFixture.InstantVector) {
        let policy = FreshnessFixture.shared.policy(vector.policy)
        let reading = DataFreshnessReading(observedAt: vector.observedAt, nowMs: vector.nowMs, policy: policy)
        #expect(reading == vector.expected.value)
    }

    @Test("uses the indicative telemetry defaults of the vectors")
    func telemetryPolicy() {
        #expect(DataFreshnessPolicy.telemetry == FreshnessFixture.shared.policy("telemetry"))
    }

    @Test("classifies on the boundaries and reports unusable ages as expired")
    func boundaries() {
        let policy = DataFreshnessPolicy.telemetry
        #expect([1999, 2000, 9999, 10_000].map { policy.classify(ageMs: $0) } == [.fresh, .stale, .stale, .expired])
        #expect(policy.classify(ageMs: .nan) == .expired)
        #expect(policy.classify(ageMs: -.infinity) == .expired)
        #expect(policy.classify(ageMs: .infinity) == .expired)
        #expect(DataFreshness.allCases == [.fresh, .stale, .expired])
    }

    @Test("validates policies")
    func policies() {
        #expect(DataFreshnessPolicy(staleAfterMs: 1, expiredAfterMs: 1).isValid)
        #expect(!DataFreshnessPolicy(staleAfterMs: 0, expiredAfterMs: 1).isValid)
        #expect(!DataFreshnessPolicy(staleAfterMs: 2, expiredAfterMs: 1).isValid)
        #expect(!DataFreshnessPolicy(staleAfterMs: .nan, expiredAfterMs: 1).isValid)
        #expect(!DataFreshnessPolicy(staleAfterMs: 1, expiredAfterMs: .infinity).isValid)
    }

    @Test("a huge age saturates instead of trapping")
    func hugeAge() {
        let reading = DataFreshnessReading(ageMs: 1e300, policy: .telemetry)
        #expect(reading.state == .expired)
        #expect(reading.ageMs == Int.max)
        #expect(reading.ageSeconds != nil)
    }

    @Test("parses only RFC 3339 instants with an explicit offset")
    func instants() {
        #expect(InstantParser.epochMilliseconds("2026-12-30T00:00:00Z") == 1_798_588_800_000)
        #expect(InstantParser.epochMilliseconds("2026-12-30T10:00:00+10:00") == 1_798_588_800_000)
        #expect(InstantParser.epochMilliseconds("2026-12-29T14:30:00-09:30") == 1_798_588_800_000)
        #expect(InstantParser.epochMilliseconds("1970-01-01T00:00:00Z") == 0)
        #expect(InstantParser.epochMilliseconds("1969-12-31T23:59:59.999Z") == -1)
        #expect(InstantParser.epochMilliseconds("1969-12-31T23:59:59.5Z") == -500)
        #expect(InstantParser.epochMilliseconds("2026-12-30T00:00:00.123456Z") == 1_798_588_800_123)
        #expect(InstantParser.epochMilliseconds("2024-02-29T00:00:00Z") == 1_709_164_800_000)
        #expect(InstantParser.epochMilliseconds("9999-12-31T23:59:59Z") == 253_402_300_799_000)
        let rejected = [
            "2026-12-30", "2026-12-30T00:00:00", "2026-12-30 00:00:00Z", "2026-13-30T00:00:00Z",
            " 2026-12-30T00:00:00Z", "2026-12-30T00:00:00Z ", "2026-12-30T00:00:00z", "2026-12-30t00:00:00Z",
            "2026-12-30T00:00:00.Z", "2026-12-30T00:00:00+0100", "2026-12-30T00:00:00+24:00",
            "2026-12-30T00:00:00+00:60", "2026-12-30T25:00:00Z", "2026-12-30T00:60:00Z", "2026-12-30T00:00:60Z",
            "2026-12-00T00:00:00Z", "2026-00-10T00:00:00Z", "", "yesterday", "２０２６-12-30T00:00:00Z",
        ]
        for text in rejected { #expect(InstantParser.epochMilliseconds(text) == nil, "\(text)") }
    }

    @Test("rejects dates that do not exist and the 24:00 hour, which JavaScript's Date.parse accepts")
    func strictCalendar() {
        #expect(InstantParser.epochMilliseconds("2026-02-30T00:00:00Z") == nil)
        #expect(InstantParser.epochMilliseconds("2026-02-29T00:00:00Z") == nil)
        #expect(InstantParser.epochMilliseconds("2026-04-31T00:00:00Z") == nil)
        #expect(InstantParser.epochMilliseconds("2026-12-30T24:00:00Z") == nil)
    }
}
