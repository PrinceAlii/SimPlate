import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTRACTS_DIR, validate } from "../../../../packages/contracts-ts/src/index";
import { loadedSchemaFiles, unsupportedKeywords, validateContract, validateDefinition, type ContractName } from "../../src/contracts/validate";

// The Worker checks requests against the schema files with a small interpreter, because Ajv cannot build code in
// workerd. Ajv is still the reference. Every golden file, and every one-step damage to a golden file, must get the
// same answer from both.

const golden = join(CONTRACTS_DIR, "golden");
const names = loadedSchemaFiles.filter((f) => f !== "common.schema.json").map((f) => f.replace(".schema.json", "") as ContractName);
const load = (p: string) => JSON.parse(readFileSync(p, "utf8")) as unknown;
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : []);

describe("contract interpreter", () => {
  it("covers every account and sync contract", () => {
    for (const name of [
      "auth-email-start", "auth-challenge", "auth-sign-in", "auth-session", "account", "account-link", "account-delete",
      "sync-push", "sync-push-result", "sync-changes", "sync-flight", "sync-flight-list", "sync-plates", "sync-export",
    ]) {
      expect(names, name).toContain(name);
    }
  });

  it("loads only schema files that use keywords it understands", () => {
    for (const file of loadedSchemaFiles) expect(unsupportedKeywords(file), file).toEqual([]);
  });

  it("uses a keyword subset that the schema folder's other consumers also accept", () => {
    // Swift and C# refuse any keyword outside this list (DR-0013). A new keyword fails here first.
    const allowed = new Set(["$schema", "$id", "$comment", "title", "description", "default", "$defs", "$ref", "type", "properties", "required", "additionalProperties", "enum", "const", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern", "format", "items", "prefixItems", "minItems", "maxItems", "allOf", "oneOf", "if", "then"]);
    for (const name of names) expect(unsupportedKeywords(`${name}.schema.json`).filter((k) => !allowed.has(k)), name).toEqual([]);
  });

  for (const name of names) {
    describe(name, () => {
      const valid = files(join(golden, name, "valid"));
      const invalid = files(join(golden, name, "invalid"));
      const reference = (doc: unknown) => validate(name, doc);

      it("has golden files", () => {
        expect(valid.length).toBeGreaterThanOrEqual(2);
        expect(invalid.length).toBeGreaterThanOrEqual(2);
      });

      for (const f of valid) {
        it(`accepts valid/${f}`, () => {
          expect(validateContract(name, load(join(golden, name, "valid", f)))).toEqual({ ok: true });
        });
      }
      for (const f of invalid) {
        it(`rejects invalid/${f}`, () => {
          expect(validateContract(name, load(join(golden, name, "invalid", f))).ok).toBe(false);
        });
      }

      it("reports an unknown major version like the reference validator", () => {
        const doc = load(join(golden, name, "valid", valid[0] ?? "")) as Record<string, unknown>;
        for (const major of ["2.0", "0.9", "10.1"]) {
          const mine = validateContract(name, { ...doc, schemaVersion: major });
          expect(mine.ok).toBe(false);
          if (!mine.ok) expect(mine.code).toBe("unsupported_schema_version");
        }
        expect(validateContract(name, { ...doc, schemaVersion: "1.7" })).toEqual({ ok: true });
      });

      it("agrees with the reference validator on single-step damage to each valid document", () => {
        let compared = 0;
        for (const f of valid) {
          const doc = load(join(golden, name, "valid", f));
          for (const damaged of damage(doc)) {
            const expected = reference(damaged).ok;
            const actual = validateContract(name, damaged).ok;
            if (actual !== expected) throw new Error(`${name}/${f}: reference ${expected}, interpreter ${actual}: ${JSON.stringify(damaged).slice(0, 300)}`);
            compared++;
          }
        }
        expect(compared).toBeGreaterThan(20);
      });
    });
  }

  it("resolves a definition inside a schema file", () => {
    const change = "sync-push.schema.json#/$defs/change";
    expect(validateDefinition(change, { kind: "flight_delete", clientOpId: "cop_000001", flightId: "flt_000001", at: "2027-01-01T00:00:00Z" })).toEqual({ ok: true });
    expect(validateDefinition(change, { kind: "flight_delete" }).ok).toBe(false);
    expect(() => validateDefinition("sync-push.schema.json#/$defs/nothing", {})).toThrow();
  });

  it("matches the patterns the way the reference does for a trailing newline and astral characters", () => {
    expect(validateContract("auth-email-start", { schemaVersion: "1.0", email: "pilot@example.com\n" }).ok).toBe(validate("auth-email-start", { schemaVersion: "1.0", email: "pilot@example.com\n" }).ok);
    const astral = { schemaVersion: "1.0", flightId: "flt_000001", deleted: false, createdRev: 1, updatedRev: 1, title: { value: "😀".repeat(200), rev: 1, at: "2027-01-01T00:00:00Z", deviceId: "dev_000001" } };
    expect(validateContract("sync-flight", astral)).toEqual({ ok: true });
    expect(validateContract("sync-flight", { ...astral, title: { ...astral.title, value: "😀".repeat(201) } }).ok).toBe(false);
  });
});

/** Every single-step change of a document: a member removed, or replaced by a value of another kind. */
function damage(doc: unknown): unknown[] {
  const out: unknown[] = [];
  const replacements: unknown[] = [null, 12345, "x", [], {}, true];
  const walk = (node: unknown, path: (string | number)[]): void => {
    if (typeof node !== "object" || node === null) return;
    const keys = Array.isArray(node) ? node.map((_, i) => i) : Object.keys(node);
    for (const key of keys) {
      const next = [...path, key];
      if (!Array.isArray(node)) out.push(edit(doc, next, undefined));
      for (const r of replacements) out.push(edit(doc, next, r));
      walk((node as Record<string | number, unknown>)[key], next);
    }
  };
  walk(doc, []);
  return out;
}

function edit(doc: unknown, path: (string | number)[], value: unknown): unknown {
  const copy = JSON.parse(JSON.stringify(doc)) as unknown;
  let node = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  const last = path[path.length - 1] ?? "";
  if (value === undefined) delete node[last];
  else node[last] = value;
  return copy;
}

