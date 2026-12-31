import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONTRACTS_DIR, SCHEMA_NAMES, validate } from "../src/index";

const golden = join(CONTRACTS_DIR, "golden");
const load = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const files = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];

describe("VC-CONTRACT-1 golden documents", () => {
  for (const name of SCHEMA_NAMES) {
    describe(name, () => {
      const valid = files(join(golden, name, "valid"));
      const invalid = files(join(golden, name, "invalid"));

      it("has valid and invalid examples", () => {
        expect(valid.length).toBeGreaterThanOrEqual(2);
        expect(invalid.length).toBeGreaterThanOrEqual(2);
      });
      for (const f of valid) {
        it(`accepts valid/${f}`, () => {
          const r = validate(name, load(join(golden, name, "valid", f)));
          expect(r, JSON.stringify(r)).toEqual({ ok: true });
        });
      }
      for (const f of invalid) {
        it(`rejects invalid/${f}`, () => {
          const r = validate(name, load(join(golden, name, "invalid", f)));
          expect(r.ok).toBe(false);
        });
      }
      it("reports an unknown major version with unsupported_schema_version", () => {
        const doc = load(join(golden, name, "valid", valid[0]));
        for (const major of ["2.0", "0.9", "10.1"]) {
          const r = validate(name, { ...doc, schemaVersion: major });
          expect(r.ok).toBe(false);
          if (!r.ok) expect(r.code).toBe("unsupported_schema_version");
        }
      });
      it("accepts a higher minor version of the same major", () => {
        const doc = load(join(golden, name, "valid", valid[0]));
        expect(validate(name, { ...doc, schemaVersion: "1.7" })).toEqual({ ok: true });
      });
    });
  }
});
