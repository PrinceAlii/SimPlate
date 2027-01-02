import Foundation

/// Contract schemas that clients validate. Names match `contracts/schemas/<name>.schema.json`
/// and `contracts/golden/<name>/`.
public enum SchemaName: String, CaseIterable, Sendable {
    case telemetry, pairing, catalog, rights, flight, annotation, manifest, calibration, errors
}

public enum ValidationCode: String, Sendable {
    case unsupportedSchemaVersion = "unsupported_schema_version"
    case invalidDocument = "invalid_document"
}

public enum ValidationResult: Sendable, Equatable {
    case valid
    case invalid(code: ValidationCode, errors: [String])

    public var isValid: Bool { self == .valid }
}

public enum ContractError: Error, Equatable {
    case schemaNotLoaded(String)
    case schemaInvalid(String)
    case unsupportedKeyword(String, at: String)
}

/// Validates documents against the JSON Schema 2020-12 files in `contracts/schemas`.
///
/// This is an interpreter for the keywords those schemas use, not a general validator
/// (DR-0013). Loading throws on any keyword outside that set, on an unresolvable `$ref`,
/// and on an invalid `pattern`, so a schema change that needs more cannot pass silently.
public final class ContractValidator: @unchecked Sendable {
    public static let supportedMajor = "1"

    private static let annotations: Set<String> = [
        "$schema", "$id", "$comment", "title", "description", "default",
    ]
    private static let assertions: Set<String> = [
        "type", "enum", "const", "required", "minimum", "maximum", "exclusiveMinimum",
        "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems",
    ]
    private static let formats: Set<String> = ["date", "date-time"]

    private struct Scope {
        let id: String
        let root: JSONValue
    }

    private let documents: [String: JSONValue]
    private let patterns: [String: NSRegularExpression]

    public convenience init(directory: URL) throws {
        let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
            .filter { $0.hasSuffix(".schema.json") }
            .sorted()
        var docs: [JSONValue] = []
        for n in names {
            docs.append(try JSONValue.parse(Data(contentsOf: directory.appendingPathComponent(n))))
        }
        try self.init(schemaDocuments: docs)
    }

    public init(schemaDocuments: [JSONValue]) throws {
        var docs: [String: JSONValue] = [:]
        for d in schemaDocuments {
            guard case .object(let o) = d, case .string(let id)? = o["$id"] else {
                throw ContractError.schemaInvalid("schema without $id")
            }
            docs[id] = d
        }
        var compiled: [String: NSRegularExpression] = [:]
        for (id, d) in docs {
            try Self.verify(d, scope: Scope(id: id, root: d), at: "#", docs: docs, patterns: &compiled)
        }
        documents = docs
        patterns = compiled
    }

    public static func schemaId(_ name: SchemaName) -> String {
        "https://simplate.app/contracts/\(name.rawValue).schema.json"
    }

    public func validate(_ name: SchemaName, data: Data) throws -> ValidationResult {
        guard let doc = try? JSONValue.parse(data) else {
            return .invalid(code: .invalidDocument, errors: ["/ is not valid JSON"])
        }
        return try validate(name, doc)
    }

    /// An unknown major version is reported before any structural check.
    public func validate(_ name: SchemaName, _ doc: JSONValue) throws -> ValidationResult {
        try validate(schemaId: Self.schemaId(name), doc)
    }

    func validate(schemaId id: String, _ doc: JSONValue) throws -> ValidationResult {
        guard let schema = documents[id] else { throw ContractError.schemaNotLoaded(id) }
        if let major = Self.majorOf(doc), major != Self.supportedMajor {
            return .invalid(code: .unsupportedSchemaVersion, errors: ["major \(major)"])
        }
        var errors: [String] = []
        check(schema, doc, Scope(id: id, root: schema), "", &errors)
        return errors.isEmpty ? .valid : .invalid(code: .invalidDocument, errors: errors)
    }

    /// The major version digits without leading zeros, or nil when there is no `major.minor` string.
    static func majorOf(_ doc: JSONValue) -> String? {
        guard case .object(let o) = doc, case .string(let v)? = o["schemaVersion"] else { return nil }
        let parts = v.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { $0 >= 48 && $0 <= 57 } })
        else { return nil }
        let trimmed = parts[0].drop(while: { $0 == "0" })
        return trimmed.isEmpty ? "0" : String(trimmed)
    }

    // MARK: Schema checks at load time

    private static func verify(
        _ schema: JSONValue, scope: Scope, at loc: String,
        docs: [String: JSONValue], patterns: inout [String: NSRegularExpression]
    ) throws {
        if case .bool = schema { return }
        guard case .object(let o) = schema else { throw ContractError.schemaInvalid("\(loc) is not a schema") }
        for (key, value) in o {
            let here = "\(loc)/\(key)"
            switch key {
            case _ where annotations.contains(key):
                continue
            case "$defs", "properties":
                guard case .object(let m) = value else { throw ContractError.schemaInvalid(here) }
                for (k, s) in m { try verify(s, scope: scope, at: "\(here)/\(k)", docs: docs, patterns: &patterns) }
            case "items", "additionalProperties", "if", "then":
                try verify(value, scope: scope, at: here, docs: docs, patterns: &patterns)
            case "prefixItems", "allOf", "oneOf":
                guard case .array(let a) = value else { throw ContractError.schemaInvalid(here) }
                for (i, s) in a.enumerated() {
                    try verify(s, scope: scope, at: "\(here)/\(i)", docs: docs, patterns: &patterns)
                }
            case "$ref":
                guard case .string(let ref) = value, resolve(ref, from: scope, docs: docs) != nil else {
                    throw ContractError.schemaInvalid("\(here) does not resolve")
                }
            case "pattern":
                guard case .string(let p) = value, let re = try? NSRegularExpression(pattern: ecmaAnchored(p)) else {
                    throw ContractError.schemaInvalid("\(here) is not a valid pattern")
                }
                patterns[p] = re
            case "format":
                guard case .string(let f) = value, formats.contains(f) else {
                    throw ContractError.unsupportedKeyword("format \(value)", at: loc)
                }
            case _ where assertions.contains(key):
                continue
            default:
                throw ContractError.unsupportedKeyword(key, at: loc)
            }
        }
    }

    /// ECMA-262 `$` matches only at the end of input. ICU also matches before a final newline.
    private static func ecmaAnchored(_ p: String) -> String {
        guard p.hasSuffix("$") else { return p }
        let slashes = p.dropLast().reversed().prefix(while: { $0 == "\\" }).count
        return slashes % 2 == 0 ? String(p.dropLast()) + "\\z" : p
    }

    private static func resolve(_ ref: String, from scope: Scope, docs: [String: JSONValue]) -> (JSONValue, Scope)? {
        let halves = ref.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
        let file = String(halves[0])
        let fragment = halves.count > 1 ? String(halves[1]) : ""
        var target = scope
        if !file.isEmpty {
            let id: String
            if file.contains("://") {
                id = file
            } else if let slash = scope.id.lastIndex(of: "/") {
                id = String(scope.id[...slash]) + file
            } else {
                id = file
            }
            guard let doc = docs[id] else { return nil }
            target = Scope(id: id, root: doc)
        }
        var node = target.root
        if fragment.isEmpty { return (node, target) }
        guard fragment.hasPrefix("/") else { return nil }
        for raw in fragment.dropFirst().split(separator: "/", omittingEmptySubsequences: false) {
            let seg = (String(raw).removingPercentEncoding ?? String(raw))
                .replacingOccurrences(of: "~1", with: "/").replacingOccurrences(of: "~0", with: "~")
            switch node {
            case .object(let o):
                guard let next = o[seg] else { return nil }
                node = next
            case .array(let a):
                guard let i = Int(seg), a.indices.contains(i) else { return nil }
                node = a[i]
            default:
                return nil
            }
        }
        return (node, target)
    }

    // MARK: Validation

    private func check(
        _ schema: JSONValue, _ value: JSONValue, _ scope: Scope, _ path: String, _ errors: inout [String]
    ) {
        let at = path.isEmpty ? "/" : path
        if case .bool(let allowed) = schema {
            if !allowed { errors.append("\(at) is not allowed") }
            return
        }
        guard case .object(let o) = schema else { return }
        for (key, arg) in o {
            switch key {
            case "$ref":
                if case .string(let ref) = arg, let (target, s) = Self.resolve(ref, from: scope, docs: documents) {
                    check(target, value, s, path, &errors)
                }
            case "type":
                let wanted: [String]
                switch arg {
                case .string(let s): wanted = [s]
                case .array(let a): wanted = a.compactMap { if case .string(let s) = $0 { s } else { nil } }
                default: wanted = []
                }
                if !wanted.contains(where: { Self.isType(value, $0) }) {
                    errors.append("\(at) must be \(wanted.joined(separator: " or "))")
                }
            case "enum":
                if case .array(let a) = arg, !a.contains(value) {
                    errors.append("\(at) must be one of the allowed values")
                }
            case "const":
                if arg != value { errors.append("\(at) must equal the constant") }
            case "required":
                if case .object(let obj) = value, case .array(let names) = arg {
                    for case .string(let n) in names where obj[n] == nil {
                        errors.append("\(at) must have property \(n)")
                    }
                }
            case "properties":
                if case .object(let obj) = value, case .object(let props) = arg {
                    for (k, sub) in props {
                        if let v = obj[k] { check(sub, v, scope, "\(path)/\(k)", &errors) }
                    }
                }
            case "additionalProperties":
                if case .object(let obj) = value {
                    var known: Set<String> = []
                    if case .object(let props)? = o["properties"] { known = Set(props.keys) }
                    for (k, v) in obj where !known.contains(k) {
                        if case .bool(false) = arg {
                            errors.append("\(at) must not have additional property \(k)")
                        } else {
                            check(arg, v, scope, "\(path)/\(k)", &errors)
                        }
                    }
                }
            case "prefixItems":
                if case .array(let items) = value, case .array(let subs) = arg {
                    for (i, sub) in subs.enumerated() where i < items.count {
                        check(sub, items[i], scope, "\(path)/\(i)", &errors)
                    }
                }
            case "items":
                if case .array(let items) = value {
                    var start = 0
                    if case .array(let p)? = o["prefixItems"] { start = p.count }
                    if start < items.count {
                        for i in start..<items.count {
                            if case .bool(false) = arg {
                                errors.append("\(path)/\(i) is not allowed")
                            } else {
                                check(arg, items[i], scope, "\(path)/\(i)", &errors)
                            }
                        }
                    }
                }
            case "minItems":
                if case .array(let a) = value, case .number(let n) = arg, Double(a.count) < n {
                    errors.append("\(at) has too few items")
                }
            case "maxItems":
                if case .array(let a) = value, case .number(let n) = arg, Double(a.count) > n {
                    errors.append("\(at) has too many items")
                }
            case "minLength":
                if case .string(let s) = value, case .number(let n) = arg, Double(s.unicodeScalars.count) < n {
                    errors.append("\(at) is too short")
                }
            case "maxLength":
                if case .string(let s) = value, case .number(let n) = arg, Double(s.unicodeScalars.count) > n {
                    errors.append("\(at) is too long")
                }
            case "pattern":
                if case .string(let s) = value, case .string(let p) = arg, let re = patterns[p],
                    re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) == nil
                {
                    errors.append("\(at) does not match the pattern")
                }
            case "format":
                if case .string(let s) = value, case .string(let f) = arg, !Self.isFormat(s, f) {
                    errors.append("\(at) is not a valid \(f)")
                }
            case "minimum":
                if case .number(let v) = value, case .number(let n) = arg, v < n {
                    errors.append("\(at) is below the minimum")
                }
            case "maximum":
                if case .number(let v) = value, case .number(let n) = arg, v > n {
                    errors.append("\(at) is above the maximum")
                }
            case "exclusiveMinimum":
                if case .number(let v) = value, case .number(let n) = arg, v <= n {
                    errors.append("\(at) must be above the exclusive minimum")
                }
            case "exclusiveMaximum":
                if case .number(let v) = value, case .number(let n) = arg, v >= n {
                    errors.append("\(at) must be below the exclusive maximum")
                }
            case "allOf":
                if case .array(let subs) = arg { for s in subs { check(s, value, scope, path, &errors) } }
            case "oneOf":
                if case .array(let subs) = arg {
                    let passing = subs.filter { sub in
                        var e: [String] = []
                        check(sub, value, scope, path, &e)
                        return e.isEmpty
                    }.count
                    if passing != 1 { errors.append("\(at) must match exactly one alternative, matched \(passing)") }
                }
            case "if":
                var e: [String] = []
                check(arg, value, scope, path, &e)
                if e.isEmpty, let then = o["then"] { check(then, value, scope, path, &errors) }
            default:
                break
            }
        }
    }

    private static func isType(_ v: JSONValue, _ t: String) -> Bool {
        switch (v, t) {
        case (.null, "null"), (.bool, "boolean"), (.string, "string"), (.array, "array"), (.object, "object"),
            (.number, "number"):
            return true
        case (.number(let d), "integer"):
            return d.isFinite && d == d.rounded()
        default:
            return false
        }
    }

    // MARK: Formats (RFC 3339)

    private static func isFormat(_ s: String, _ format: String) -> Bool {
        let b = Array(s.utf8)
        switch format {
        case "date": return b.count == 10 && isDate(b)
        case "date-time": return isDateTime(b)
        default: return false
        }
    }

    private static func digits(_ b: [UInt8], _ start: Int, _ n: Int) -> Int? {
        guard start + n <= b.count else { return nil }
        var v = 0
        for i in start..<(start + n) {
            guard b[i] >= 48 && b[i] <= 57 else { return nil }
            v = v * 10 + Int(b[i] - 48)
        }
        return v
    }

    private static func isDate(_ b: [UInt8]) -> Bool {
        guard b.count >= 10, b[4] == 45, b[7] == 45,
            let y = digits(b, 0, 4), let m = digits(b, 5, 2), let d = digits(b, 8, 2),
            (1...12).contains(m)
        else { return false }
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        let days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
        return (1...days).contains(d)
    }

    private static func isDateTime(_ b: [UInt8]) -> Bool {
        guard b.count >= 20, isDate(Array(b[0..<10])), b[10] == 84 || b[10] == 116,
            let hh = digits(b, 11, 2), b[13] == 58, let mm = digits(b, 14, 2), b[16] == 58,
            let ss = digits(b, 17, 2), hh <= 23, mm <= 59, ss <= 60
        else { return false }
        var i = 19
        if b[i] == 46 {
            i += 1
            let start = i
            while i < b.count, b[i] >= 48, b[i] <= 57 { i += 1 }
            if i == start { return false }
        }
        guard i < b.count else { return false }
        if b[i] == 90 || b[i] == 122 { return i + 1 == b.count }
        guard b[i] == 43 || b[i] == 45, b.count == i + 6, b[i + 3] == 58,
            let oh = digits(b, i + 1, 2), let om = digits(b, i + 4, 2)
        else { return false }
        return oh <= 23 && om <= 59
    }
}
