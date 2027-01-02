import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// These modules run in a browser, so src must not use DOM, Node, clock, random or network APIs.
// The scan covers the modules for flights, rights, calibration, chart matching, freshness and
// annotations. The older messages and copy-lint modules are not covered.
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const MODULES = ["text", "calibration", "calibrationPageFrame", "chartMatcher", "rights", "flight", "freshness", "annotation"];

const FORBIDDEN: [string, RegExp][] = [
  ["Node module import", /from\s+["'](?:node:|fs|path|os|crypto|child_process|url|util|buffer|stream)/],
  ["require", /\brequire\s*\(/],
  ["process", /\bprocess\./],
  ["Buffer", /\bBuffer\b/],
  ["DOM global", /\b(?:window|document|navigator)\.|\b(?:localStorage|sessionStorage|indexedDB|HTMLElement)\b/],
  ["network", /\b(?:fetch|XMLHttpRequest|WebSocket)\b/],
  ["timer", /\b(?:setTimeout|setInterval|requestAnimationFrame|queueMicrotask)\b/],
  ["clock", /\b(?:Date\.now|performance\.now|new Date\(\s*\))/],
  ["random", /\bMath\.random\b|\bcrypto\.getRandomValues\b|\brandomUUID\b/],
  ["console", /\bconsole\./],
];

/** Removes comments and string literals so prose and messages do not trip the scan. */
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1").replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');

describe("domain modules are pure", () => {
  for (const name of MODULES) {
    it(`${name}.ts uses no DOM, Node, clock, random or network API`, () => {
      const text = code(readFileSync(join(SRC, `${name}.ts`), "utf8"));
      for (const [label, pattern] of FORBIDDEN) expect(pattern.test(text), `${name}.ts: ${label}`).toBe(false);
    });
  }
});
