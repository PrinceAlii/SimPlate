import Foundation

// Swift port of packages/importers/src/xml.ts: a minimal XML reader for untrusted input (SimBrief OFP,
// MSFS PLN). Foundation's XMLParser is not used, so the limits and refusals match the TypeScript reader.
//
// It reads elements, attributes, text, CDATA and comments, and nothing else:
// - Any DOCTYPE or other `<!` declaration is rejected, so no entity or DTD is ever defined or fetched.
//   Only the five predefined entities and numeric character references expand, each to one character.
// - Depth, element count, attribute count and name length are capped.
// - Parsing is iterative, so deep nesting cannot overflow the stack.
// - Processing instructions are skipped. Namespaces are not resolved: a prefix stays part of the name.

final class ImportXMLElement {
    let name: String
    let attributes: [String: String]
    var children: [ImportXMLElement] = []
    /// Character data directly inside this element, concatenated.
    var text = ""

    init(name: String, attributes: [String: String]) {
        self.name = name
        self.attributes = attributes
    }

    /// The first direct child with this name.
    func child(_ name: String) -> ImportXMLElement? {
        children.first { exactlyEqual($0.name, name) }
    }

    func children(named name: String) -> [ImportXMLElement] {
        children.filter { exactlyEqual($0.name, name) }
    }

    /// Trimmed text of the first direct child with this name.
    func childText(_ name: String) -> String? {
        child(name).map { trimmedAsJavaScript($0.text) }
    }
}

enum ImportXMLResult {
    case root(ImportXMLElement)
    case failure(ImportIssueCode)
}

enum ImportXML {
    static func parse(_ input: String) -> ImportXMLResult {
        do {
            var reader = try Reader(input)
            return .root(try reader.read())
        } catch let failure as Reader.Failure {
            return .failure(failure.code)
        } catch {
            return .failure(.xmlInvalid)
        }
    }

    private struct Reader {
        struct Failure: Error {
            let code: ImportIssueCode
        }

        private let bytes: [UInt8]
        private var position: Int

        init(_ input: String) throws {
            if input.utf16.count > ImportLimits.maxInputChars { throw Failure(code: .xmlLimitExceeded) }
            for scalar in input.unicodeScalars where Self.isInvalidCharacter(scalar.value) {
                throw Failure(code: .xmlInvalidCharacter)
            }
            bytes = Array(input.utf8)
            // A byte order mark is skipped.
            position = bytes.starts(with: [0xEF, 0xBB, 0xBF]) ? 3 : 0
        }

        /// `[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]`
        private static func isInvalidCharacter(_ value: UInt32) -> Bool {
            value <= 0x08 || value == 0x0B || value == 0x0C || (0x0E...0x1F).contains(value) || value == 0xFFFE
                || value == 0xFFFF
        }

        private static func isXMLCharacter(_ value: UInt32) -> Bool {
            value == 0x9 || value == 0xA || value == 0xD || (0x20...0xD7FF).contains(value)
                || (0xE000...0xFFFD).contains(value) || (0x10000...0x10FFFF).contains(value)
        }

        private func byte(at index: Int) -> UInt8 {
            index >= 0 && index < bytes.count ? bytes[index] : 0
        }

        private func starts(with pattern: String, at index: Int) -> Bool {
            let needle = Array(pattern.utf8)
            guard index + needle.count <= bytes.count else { return false }
            return bytes[index..<index + needle.count].elementsEqual(needle)
        }

        private func find(_ pattern: String, from index: Int) -> Int? {
            let needle = Array(pattern.utf8)
            guard !needle.isEmpty, bytes.count >= needle.count, index <= bytes.count - needle.count else { return nil }
            var i = index
            let last = bytes.count - needle.count
            while i <= last {
                if bytes[i] == needle[0], bytes[i..<i + needle.count].elementsEqual(needle) { return i }
                i += 1
            }
            return nil
        }

        private func indexOfLessThan(from index: Int) -> Int? {
            guard index < bytes.count else { return nil }
            return bytes[index...].firstIndex(of: 0x3C)
        }

        private static func isXMLWhitespace(_ byte: UInt8) -> Bool {
            byte == 0x20 || byte == 0x09 || byte == 0x0D || byte == 0x0A
        }

        private mutating func skipWhitespace() {
            while position < bytes.count, Self.isXMLWhitespace(bytes[position]) { position += 1 }
        }

        /// `[A-Za-z_][A-Za-z0-9_.:-]*`
        private mutating func readName() throws -> String {
            let start = position
            func isStart(_ b: UInt8) -> Bool { (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A) || b == 0x5F }
            guard position < bytes.count, isStart(bytes[position]) else { throw Failure(code: .xmlInvalid) }
            position += 1
            while position < bytes.count {
                let b = bytes[position]
                guard isStart(b) || isASCIIDigit(b) || b == 0x2E || b == 0x3A || b == 0x2D else { break }
                position += 1
            }
            if position - start > ImportLimits.maxXMLNameChars { throw Failure(code: .xmlLimitExceeded) }
            return String(decoding: bytes[start..<position], as: UTF8.self)
        }

        /// Expands predefined entities and numeric references. Any other `&name;` is rejected.
        private func decode(_ range: Range<Int>) throws -> String {
            let raw = bytes[range]
            guard raw.contains(0x26) else { return String(decoding: raw, as: UTF8.self) }
            var out = [UInt8]()
            out.reserveCapacity(raw.count)
            var i = range.lowerBound
            while i < range.upperBound {
                let b = bytes[i]
                guard b == 0x26 else {
                    out.append(b)
                    i += 1
                    continue
                }
                // `&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{0,31});`, otherwise a bare `&`.
                var j = i + 1
                let limit = range.upperBound
                var codePoint: UInt32?
                var named: String?
                if j < limit, bytes[j] == 0x23 {
                    j += 1
                    if j < limit, bytes[j] == 0x78 {
                        j += 1
                        let start = j
                        while j < limit, isHexDigit(bytes[j]) { j += 1 }
                        if (1...6).contains(j - start), j < limit, bytes[j] == 0x3B {
                            codePoint = UInt32(String(decoding: bytes[start..<j], as: UTF8.self), radix: 16)
                        }
                    } else {
                        let start = j
                        while j < limit, isASCIIDigit(bytes[j]) { j += 1 }
                        if (1...7).contains(j - start), j < limit, bytes[j] == 0x3B {
                            codePoint = UInt32(String(decoding: bytes[start..<j], as: UTF8.self), radix: 10)
                        }
                    }
                } else {
                    let start = j
                    if j < limit, isASCIILetter(bytes[j]) {
                        j += 1
                        while j < limit, isASCIILetter(bytes[j]) || isASCIIDigit(bytes[j]) { j += 1 }
                        if j - start <= 32, j < limit, bytes[j] == 0x3B {
                            named = String(decoding: bytes[start..<j], as: UTF8.self)
                        }
                    }
                }
                if let codePoint {
                    guard Self.isXMLCharacter(codePoint), let scalar = Unicode.Scalar(codePoint) else {
                        throw Failure(code: .xmlInvalidCharacter)
                    }
                    out.append(contentsOf: Array(String(Character(scalar)).utf8))
                } else if let named {
                    switch named {
                    case "lt": out.append(0x3C)
                    case "gt": out.append(0x3E)
                    case "amp": out.append(0x26)
                    case "quot": out.append(0x22)
                    case "apos": out.append(0x27)
                    default: throw Failure(code: .xmlEntityNotAllowed)
                    }
                } else {
                    throw Failure(code: .xmlInvalid)
                }
                i = j + 1
            }
            return String(decoding: out, as: UTF8.self)
        }

        private func isHexDigit(_ b: UInt8) -> Bool {
            isASCIIDigit(b) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66)
        }

        private func isASCIILetter(_ b: UInt8) -> Bool {
            (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A)
        }

        mutating func read() throws -> ImportXMLElement {
            var stack: [ImportXMLElement] = []
            var root: ImportXMLElement?
            var elementCount = 0

            func appendText(_ text: String, stack: inout [ImportXMLElement]) throws {
                if let top = stack.last {
                    top.text += text
                } else if !isBlankAsJavaScriptTrims(text) {
                    throw Failure(code: .xmlInvalid)
                }
            }

            // Optional XML declaration, only at the very start.
            if starts(with: "<?xml", at: position), [0x20, 0x09, 0x0D, 0x0A, 0x3F].contains(byte(at: position + 5)) {
                guard let end = find("?>", from: position) else { throw Failure(code: .xmlInvalid) }
                position = end + 2
            }

            while position < bytes.count {
                guard let lt = indexOfLessThan(from: position) else {
                    try appendText(try decode(position..<bytes.count), stack: &stack)
                    break
                }
                if lt > position { try appendText(try decode(position..<lt), stack: &stack) }
                position = lt

                if starts(with: "<!--", at: position) {
                    guard let end = find("-->", from: position + 4) else { throw Failure(code: .xmlInvalid) }
                    position = end + 3
                } else if starts(with: "<![CDATA[", at: position) {
                    guard let end = find("]]>", from: position + 9), !stack.isEmpty else {
                        throw Failure(code: .xmlInvalid)
                    }
                    try appendText(String(decoding: bytes[position + 9..<end], as: UTF8.self), stack: &stack)
                    position = end + 3
                } else if starts(with: "<!", at: position) {
                    throw Failure(code: .xmlDoctypeNotAllowed)
                } else if starts(with: "<?", at: position) {
                    guard let end = find("?>", from: position + 2) else { throw Failure(code: .xmlInvalid) }
                    position = end + 2
                } else if starts(with: "</", at: position) {
                    position += 2
                    let name = try readName()
                    skipWhitespace()
                    guard byte(at: position) == 0x3E else { throw Failure(code: .xmlInvalid) }
                    position += 1
                    guard let top = stack.popLast(), exactlyEqual(top.name, name) else {
                        throw Failure(code: .xmlInvalid)
                    }
                } else {
                    position += 1
                    let name = try readName()
                    var attributes: [String: String] = [:]
                    var attributeCount = 0
                    var selfClosing = false
                    while true {
                        let before = position
                        skipWhitespace()
                        let c = byte(at: position)
                        if c == 0x3E {
                            position += 1
                            break
                        }
                        if c == 0x2F, byte(at: position + 1) == 0x3E {
                            position += 2
                            selfClosing = true
                            break
                        }
                        // Attributes need leading whitespace.
                        if position == before { throw Failure(code: .xmlInvalid) }
                        if attributeCount >= ImportLimits.maxXMLAttributesPerElement {
                            throw Failure(code: .xmlLimitExceeded)
                        }
                        let attributeName = try readName()
                        skipWhitespace()
                        guard byte(at: position) == 0x3D else { throw Failure(code: .xmlInvalid) }
                        position += 1
                        skipWhitespace()
                        let quote = byte(at: position)
                        guard quote == 0x22 || quote == 0x27,
                            let close = bytes[(position + 1)...].firstIndex(of: quote)
                        else { throw Failure(code: .xmlInvalid) }
                        let valueRange = (position + 1)..<close
                        if bytes[valueRange].contains(0x3C) { throw Failure(code: .xmlInvalid) }
                        if attributes[attributeName] != nil { throw Failure(code: .xmlInvalid) }
                        attributes[attributeName] = try decode(valueRange)
                        attributeCount += 1
                        position = close + 1
                    }

                    elementCount += 1
                    if elementCount > ImportLimits.maxXMLElements { throw Failure(code: .xmlLimitExceeded) }
                    let element = ImportXMLElement(name: name, attributes: attributes)
                    if let parent = stack.last {
                        parent.children.append(element)
                    } else if root != nil {
                        throw Failure(code: .xmlInvalid)  // second root element
                    } else {
                        root = element
                    }
                    if !selfClosing {
                        if stack.count >= ImportLimits.maxXMLDepth { throw Failure(code: .xmlLimitExceeded) }
                        stack.append(element)
                    }
                }
            }

            guard stack.isEmpty, let root else { throw Failure(code: .xmlInvalid) }
            return root
        }
    }
}
