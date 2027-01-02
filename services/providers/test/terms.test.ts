import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { IVAO_DESCRIPTOR, TERMS_RECORDS, VATSIM_DESCRIPTOR, WEATHER_DESCRIPTOR } from "../src";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

describe("terms records (VC-PROV-1)", () => {
  const entries = Object.entries(TERMS_RECORDS);

  it("lists a record for every provider in R15", () => {
    expect(entries.map(([id]) => id).sort()).toEqual(["ivao", "openaip", "openfreemap", "simbrief", "vatsim", "weather"]);
  });

  it.each(entries)("%s has a record with every required topic and a dated source", (id, path) => {
    const file = resolve(repoRoot, path);
    expect(existsSync(file), `${path} must exist`).toBe(true);
    const text = readFileSync(file, "utf8");
    for (const heading of ["## Terms", "## Quota", "## Credentials", "## Attribution", "## Offline", "## Enablement"]) {
      expect(text, `${id}: ${heading}`).toContain(heading);
    }
    expect(text, `${id}: source URL`).toMatch(/Source: https:\/\//);
    expect(text, `${id}: read date`).toMatch(/Read: 20\d\d-\d\d-\d\d/);
  });

  it("every adapter points at a record that exists", () => {
    for (const descriptor of [WEATHER_DESCRIPTOR, VATSIM_DESCRIPTOR, IVAO_DESCRIPTOR]) {
      expect(existsSync(resolve(repoRoot, descriptor.termsRecord)), descriptor.termsRecord).toBe(true);
      expect(Object.values(TERMS_RECORDS)).toContain(descriptor.termsRecord);
    }
  });
});
