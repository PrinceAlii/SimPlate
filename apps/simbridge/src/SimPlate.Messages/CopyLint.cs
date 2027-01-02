using System.Text.RegularExpressions;

namespace SimPlate.Messages;

/// <summary>
/// Copy lint for authored strings (R20, docs/UI_AND_COPY_RULES.md).
/// The TypeScript (copyLint.ts) and Swift (CopyLint.swift) implementations carry the same rules and ids.
/// It flags patterns and does not replace the rendered review.
/// </summary>
public static class CopyLint
{
    public const string Empty = "empty";
    public const string Padded = "padded";
    public const string Exclamation = "exclamation";
    public const string InternalId = "internal-id";
    public const string AiClaim = "ai-claim";
    public const string TrailingPeriodLabel = "trailing-period-label";
    public const string FillerError = "filler-error";
    public const string Emoji = "emoji";

    /// <summary><c>Label</c> is a short control or status text. <c>Message</c> is a complete sentence. <c>Auto</c> treats up to three words as a label.</summary>
    public enum Kind { Auto, Label, Message }

    private const int MaxLabelWords = 3;
    private const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

    private static readonly Regex InternalIdPattern = new(
        @"\b(?:R\d+(?:\.\d+)?|WP\d+|UIC|(?:VC|DR|E2E|REQ)-(?:[A-Z]+-)?\d+|tasks?\s+\d+(?:\.\d+[a-z]?)?|requirements?\s+R?\d+)\b", Options);

    private static readonly Regex AiClaimPattern = new(
        @"\bAI[- ]?(?:powered|driven|enabled|based|assisted|generated)\b|\b(?:artificial intelligence|machine learning|smart|magic(?:al)?|seamless(?:ly)?|effortless(?:ly)?|intelligen(?:t|ce)|supercharge[ds]?|revolutionary|cutting-edge|next-gen(?:eration)?|unlock(?:s|ed)?)\b", Options);

    private static readonly Regex FillerErrorPattern = new(
        @"something went wrong|\boops\b|\bwhoops\b|\buh[- ]oh\b|connection degraded", Options);

    private static bool IsPictograph(int cp) =>
        (cp >= 0x2600 && cp <= 0x27BF) || (cp >= 0x1F000 && cp <= 0x1FAFF)
        || cp == 0x2B50 || cp == 0x2B55 || cp == 0xFE0F;

    private static bool IsShortLabel(string text, Kind kind)
    {
        if (kind == Kind.Label) return true;
        if (kind == Kind.Message) return false;
        var body = text.Trim();
        if (body.EndsWith('.')) body = body[..^1];
        if (body.IndexOfAny(['.', '!', '?']) >= 0) return false;
        return body.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Length <= MaxLabelWords;
    }

    /// <summary>Returns the id of every rule the text breaks. An empty list means no pattern was flagged.</summary>
    public static IReadOnlyList<string> Lint(string text, Kind kind = Kind.Auto)
    {
        var trimmed = text.Trim();
        if (trimmed.Length == 0) return [Empty];
        var found = new List<string>();
        if (text != trimmed) found.Add(Padded);
        if (text.IndexOfAny(['!', '\uFF01']) >= 0) found.Add(Exclamation);
        if (InternalIdPattern.IsMatch(text)) found.Add(InternalId);
        if (AiClaimPattern.IsMatch(text)) found.Add(AiClaim);
        if (trimmed.EndsWith('.') && IsShortLabel(trimmed, kind)) found.Add(TrailingPeriodLabel);
        if (FillerErrorPattern.IsMatch(text)) found.Add(FillerError);
        if (text.EnumerateRunes().Any(r => IsPictograph(r.Value))) found.Add(Emoji);
        return found;
    }
}
