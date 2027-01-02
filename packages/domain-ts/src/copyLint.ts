/**
 * Copy lint for authored strings (R20, docs/UI_AND_COPY_RULES.md).
 * The Swift (CopyLint.swift) and C# (CopyLint.cs) implementations carry the same rules and ids.
 * It flags patterns and does not replace the rendered review.
 */

export const LINT_RULES = [
  "empty",
  "padded",
  "exclamation",
  "internal-id",
  "ai-claim",
  "trailing-period-label",
  "filler-error",
  "emoji",
] as const;
export type LintRule = (typeof LINT_RULES)[number];

/** `label` is a short control or status text. `message` is a complete sentence. `auto` treats up to three words as a label. */
export type CopyKind = "label" | "message" | "auto";

const INTERNAL_ID =
  /\b(?:R\d+(?:\.\d+)?|WP\d+|UIC|(?:VC|DR|E2E|REQ)-(?:[A-Z]+-)?\d+|tasks?\s+\d+(?:\.\d+[a-z]?)?|requirements?\s+R?\d+)\b/i;

const AI_CLAIM =
  /\bAI[- ]?(?:powered|driven|enabled|based|assisted|generated)\b|\b(?:artificial intelligence|machine learning|smart|magic(?:al)?|seamless(?:ly)?|effortless(?:ly)?|intelligen(?:t|ce)|supercharge[ds]?|revolutionary|cutting-edge|next-gen(?:eration)?|unlock(?:s|ed)?)\b/i;

const FILLER_ERROR = /something went wrong|\boops\b|\bwhoops\b|\buh[- ]oh\b|connection degraded/i;

const MAX_LABEL_WORDS = 3;

function isPictograph(cp: number): boolean {
  return (
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    cp === 0x2b50 ||
    cp === 0x2b55 ||
    cp === 0xfe0f
  );
}

function hasPictograph(text: string): boolean {
  for (const ch of text) {
    if (isPictograph(ch.codePointAt(0)!)) return true;
  }
  return false;
}

function isShortLabel(text: string, kind: CopyKind): boolean {
  if (kind === "label") return true;
  if (kind === "message") return false;
  const body = text.trim().replace(/\.$/, "");
  if (/[.!?]/.test(body)) return false;
  return body.split(/\s+/).filter(Boolean).length <= MAX_LABEL_WORDS;
}

/** Returns the ids of every rule the text breaks. An empty array means no pattern was flagged. */
export function lintCopy(text: string, kind: CopyKind = "auto"): LintRule[] {
  const found: LintRule[] = [];
  const trimmed = text.trim();
  if (trimmed.length === 0) return ["empty"];
  if (text !== trimmed) found.push("padded");
  if (/[!\uFF01]/.test(text)) found.push("exclamation");
  if (INTERNAL_ID.test(text)) found.push("internal-id");
  if (AI_CLAIM.test(text)) found.push("ai-claim");
  if (trimmed.endsWith(".") && isShortLabel(trimmed, kind)) found.push("trailing-period-label");
  if (FILLER_ERROR.test(text)) found.push("filler-error");
  if (hasPictograph(text)) found.push("emoji");
  return found;
}
