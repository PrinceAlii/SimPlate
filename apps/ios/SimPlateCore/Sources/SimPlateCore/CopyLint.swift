import Foundation

/// Copy lint for authored strings (R20, docs/UI_AND_COPY_RULES.md).
/// The TypeScript (copyLint.ts) and C# (CopyLint.cs) implementations carry the same rules and ids.
/// It flags patterns and does not replace the rendered review.
public enum CopyLint {
    public enum Rule: String, CaseIterable, Sendable {
        case empty
        case padded
        case exclamation
        case internalID = "internal-id"
        case aiClaim = "ai-claim"
        case trailingPeriodLabel = "trailing-period-label"
        case fillerError = "filler-error"
        case emoji
    }

    /// `label` is a short control or status text. `message` is a complete sentence.
    /// `auto` treats up to three words as a label.
    public enum Kind: Sendable { case label, message, auto }

    private static let maxLabelWords = 3

    private static let internalID = regex(
        #"\b(?:R\d+(?:\.\d+)?|WP\d+|UIC|(?:VC|DR|E2E|REQ)-(?:[A-Z]+-)?\d+|tasks?\s+\d+(?:\.\d+[a-z]?)?|requirements?\s+R?\d+)\b"#
    )

    private static let aiClaim = regex(
        #"\bAI[- ]?(?:powered|driven|enabled|based|assisted|generated)\b|\b(?:artificial intelligence|machine learning|smart|magic(?:al)?|seamless(?:ly)?|effortless(?:ly)?|intelligen(?:t|ce)|supercharge[ds]?|revolutionary|cutting-edge|next-gen(?:eration)?|unlock(?:s|ed)?)\b"#
    )

    private static let fillerError = regex(
        #"something went wrong|\boops\b|\bwhoops\b|\buh[- ]oh\b|connection degraded"#)

    private static func regex(_ pattern: String) -> NSRegularExpression {
        // The patterns are constants. A failure here is a programming error caught by the first test run.
        try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }

    private static func matches(_ re: NSRegularExpression, _ text: String) -> Bool {
        re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    private static func isPictograph(_ cp: UInt32) -> Bool {
        (0x2600...0x27BF).contains(cp) || (0x1F000...0x1FAFF).contains(cp)
            || cp == 0x2B50 || cp == 0x2B55 || cp == 0xFE0F
    }

    private static func isShortLabel(_ text: String, _ kind: Kind) -> Bool {
        switch kind {
        case .label: return true
        case .message: return false
        case .auto:
            var body = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if body.hasSuffix(".") { body.removeLast() }
            if body.contains(where: { ".!?".contains($0) }) { return false }
            return body.split(whereSeparator: { $0.isWhitespace }).count <= maxLabelWords
        }
    }

    /// Returns every rule the text breaks. An empty array means no pattern was flagged.
    public static func lint(_ text: String, kind: Kind = .auto) -> [Rule] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return [.empty] }
        var found: [Rule] = []
        if text != trimmed { found.append(.padded) }
        if text.contains(where: { $0 == "!" || $0 == "\u{FF01}" }) { found.append(.exclamation) }
        if matches(internalID, text) { found.append(.internalID) }
        if matches(aiClaim, text) { found.append(.aiClaim) }
        if trimmed.hasSuffix(".") && isShortLabel(trimmed, kind) { found.append(.trailingPeriodLabel) }
        if matches(fillerError, text) { found.append(.fillerError) }
        if text.unicodeScalars.contains(where: { isPictograph($0.value) }) { found.append(.emoji) }
        return found
    }
}
