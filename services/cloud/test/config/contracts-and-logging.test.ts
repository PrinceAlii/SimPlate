import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_REMEDY, ERROR_CODES, REMEDIES, errorBody } from "../../src/errors";
import { errorContractViolations, errorSchemaCodes, errorSchemaRemedies } from "../support/contract";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repo = join(root, "..", "..");
const src = join(root, "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [],
  );
}

describe("error contract", () => {
  it("uses only codes and remedies defined in errors.schema.json", () => {
    for (const code of ERROR_CODES) expect(errorSchemaCodes, code).toContain(code);
    for (const remedy of REMEDIES) expect(errorSchemaRemedies, remedy).toContain(remedy);
    for (const code of ERROR_CODES) expect(REMEDIES).toContain(DEFAULT_REMEDY[code]);
  });

  it("builds a body that the contract accepts for every code and remedy", () => {
    for (const code of ERROR_CODES) {
      for (const remedy of REMEDIES) expect(errorContractViolations(errorBody(code, remedy)), `${code}/${remedy}`).toEqual([]);
    }
  });

  it("agrees with the contract's golden files", () => {
    const golden = join(repo, "contracts", "golden", "errors");
    for (const kind of ["valid", "invalid"] as const) {
      const files = readdirSync(join(golden, kind));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const violations = errorContractViolations(JSON.parse(readFileSync(join(golden, kind, file), "utf8")));
        if (kind === "valid") expect(violations, file).toEqual([]);
        else expect(violations.length, file).toBeGreaterThan(0);
      }
    }
  });

  it("rejects text, extra fields and unknown codes", () => {
    expect(errorContractViolations({ ...errorBody("internal"), message: "Something failed" }).length).toBeGreaterThan(0);
    expect(errorContractViolations({ ...errorBody("internal"), code: "oops" }).length).toBeGreaterThan(0);
    expect(errorContractViolations({ schemaVersion: "1.0", code: "internal" }).length).toBeGreaterThan(0);
  });
});

describe("relay source", () => {
  it("writes to the console only through the payload-free log", () => {
    const offenders = sourceFiles(src)
      .filter((f) => relative(src, f) !== join("relay", "log.ts"))
      .filter((f) => /\bconsole\s*\./.test(readFileSync(f, "utf8")))
      .map((f) => relative(src, f));
    expect(offenders).toEqual([]);
    const log = readFileSync(join(src, "relay", "log.ts"), "utf8");
    expect(log.match(/console\./g)?.length).toBe(1);
  });

  it("does not depend on an end-to-end protocol or read payloads (DR-0003 is open)", () => {
    const files = sourceFiles(join(src, "relay"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const imports = [...text.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      for (const spec of imports) expect(spec?.startsWith(".") || spec === "cloudflare:workers", `${relative(src, file)} imports ${spec}`).toBe(true);
      // Only SHA-256 of credentials and the random token check use crypto. No cipher, key or signature API.
      expect(text, relative(src, file)).not.toMatch(/\b(encrypt|decrypt|importKey|generateKey|deriveKey|deriveBits|sign|verify|wrapKey)\s*\(/);
      expect([...text.matchAll(/crypto\.subtle\.(\w+)/g)].map((m) => m[1])).toEqual(file.endsWith("protocol.ts") ? ["digest"] : []);
    }
  });

  it("keeps the relay away from D1, R2 and the match route", () => {
    for (const file of sourceFiles(join(src, "relay"))) {
      expect(readFileSync(file, "utf8"), relative(src, file)).not.toMatch(/\b(env\.DB|env\.PACKS|PACKS|prepare\()/);
    }
  });
});
