import Foundation

// Swift port of packages/importers/src/fields.ts and tree.ts: checks and normalisers for values read from
// untrusted files. Each returns nil when the value is unusable. The rules follow the TypeScript code, which
// compares ASCII classes and trims as JavaScript does.

enum ImportFields {
    // MARK: Identifiers and labels

    /// `^[A-Z]{4}$` after trim and upper-casing.
    static func normaliseICAO(_ value: JSONValue?) -> String? {
        guard case .string(let text)? = value else { return nil }
        let upper = trimmedAsJavaScript(text).uppercased()
        let bytes = Array(upper.utf8)
        return bytes.count == 4 && bytes.allSatisfy(isASCIIUpper) ? upper : nil
    }

    static func normaliseICAO(_ text: String) -> String? {
        normaliseICAO(.string(text))
    }

    /// `^[0-9]{4}$`. A whole JSON number is read as its digits.
    static func normaliseCycle(_ value: JSONValue?) -> String? {
        var text: String
        switch value {
        case .number(let number)?:
            guard let integer = integralText(number) else { return nil }
            text = integer
        case .string(let string)?:
            text = string
        default:
            return nil
        }
        text = trimmedAsJavaScript(text)
        let bytes = Array(text.utf8)
        return bytes.count == 4 && bytes.allSatisfy(isASCIIDigit) ? text : nil
    }

    static func normaliseCycle(_ text: String) -> String? {
        normaliseCycle(.string(text))
    }

    /// A runway such as `34L`. Accepts `RWY 34L` and `4`, which becomes `04`.
    static func normaliseRunway(_ value: JSONValue?) -> String? {
        guard case .string(let text)? = value else { return nil }
        return normaliseRunway(text)
    }

    static func normaliseRunway(_ text: String) -> String? {
        var scalars = Array(trimmedAsJavaScript(text).uppercased().unicodeScalars)
        // `^RWY\s*`
        if scalars.count >= 3, scalars[0] == "R", scalars[1] == "W", scalars[2] == "Y" {
            var index = 3
            while index < scalars.count, isJavaScriptWhitespace(scalars[index]) { index += 1 }
            scalars.removeFirst(index)
        }
        var bytes = scalars.map { $0.value < 0x80 ? UInt8($0.value) : 0xFF }
        // `^[1-9][LRC]?$` gets a leading zero.
        if bytes.count >= 1, bytes.count <= 2, (0x31...0x39).contains(bytes[0]),
            bytes.count == 1 || isRunwaySide(bytes[1])
        {
            bytes.insert(0x30, at: 0)
        }
        // `^(0[1-9]|[12][0-9]|3[0-6])[LRC]?$`
        guard bytes.count == 2 || bytes.count == 3 else { return nil }
        let number = readASCIIDigits(bytes, at: 0, count: 2)
        guard let number, number >= 1, number <= 36 else { return nil }
        if bytes.count == 3, !isRunwaySide(bytes[2]) { return nil }
        return String(decoding: bytes, as: UTF8.self)
    }

    /// An imported label kept as data: invisible and bidirectional formatting characters removed, control
    /// characters replaced by a space, trimmed and capped at `max` code points.
    static func cleanLabel(_ value: JSONValue?, max: Int = ImportLimits.maxLabelChars) -> String? {
        guard case .string(let text)? = value else { return nil }
        return cleanLabel(text, max: max)
    }

    static func cleanLabel(_ text: String?, max: Int = ImportLimits.maxLabelChars) -> String? {
        guard let text else { return nil }
        var kept = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            if isInvisible(scalar) { continue }
            kept.append(isControl(scalar) ? " " : scalar)
        }
        let trimmed = trimmedAsJavaScript(String(kept))
        if trimmed.isEmpty { return nil }
        return String(String.UnicodeScalarView(trimmed.unicodeScalars.prefix(max)))
    }

    /// A short excerpt of an untrusted string or number for `ImportIssue.detail`.
    static func excerpt(_ value: JSONValue?) -> String? {
        switch value {
        case .string(let text)?: return cleanLabel(text, max: 24)
        case .number(let number)?: return cleanLabel(javaScriptNumberText(number), max: 24)
        default: return nil
        }
    }

    // MARK: Numbers and positions

    /// A finite number, or a string that holds one (`^[+-]?(\d+\.?\d*|\.\d+)$` after trim).
    static func finiteNumber(_ value: JSONValue?) -> Double? {
        switch value {
        case .number(let number)?:
            return number.isFinite ? number : nil
        case .string(let text)?:
            let trimmed = trimmedAsJavaScript(text)
            guard isPlainDecimal(Array(trimmed.utf8)) else { return nil }
            // `Number("5.")` is 5 and `Number(".5")` is 0.5. Swift reads both the same way.
            return Double(trimmed)
        default:
            return nil
        }
    }

    static func latLon(_ lat: JSONValue?, _ lon: JSONValue?) -> (lat: Double, lon: Double)? {
        guard let a = finiteNumber(lat), let b = finiteNumber(lon) else { return nil }
        if a < -90 || a > 90 || b < -180 || b > 180 { return nil }
        return (a, b)
    }

    static func latLon(_ lat: Double, _ lon: Double) -> (lat: Double, lon: Double)? {
        latLon(.number(lat), .number(lon))
    }

    // MARK: Context

    /// `^[A-Za-z0-9_-]{6,64}$`
    static func isFlightId(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        return (6...64).contains(bytes.count)
            && bytes.allSatisfy { isASCIIDigit($0) || isASCIIUpper($0) || isASCIILower($0) || $0 == 0x5F || $0 == 0x2D }
    }

    /// RFC 3339 date-time with an offset, as `packages/importers` accepts it. JavaScript's `Date.parse` takes a
    /// day that the month does not have (31 February) and refuses a leap second (seconds 60), so this does too.
    static func isDateTime(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        guard text.utf16.count <= 40, bytes.count >= 20,
            let year = readASCIIDigits(bytes, at: 0, count: 4), bytes[4] == 0x2D,
            let month = readASCIIDigits(bytes, at: 5, count: 2), bytes[7] == 0x2D,
            let day = readASCIIDigits(bytes, at: 8, count: 2), bytes[10] == 0x54 || bytes[10] == 0x74,
            let hour = readASCIIDigits(bytes, at: 11, count: 2), bytes[13] == 0x3A,
            let minute = readASCIIDigits(bytes, at: 14, count: 2), bytes[16] == 0x3A,
            let second = readASCIIDigits(bytes, at: 17, count: 2)
        else { return false }
        _ = year
        guard (1...12).contains(month), (1...31).contains(day), hour <= 23, minute <= 59, second <= 59 else {
            return false
        }
        var index = 19
        if bytes[index] == 0x2E {
            index += 1
            let digitsStart = index
            while index < bytes.count, isASCIIDigit(bytes[index]) { index += 1 }
            if index == digitsStart { return false }
        }
        guard index < bytes.count else { return false }
        if bytes[index] == 0x5A || bytes[index] == 0x7A { return index + 1 == bytes.count }
        guard bytes[index] == 0x2B || bytes[index] == 0x2D, bytes.count == index + 6,
            let offsetHour = readASCIIDigits(bytes, at: index + 1, count: 2), bytes[index + 3] == 0x3A,
            let offsetMinute = readASCIIDigits(bytes, at: index + 4, count: 2)
        else { return false }
        return offsetHour <= 23 && offsetMinute <= 59
    }

    /// Checks the caller-supplied context. Returns errors, or none when it is usable.
    static func checkContext(_ context: ImportContext) -> [ImportIssue] {
        var errors: [ImportIssue] = []
        if !isFlightId(context.flightId) { errors.append(ImportIssue(.flightIdInvalid, path: "flightId")) }
        if !isDateTime(context.importedAt) { errors.append(ImportIssue(.importedAtInvalid, path: "importedAt")) }
        if let cycle = context.airacCycle, normaliseCycle(cycle) == nil {
            errors.append(ImportIssue(.cycleInvalid, path: "airacCycle"))
        }
        return errors
    }

    /// Input-size check shared by every text importer.
    static func checkText(_ text: String) -> ImportIssue? {
        if text.utf16.count > ImportLimits.maxInputChars { return ImportIssue(.inputTooLarge) }
        if isBlankAsJavaScriptTrims(text) { return ImportIssue(.inputEmpty) }
        return nil
    }

    // MARK: Character classes

    private static func isASCIIUpper(_ byte: UInt8) -> Bool { byte >= 0x41 && byte <= 0x5A }
    private static func isASCIILower(_ byte: UInt8) -> Bool { byte >= 0x61 && byte <= 0x7A }
    private static func isRunwaySide(_ byte: UInt8) -> Bool { byte == 0x4C || byte == 0x52 || byte == 0x43 }

    /// Zero-width and bidirectional formatting characters can make a label read differently from its content.
    private static func isInvisible(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x200B...0x200F, 0x202A...0x202E, 0x2060...0x2064, 0x2066...0x2069, 0xFEFF: return true
        default: return false
        }
    }

    private static func isControl(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x00...0x1F, 0x7F...0x9F, 0x2028, 0x2029: return true
        default: return false
        }
    }

    /// `^[+-]?(\d+\.?\d*|\.\d+)$`
    private static func isPlainDecimal(_ bytes: [UInt8]) -> Bool {
        var index = 0
        if index < bytes.count, bytes[index] == 0x2B || bytes[index] == 0x2D { index += 1 }
        let wholeStart = index
        while index < bytes.count, isASCIIDigit(bytes[index]) { index += 1 }
        let whole = index - wholeStart
        if whole > 0 {
            if index < bytes.count, bytes[index] == 0x2E {
                index += 1
                while index < bytes.count, isASCIIDigit(bytes[index]) { index += 1 }
            }
            return index == bytes.count
        }
        guard index < bytes.count, bytes[index] == 0x2E else { return false }
        index += 1
        let fractionStart = index
        while index < bytes.count, isASCIIDigit(bytes[index]) { index += 1 }
        return index > fractionStart && index == bytes.count
    }

    /// The digits of a whole number below 1e21, as `String(number)` prints it. `nil` for a fraction.
    private static func integralText(_ number: Double) -> String? {
        guard number.isFinite, number == number.rounded(), abs(number) < 1e21 else { return nil }
        return number == 0 ? "0" : String(format: "%.0f", number)
    }

    /// `String(number)` for the values a file can hold. Whole numbers print without a fraction.
    private static func javaScriptNumberText(_ number: Double) -> String {
        if let integer = integralText(number) { return integer }
        return "\(number)"
    }
}

// MARK: - Untrusted tree access

/// Read-only access to untrusted parsed data (decoded JSON or converted XML). Only own keys are read.
enum ImportTree {
    static func record(_ value: JSONValue?) -> [String: JSONValue]? {
        if case .object(let fields)? = value { return fields }
        return nil
    }

    static func prop(_ value: JSONValue?, _ key: String) -> JSONValue? {
        record(value)?[key]
    }

    /// An array as it is, a lone value as a one-item list, and nothing, null or an empty string as an empty list.
    static func list(_ value: JSONValue?) -> [JSONValue] {
        switch value {
        case .array(let items)?: return items
        case nil, .null?, .string("")?: return []
        case let other?: return [other]
        }
    }

    /// Converts an XML element to the shape JSON consumers expect: an element with children becomes an object
    /// (a repeated child name becomes an array) and a leaf becomes its trimmed text. Attributes and mixed text
    /// are dropped.
    static func value(of element: ImportXMLElement) -> JSONValue {
        if element.children.isEmpty { return .string(trimmedAsJavaScript(element.text)) }
        var out: [String: JSONValue] = [:]
        for child in element.children {
            let converted = value(of: child)
            switch out[child.name] {
            case nil: out[child.name] = converted
            case .array(let items)?: out[child.name] = .array(items + [converted])
            case let previous?: out[child.name] = .array([previous, converted])
            }
        }
        return .object(out)
    }
}
