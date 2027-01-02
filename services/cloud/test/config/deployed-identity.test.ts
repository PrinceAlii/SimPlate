import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";

// The deployed Worker is whatever src/index.ts reaches. These checks fail if the test identity verifier, or
// anything outside src and the contract schema files, can be reached from it, or if a configuration could switch
// it on. The test implementation is in test/support/accounts.ts.

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repo = join(root, "..", "..");
const src = join(root, "src");
const schemas = join(repo, "contracts", "schemas");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sourceFiles(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
}

/** Every file that a relative import reaches from the entry point, including dynamic imports. */
function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!file.endsWith(".ts")) return;
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:from|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const target = resolve(dirname(file), m[1] ?? "");
      visit(target.endsWith(".json") ? target : `${target}.ts`);
    }
  };
  visit(entry);
  return seen;
}

describe("deployed identity verification", () => {
  it("reaches nothing outside src and the contract schemas from the Worker entry point", () => {
    const files = [...reachable(join(src, "index.ts"))];
    expect(files.length).toBeGreaterThan(30);
    for (const file of files) {
      const rel = relative(root, file);
      const inside = file.startsWith(`${src}/`) || file.startsWith(`${schemas}/`);
      expect(inside, rel).toBe(true);
    }
  });

  it("contains no test verifier, test proof or test marker in src", () => {
    for (const file of sourceFiles(src)) {
      const text = readFileSync(file, "utf8");
      expect(text, relative(root, file)).not.toMatch(/SIMPLATE_TEST_IDENTITY|test-vatsim|testVatsimVerifier|RecordingMailer|from ["'][./]*test\//);
    }
  });

  it("builds the deployed verifiers only from the unconfigured VATSIM verifier and the email code service", () => {
    const composition = readFileSync(join(src, "routes", "accounts.ts"), "utf8");
    expect(composition).toContain("vatsim_connect: unconfiguredVerifier");
    expect(composition).toContain("mailer: unconfiguredMailer");
    expect(composition).not.toMatch(/env\.[A-Z_]*(TEST|ALLOW|BYPASS|FAKE|MOCK)/);
  });

  it("offers no variable or secret that could enable a test mode, in any environment", () => {
    for (const environment of ["dev", "staging", "production"]) {
      const resolved = unstable_readConfig({ config: join(root, "wrangler.jsonc"), env: environment }, {});
      expect(Object.keys(resolved.vars).sort(), environment).toEqual(["ENVIRONMENT"]);
    }
    const env = readFileSync(join(src, "env.ts"), "utf8");
    const declared = [...env.matchAll(/^\s+([A-Z_]+)\??:/gm)].map((m) => m[1]);
    expect(declared.sort()).toEqual(["AUTH_SECRET", "DB", "ENVIRONMENT", "MATCH_BUDGET", "PACKS", "PAIR_RELAY", "PROVIDER_GATE"]);
  });
});

describe("chart files", () => {
  it("are never read, stored or forwarded by account and sync code", () => {
    const scanned = [...sourceFiles(join(src, "sync")), ...sourceFiles(join(src, "accounts")), join(src, "routes", "sync.ts"), join(src, "routes", "accounts.ts"), join(src, "api.ts")];
    expect(scanned.length).toBeGreaterThanOrEqual(12);
    for (const file of scanned) {
      const text = readFileSync(file, "utf8");
      expect(text, relative(root, file)).not.toMatch(/\bPACKS\b|\bR2Bucket\b|\.formData\(|\.arrayBuffer\(|\.blob\(|\bFormData\b|multipart/);
    }
  });
});
