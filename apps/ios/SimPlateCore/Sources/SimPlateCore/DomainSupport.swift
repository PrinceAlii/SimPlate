import Foundation

// Helpers shared by the domain ports (freshness, rights, flight, annotation). They reproduce
// the comparison and parsing rules of packages/domain-ts so both stacks give the same answers.

/// A string key compared by Unicode scalar values.
///
/// Swift `String` equality and hashing treat canonically equivalent text as equal ("e\u{301}"
/// equals "é"), while TypeScript compares code units. Identifiers, editions and slot labels are
/// compared exactly in both stacks, so dictionaries and sets here use this key.
struct ExactKey: Hashable, Sendable {
    let bytes: [UInt8]

    init(_ text: String) {
        bytes = Array(text.utf8)
    }

    /// One key for several strings. Each part is length-prefixed, so different splits never collide.
    init(parts: [String]) {
        var out: [UInt8] = []
        for part in parts {
            let encoded = Array(part.utf8)
            out.append(contentsOf: Array("\(encoded.count):".utf8))
            out.append(contentsOf: encoded)
        }
        bytes = out
    }
}

/// Equality by Unicode scalar values. See ``ExactKey``. Clients use it to compare ids, slot labels and hashes.
public func exactlyEqual(_ lhs: String, _ rhs: String) -> Bool {
    lhs.utf8.elementsEqual(rhs.utf8)
}

/// The characters JavaScript's `String.prototype.trim` removes.
func isJavaScriptWhitespace(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
        return true
    default:
        return false
    }
}

/// `text.trim()` in JavaScript: removes the same leading and trailing characters.
func trimmedAsJavaScript(_ text: String) -> String {
    let scalars = text.unicodeScalars
    guard let start = scalars.firstIndex(where: { !isJavaScriptWhitespace($0) }) else { return "" }
    let end = scalars.lastIndex(where: { !isJavaScriptWhitespace($0) })!
    return String(scalars[start...end])
}

/// True when `text.trim().length === 0` in JavaScript.
func isBlankAsJavaScriptTrims(_ text: String) -> Bool {
    text.unicodeScalars.allSatisfy(isJavaScriptWhitespace)
}

/// True for ASCII `0-9`, which is what `\d` matches in a JavaScript regular expression.
func isASCIIDigit(_ byte: UInt8) -> Bool {
    byte >= 0x30 && byte <= 0x39
}

/// Proleptic Gregorian calendar arithmetic on whole days, without `Calendar` or a time zone.
enum CivilCalendar {
    /// Days from 1970-01-01 to the given date. Negative before 1970.
    static func daysFromCivil(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yearOfEra = y - era * 400
        let monthIndex = month > 2 ? month - 3 : month + 9
        let dayOfYear = (153 * monthIndex + 2) / 5 + day - 1
        let dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
        return era * 146_097 + dayOfEra - 719_468
    }

    /// The calendar date of a day count from 1970-01-01.
    static func civilFromDays(_ days: Int) -> (year: Int, month: Int, day: Int) {
        let z = days + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let dayOfEra = z - era * 146_097
        let yearOfEra = (dayOfEra - dayOfEra / 1460 + dayOfEra / 36_524 - dayOfEra / 146_096) / 365
        let dayOfYear = dayOfEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let monthIndex = (5 * dayOfYear + 2) / 153
        let day = dayOfYear - (153 * monthIndex + 2) / 5 + 1
        let month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9
        let year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0)
        return (year, month, day)
    }

    static func isLeapYear(_ year: Int) -> Bool {
        (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
    }

    static func daysInMonth(year: Int, month: Int) -> Int {
        switch month {
        case 2: return isLeapYear(year) ? 29 : 28
        case 4, 6, 9, 11: return 30
        default: return 31
        }
    }

    /// True for a real calendar date.
    static func isValid(year: Int, month: Int, day: Int) -> Bool {
        month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year: year, month: month)
    }

    /// Division that rounds toward negative infinity, like `Math.floor(a / b)`.
    static func floorDivide(_ value: Int, by divisor: Int) -> Int {
        let quotient = value / divisor
        return value % divisor != 0 && (value < 0) != (divisor < 0) ? quotient - 1 : quotient
    }
}

/// Reads `count` ASCII digits starting at `index`. `nil` when any byte is not a digit.
func readASCIIDigits(_ bytes: [UInt8], at index: Int, count: Int) -> Int? {
    guard index >= 0, index + count <= bytes.count else { return nil }
    var value = 0
    for offset in 0..<count {
        let byte = bytes[index + offset]
        guard isASCIIDigit(byte) else { return nil }
        value = value * 10 + Int(byte - 0x30)
    }
    return value
}
