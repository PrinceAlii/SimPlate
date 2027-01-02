import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { validate } from "@simplate/contracts";
import { applyMatrix, distanceMeters } from "../src/geo.ts";
import { SYNTHETIC_LABEL } from "../src/fixtures.ts";
import { buildYssy, parseRunways, SOURCE, YSSY_MANIFEST_PATH, YSSY_SOURCE_PATH, type YsFile } from "../src/yssy.ts";

/** The committed manifest as the tests read it: only the fields the tests use. */
type ManifestFile = Omit<YsFile, "data"> & { bytes: number; sha256: string; synthetic: boolean };
interface YssyManifest {
  source: { commit: string; url: string; fullFileSha256: string; licence: string; extract: { sha256: string; runwayRowIds: string[] } };
  files: ManifestFile[];
}

const DIR = fileURLToPath(new URL("../testdata/yssy/", import.meta.url));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const extract = readFileSync(join(DIR, YSSY_SOURCE_PATH));
const built = buildYssy(extract);
const manifest = JSON.parse(readFileSync(join(DIR, YSSY_MANIFEST_PATH), "utf8")) as YssyManifest;

describe("YSSY test set", () => {
  it("matches the generator byte for byte", () => {
    for (const o of built.outputs) expect(readFileSync(join(DIR, o.path)).equals(o.data), o.path).toBe(true);
  });

  it("records the pinned OurAirports source", () => {
    expect(manifest.source.commit).toBe(SOURCE.commit);
    expect(manifest.source.url).toContain(SOURCE.commit);
    expect(manifest.source.fullFileSha256).toBe("7784b0c2a70de324c79cc2d9f7a3a7f3702984c740d37f49e0ef2f38dbf2c6fb");
    expect(manifest.source.licence).toBe("Public Domain");
    expect(manifest.source.extract.sha256).toBe(sha(extract));
    expect(manifest.source.extract.runwayRowIds).toEqual(["233266", "233268", "233267"]);
  });

  it("uses only YSSY rows that agree with themselves", () => {
    const runways = parseRunways(extract.toString("utf8"));
    expect(runways.map((r) => r.name)).toEqual(["07/25", "16L/34R", "16R/34L"]);
    const bad = extract.toString("utf8").replace("151.163596", "151.363596");
    expect(() => parseRunways(bad)).toThrow(/coordinate length/);
  });

  it("lists every file with matching hash, size and one page", () => {
    expect(manifest.files.map((f) => f.path)).toEqual(["yssy-diagram.pdf", "yssy-plate-a.pdf", "yssy-plate-b.pdf"]);
    for (const f of manifest.files) {
      const data = readFileSync(join(DIR, f.path));
      expect(f.bytes).toBe(data.length);
      expect(f.sha256).toBe(sha(data));
      expect(data.subarray(0, 8).toString("latin1")).toBe("%PDF-1.7");
      expect((data.toString("latin1").match(/\/Type \/Page /g) ?? []).length).toBe(f.pages);
    }
  });

  it("labels every page as synthetic in content and metadata", () => {
    for (const f of manifest.files) {
      const text = readFileSync(join(DIR, f.path)).toString("latin1");
      expect(text).toContain(`(${SYNTHETIC_LABEL}) Tj`);
      expect(text).toContain("(SYNTHETIC) Tj");
      expect(text).toContain(`/Subject (${SYNTHETIC_LABEL})`);
      expect(f.synthetic).toBe(true);
    }
  });

  it("carries no procedure data or official chart wording", () => {
    for (const f of manifest.files) {
      const text = readFileSync(join(DIR, f.path)).toString("latin1");
      expect(text).not.toMatch(/\bILS\b|MINIMA|\bDA \d|\bAIP\b|\bDAP\b|Airservices|Navigraph|ChartFox/);
    }
  });

  it("validates rights and calibration documents against the contract schemas", () => {
    for (const f of manifest.files) {
      expect(validate("rights", f.rights), `${f.id} rights`).toEqual({ ok: true });
      for (const c of f.calibrations) expect(validate("calibration", c), `${f.id} calibration`).toEqual({ ok: true });
    }
  });

  it("calibrates each plan area, and every pair reproduces its source coordinate", () => {
    for (const f of manifest.files) {
      const c = f.calibrations[0];
      expect(c.assetSha256).toBe(f.sha256);
      expect(c.referencePoints).toHaveLength(4);
      for (const p of c.referencePoints) {
        const g = applyMatrix(c.transform.matrix, p.page[0], p.page[1]);
        expect(distanceMeters(g, p.geo), `${f.id} reference`).toBeLessThan(0.5);
      }
      for (const k of c.checkPoints) {
        expect(k.residualMeters, `${f.id} check`).toBeLessThan(0.5);
        const g = applyMatrix(c.transform.matrix, k.page[0], k.page[1]);
        expect(distanceMeters(g, k.geo)).toBeLessThan(0.5);
      }
    }
  });

  it("matches check points to the source runway coordinates", () => {
    const byName = new Map<string, { lat: number; lon: number }>(built.runways.flatMap((r) => [r.le, r.he].map((e): [string, { lat: number; lon: number }] => [`${r.name} ${e.ident}`, e])));
    for (const f of manifest.files) {
      f.checkNames.forEach((name: string, i: number) => {
        const e = byName.get(name)!;
        expect(f.calibrations[0].checkPoints[i].geo).toEqual({ lat: e.lat, lon: e.lon });
      });
    }
  });

  it("keeps calibration points out of the excluded inset", () => {
    for (const f of manifest.files) {
      const excluded = f.regions.filter((r) => !r.calibrated);
      const plan = f.regions.find((r) => r.calibrated)!;
      expect(plan).toBeDefined();
      expect(f.calibrations[0].validity.regionPage).toHaveLength(4);
      const pts = [...f.calibrations[0].referencePoints, ...f.calibrations[0].checkPoints];
      for (const p of pts) {
        expect(p.page[0] >= plan.rectPage[0] && p.page[0] <= plan.rectPage[2] && p.page[1] >= plan.rectPage[1] && p.page[1] <= plan.rectPage[3]).toBe(true);
        for (const r of excluded) {
          const inside = p.page[0] >= r.rectPage[0] && p.page[0] <= r.rectPage[2] && p.page[1] >= r.rectPage[1] && p.page[1] <= r.rectPage[3];
          expect(inside, `${f.id} point in ${r.name}`).toBe(false);
        }
      }
    }
    expect(manifest.files.filter((f) => f.kind === "synthetic_plate").every((f) => f.regions.some((r) => r.kind === "inset" && !r.calibrated))).toBe(true);
  });

  it("gives the two plates different editions, scales and inset positions", () => {
    const [, a, b] = manifest.files;
    expect([a.edition, b.edition]).toEqual(["2026-A", "2026-B"]);
    expect(a.scaleMetersPerPoint).not.toBe(b.scaleMetersPerPoint);
    expect(a.regions[1].rectPage[0]).toBeLessThan(b.regions[1].rectPage[0]);
    expect(a.sha256).not.toBe(b.sha256);
  });
});
