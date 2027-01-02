import Foundation

// Swift port of packages/domain-ts/src/freshness.ts. Golden vectors: contracts/testdata/freshness.

/// How current a timestamped reading is. The boundary belongs to the more degraded state.
public enum DataFreshness: String, CaseIterable, Sendable {
    case fresh
    case stale
    case expired
}

/// Age thresholds for one kind of feed. What each state means on screen is the caller's decision.
public struct DataFreshnessPolicy: Equatable, Sendable {
    /// Age at which a reading becomes stale. Greater than 0.
    public var staleAfterMs: Double
    /// Age at which a reading expires. Not less than `staleAfterMs`.
    public var expiredAfterMs: Double

    public init(staleAfterMs: Double, expiredAfterMs: Double) {
        self.staleAfterMs = staleAfterMs
        self.expiredAfterMs = expiredAfterMs
    }

    /// Indicative test defaults for own-aircraft telemetry: live under 2 s, stale from 2 s, hidden
    /// from 10 s. To be replaced by measured values.
    public static let telemetry = DataFreshnessPolicy(staleAfterMs: 2000, expiredAfterMs: 10_000)

    /// Both thresholds are finite, `staleAfterMs` is above 0 and `expiredAfterMs` is not below it.
    public var isValid: Bool {
        staleAfterMs.isFinite && staleAfterMs > 0 && expiredAfterMs.isFinite && expiredAfterMs >= staleAfterMs
    }

    /// Classifies an age in milliseconds. An invalid policy or an unknown age is `expired`.
    public func classify(ageMs: Double) -> DataFreshness {
        if !isValid || ageMs.isNaN || ageMs == -.infinity { return .expired }
        if ageMs >= expiredAfterMs { return .expired }
        if ageMs >= staleAfterMs { return .stale }
        return .fresh
    }
}

/// The freshness of one reading, with the age to show.
public struct DataFreshnessReading: Equatable, Sendable {
    public var state: DataFreshness
    /// Whole-millisecond age, clamped at 0. `nil` when it cannot be known.
    public var ageMs: Int?
    /// Whole seconds, rounded down, for "8 seconds old" wording. `nil` when the age is unknown.
    public var ageSeconds: Int?
    /// The observation time is later than now. The age reads as 0.
    public var futureDated: Bool

    public init(state: DataFreshness, ageMs: Int?, ageSeconds: Int?, futureDated: Bool) {
        self.state = state
        self.ageMs = ageMs
        self.ageSeconds = ageSeconds
        self.futureDated = futureDated
    }

    /// An age that cannot be known reads as expired, never as current.
    public static let unknown = DataFreshnessReading(state: .expired, ageMs: nil, ageSeconds: nil, futureDated: false)

    /// Freshness from an age in milliseconds. Telemetry must pass a monotonic age, not a wall-clock one.
    /// Ages beyond `Int.max` milliseconds are reported as `Int.max`.
    public init(ageMs: Double, policy: DataFreshnessPolicy) {
        guard ageMs.isFinite else {
            self = .unknown
            return
        }
        let futureDated = ageMs < 0
        let clamped = futureDated ? 0 : ageMs.rounded(.down)
        self.init(
            state: policy.classify(ageMs: clamped),
            ageMs: Self.wholeNumber(clamped),
            ageSeconds: Self.wholeNumber((clamped / 1000).rounded(.down)),
            futureDated: futureDated
        )
    }

    /// Freshness of a report observed at an RFC 3339 timestamp, judged at `nowMs` (epoch milliseconds).
    /// A timestamp that is not RFC 3339 with an explicit offset reads as expired.
    public init(observedAt: String, nowMs: Double, policy: DataFreshnessPolicy) {
        guard let observedMs = InstantParser.epochMilliseconds(observedAt), nowMs.isFinite else {
            self = .unknown
            return
        }
        self.init(ageMs: nowMs - Double(observedMs), policy: policy)
    }

    private static func wholeNumber(_ value: Double) -> Int {
        value >= 9.2e18 ? Int.max : Int(value)
    }
}

/// Parses the timestamps the contracts use.
public enum InstantParser {
    /// Epoch milliseconds for an RFC 3339 date-time with `Z` or a numeric offset, such as
    /// `2026-12-30T10:00:00+10:00`. `nil` for anything else, so a zone-less string is never read in
    /// the device's zone. Fractional seconds count to the millisecond and extra digits are cut.
    ///
    /// The date must exist, the hour is 00 to 23, minutes and seconds are 00 to 59 and the offset
    /// is at most 23:59.
    public static func epochMilliseconds(_ text: String) -> Int? {
        let bytes = Array(text.utf8)
        // YYYY-MM-DDTHH:MM:SS
        guard bytes.count >= 20,
            let year = readASCIIDigits(bytes, at: 0, count: 4), bytes[4] == 0x2D,
            let month = readASCIIDigits(bytes, at: 5, count: 2), bytes[7] == 0x2D,
            let day = readASCIIDigits(bytes, at: 8, count: 2), bytes[10] == 0x54,
            let hour = readASCIIDigits(bytes, at: 11, count: 2), bytes[13] == 0x3A,
            let minute = readASCIIDigits(bytes, at: 14, count: 2), bytes[16] == 0x3A,
            let second = readASCIIDigits(bytes, at: 17, count: 2)
        else { return nil }

        var index = 19
        var fractionMs = 0
        if bytes[index] == 0x2E {
            index += 1
            let start = index
            while index < bytes.count, isASCIIDigit(bytes[index]) { index += 1 }
            let digits = index - start
            guard digits > 0 else { return nil }
            for position in 0..<3 {
                let digit = position < digits ? Int(bytes[start + position] - 0x30) : 0
                fractionMs = fractionMs * 10 + digit
            }
        }

        var offsetSeconds = 0
        guard index < bytes.count else { return nil }
        if bytes[index] == 0x5A {
            index += 1
        } else if bytes[index] == 0x2B || bytes[index] == 0x2D {
            let sign = bytes[index] == 0x2B ? 1 : -1
            guard index + 6 == bytes.count,
                let offsetHour = readASCIIDigits(bytes, at: index + 1, count: 2), bytes[index + 3] == 0x3A,
                let offsetMinute = readASCIIDigits(bytes, at: index + 4, count: 2),
                offsetHour <= 23, offsetMinute <= 59
            else { return nil }
            offsetSeconds = sign * (offsetHour * 3600 + offsetMinute * 60)
            index += 6
        } else {
            return nil
        }
        guard index == bytes.count,
            CivilCalendar.isValid(year: year, month: month, day: day),
            hour <= 23, minute <= 59, second <= 59
        else { return nil }

        let days = CivilCalendar.daysFromCivil(year: year, month: month, day: day)
        let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offsetSeconds
        return seconds * 1000 + fractionMs
    }
}
