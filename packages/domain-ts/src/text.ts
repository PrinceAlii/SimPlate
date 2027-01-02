/**
 * Small text helpers that reproduce the Foundation behaviour the Swift core relies on, so the
 * TypeScript and Swift matchers split, trim and order text the same way. Internal to the package.
 * Pure ECMAScript: no DOM, Node or locale-dependent APIs.
 */

const SWIFT_WHITESPACE_AND_NEWLINES = "[\\p{Z}\\t\\n\\v\\f\\r\\u0085]";
const LEADING = new RegExp(`^${SWIFT_WHITESPACE_AND_NEWLINES}+`, "u");
const TRAILING = new RegExp(`${SWIFT_WHITESPACE_AND_NEWLINES}+$`, "u");
const NON_ALPHANUMERIC = /[^\p{L}\p{M}\p{N}]+/u;
const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });

/** `trimmingCharacters(in: .whitespacesAndNewlines)`. JavaScript `trim` differs on U+0085 and U+FEFF. */
export function trimWhitespaceAndNewlines(text: string): string {
  return text.replace(LEADING, "").replace(TRAILING, "");
}

/** `components(separatedBy: CharacterSet.alphanumerics.inverted)` with empty parts removed. */
export function splitOnNonAlphanumerics(text: string): string[] {
  return text.split(NON_ALPHANUMERIC).filter((part) => part.length > 0);
}

/** Swift `String.count` (extended grapheme clusters). */
export function graphemeCount(text: string): number {
  return Array.from(GRAPHEMES.segment(text)).length;
}

/** Swift `Character.isLetter` for a single-character string. */
export function isSingleLetter(text: string): boolean {
  return graphemeCount(text) === 1 && /^\p{L}/u.test(text);
}

/** Orders strings by Unicode scalar value after canonical normalisation, like Swift's `<` on String. */
export function compareText(a: string, b: string): number {
  const left = Array.from(a.normalize("NFC"));
  const right = Array.from(b.normalize("NFC"));
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  if (left.length === right.length) return 0;
  return left.length < right.length ? -1 : 1;
}
