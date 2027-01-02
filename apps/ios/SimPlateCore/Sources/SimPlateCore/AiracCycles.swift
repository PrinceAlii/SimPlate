import Foundation

// Swift port of the AIRAC cycle rules in packages/domain-ts/src/flight.ts.
// Golden vectors: contracts/testdata/flight (cycleVectors, airacDateVectors).

public enum CycleName: String, CaseIterable, Sendable {
    case route
    case chart
    case simulator
}

/// `a` compared with `b`. `unknown` when either cycle is missing or is not an AIRAC cycle.
public enum CycleRelation: String, Codable, Sendable {
    case same
    case newer
    case older
    case unknown
}

public struct CyclePair: Equatable, Sendable {
    public var a: CycleName
    public var b: CycleName
    public var relation: CycleRelation

    public init(a: CycleName, b: CycleName, relation: CycleRelation) {
        self.a = a
        self.b = b
        self.relation = relation
    }
}

public struct CycleComparison: Equatable, Sendable {
    /// The cycles as given, for display. Absent when not known.
    public var cycles: FlightCycles
    /// Route with chart, route with simulator, chart with simulator.
    public var pairs: [CyclePair]
    /// At least one pair is comparable and differs.
    public var mismatch: Bool
}

public enum AiracCycles {
    private static let maxCyclesPerYear = 14
    private static let daysPerCycle = 28
    /// AIRAC 2001 took effect on 2020-01-02. Every cycle is 28 days.
    private static let anchorDay = CivilCalendar.daysFromCivil(year: 2020, month: 1, day: 2)
    private static let pairs: [(CycleName, CycleName)] = [(.route, .chart), (.route, .simulator), (.chart, .simulator)]

    /// `(year, number)` of an AIRAC identifier such as `2613`, or `nil`. The number is 01 to 14.
    public static func parse(_ cycle: String) -> (year: Int, number: Int)? {
        let bytes = Array(cycle.utf8)
        guard bytes.count == 4, let year = readASCIIDigits(bytes, at: 0, count: 2),
            let number = readASCIIDigits(bytes, at: 2, count: 2), number >= 1, number <= maxCyclesPerYear
        else { return nil }
        return (year, number)
    }

    /// Compares two AIRAC identifiers. Identifiers in other formats, such as an edition label, are `unknown`.
    public static func compare(_ a: String?, _ b: String?) -> CycleRelation {
        guard let a, let b, let left = parse(a), let right = parse(b) else { return .unknown }
        if left.year != right.year { return left.year > right.year ? .newer : .older }
        if left.number == right.number { return .same }
        return left.number > right.number ? .newer : .older
    }

    /// Compares the route, chart and simulator cycles pairwise. A mismatch is exposed, never corrected.
    public static func compare(_ cycles: FlightCycles) -> CycleComparison {
        let compared = pairs.map { CyclePair(a: $0.0, b: $0.1, relation: compare(cycles[$0.0], cycles[$0.1])) }
        return CycleComparison(
            cycles: cycles,
            pairs: compared,
            mismatch: compared.contains { $0.relation == .newer || $0.relation == .older }
        )
    }

    /// The AIRAC cycle in effect on a calendar date (`YYYY-MM-DD`, UTC). `nil` for anything else.
    ///
    /// Years before 0100 return `nil`, as the TypeScript version does: JavaScript's `Date.UTC` reads
    /// those years as 19xx and the date check then fails.
    public static func cycle(ofDate date: String) -> String? {
        let bytes = Array(date.utf8)
        guard bytes.count == 10, let year = readASCIIDigits(bytes, at: 0, count: 4), bytes[4] == 0x2D,
            let month = readASCIIDigits(bytes, at: 5, count: 2), bytes[7] == 0x2D,
            let day = readASCIIDigits(bytes, at: 8, count: 2),
            year >= 100, CivilCalendar.isValid(year: year, month: month, day: day)
        else { return nil }

        let days = CivilCalendar.daysFromCivil(year: year, month: month, day: day)
        let effectiveDay = anchorDay + CivilCalendar.floorDivide(days - anchorDay, by: daysPerCycle) * daysPerCycle
        let cycleYear = CivilCalendar.civilFromDays(effectiveDay).year
        // The first cycle of a year is the first cycle that takes effect on or after 1 January.
        let yearStart = CivilCalendar.daysFromCivil(year: cycleYear, month: 1, day: 1)
        let firstDay = anchorDay + ceilDivide(yearStart - anchorDay, by: daysPerCycle) * daysPerCycle
        let index = (effectiveDay - firstDay) / daysPerCycle + 1
        return twoDigits(cycleYear % 100) + twoDigits(index)
    }

    private static func ceilDivide(_ value: Int, by divisor: Int) -> Int {
        -CivilCalendar.floorDivide(-value, by: divisor)
    }

    private static func twoDigits(_ value: Int) -> String {
        value < 10 ? "0\(value)" : "\(value)"
    }
}

extension Flight {
    /// The flight's cycles compared pairwise. The route cycle falls back to the imported route's
    /// AIRAC cycle when `cycles.route` is absent.
    public func compareCycles() -> CycleComparison {
        var cycles = self.cycles ?? FlightCycles()
        if cycles.route == nil, let imported = route.airacCycle { cycles.route = imported }
        return AiracCycles.compare(cycles)
    }
}
