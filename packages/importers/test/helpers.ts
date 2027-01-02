import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { validate } from "@simplate/contracts";
import type { ImportContext, ImportResult, Flight } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
export const fixture = (name: string): string => readFileSync(join(here, "..", "fixtures", name), "utf8");

export const ctx: ImportContext = { flightId: "flt_test01", importedAt: "2026-12-30T00:00:00Z" };

/** Asserts the import succeeded and the flight document passes flight.schema.json. */
export function expectValidFlight(r: ImportResult): Flight {
  if (!r.ok) throw new Error(`import failed: ${JSON.stringify(r.errors)}`);
  const v = validate("flight", r.flight);
  expect(v, JSON.stringify(v)).toEqual({ ok: true });
  return r.flight;
}

export function errorCodes(r: ImportResult): string[] {
  return r.ok ? [] : r.errors.map((e) => e.code);
}
