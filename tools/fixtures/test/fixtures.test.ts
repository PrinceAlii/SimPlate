import { beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import Ajv2020 from "ajv/dist/2020.js";
import { validate } from "@simplate/contracts";
import {
  buildAll, checkAll, CORPUS_PATH, LARGE_PDF, MANIFEST_PATH, SYNTHETIC_LABEL, writeAll,
  type CalibrationDoc, type CatalogDoc, type CorpusCase, type FixtureKind, type Region, type Rights,
} from "../src/index.ts";
import { applyMatrix, type Matrix } from "../src/geo.ts";

/** The committed manifest as the tests read it: only the fields the tests use. */
interface ManifestFixture {
  id: string; kind: FixtureKind; path: string; mediaType: string; bytes: number; sha256: string;
  pages?: number; width?: number; height?: number; group?: string; synthetic: boolean;
  origin: Record<string, unknown>;
  permission: { basis: string; statement: string; rightsRef: string };
  rights: Rights; catalog: CatalogDoc; calibrations?: CalibrationDoc[]; regions?: Region[];
}
interface Manifest {
  thresholds: { largePdf: Record<string, unknown> };
  corpus: { bytes: number; sha256: string; caseCount: number; candidateCount: number; byCategory: Record<string, number> };
  fixtures: ManifestFixture[];
}
interface Corpus {
  synthetic: boolean; categories: string[]; outcomes: string[]; candidates: CatalogDoc[]; cases: CorpusCase[];
}

const FIXTURES_DIR = fileURLToPath(new URL("../../../contracts/fixtures/", import.meta.url));
const TOOL_SCHEMA = fileURLToPath(new URL("../fixtures-manifest.schema.json", import.meta.url));
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const read = (rel: string) => readFileSync(join(FIXTURES_DIR, rel));

/** Hashes, sizes and page counts pinned independently of the manifest. A generator change must update both. */
const PINNED: Record<string, { bytes: number; sha256: string; pages?: number }> = {
  "fx-large-pdf": { bytes: 38652346, sha256: "db3e35e7afdacbd45a7ec9d5bbdfc60f23b367de3e38f49361958283a44b3b84", pages: 240 },
  "fx-calibrated-raster": { bytes: 787514, sha256: "1dd7db798920f9357a33dded4771b1aeb1a7d03a075c4d2983713c2a3a6857b3" },
  "fx-multi-inset-plate": { bytes: 1884, sha256: "e02ee4c0297f84d5905ae9d874a2956ee28993a90418e48b5619b62908a61190", pages: 1 },
  "fx-variant-ymml-ils-16r-y": { bytes: 1686, sha256: "243eadae18805e048ee776a88e0e8a40d28b78b1b51a60a44e7189c33119122c", pages: 1 },
  "fx-variant-ymml-ils-16r-z": { bytes: 1686, sha256: "96dd4d708845bcb303704254fca431bd6c79bd98dfe0ddb5279b83c8be14bd14", pages: 1 },
  "fx-edition-yssy-ils-34l-a": { bytes: 1697, sha256: "e37defdb5002ae9360e776a1a6654b5b1959988529f2b5b18fe5bc3e940b8fc8", pages: 1 },
  "fx-edition-yssy-ils-34l-b": { bytes: 1697, sha256: "8110ce6a72d64932719805e471754f39871a4aaba42b4cb894821be64c32fa44", pages: 1 },
};
const PINNED_CORPUS = { bytes: 30926, sha256: "5d0e663e4f785fffdd1e4d635bea889ec4d7f0da92533ddc018430b6bee6c22f" };

// ---- independent readers ---------------------------------------------------------------------

interface PdfInfo { objects: number; pageCount: number; pagesDeclared: number; mediaBoxes: number[][]; subject: string }

function readPdf(buf: Buffer): PdfInfo {
  expect(buf.subarray(0, 8).toString("latin1")).toBe("%PDF-1.7");
  expect(buf.subarray(buf.length - 6).toString("latin1")).toBe("%%EOF\n");
  const tail = buf.subarray(Math.max(0, buf.length - 128)).toString("latin1");
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(tail)?.[1]);
  expect(Number.isInteger(startxref)).toBe(true);
  const head = buf.subarray(startxref, startxref + 64).toString("latin1");
  const m = /^xref\n0 (\d+)\n/.exec(head);
  expect(m, "xref header").not.toBeNull();
  const count = Number(m![1]);
  const tableStart = startxref + m![0].length;
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) {
    const line = buf.subarray(tableStart + i * 20, tableStart + (i + 1) * 20).toString("latin1");
    expect(line).toMatch(/^\d{10} \d{5} [nf] \n$/);
    offsets.push(Number(line.slice(0, 10)));
  }
  for (let k = 1; k < count; k++) {
    expect(buf.subarray(offsets[k], offsets[k] + 24).toString("latin1").startsWith(`${k} 0 obj\n`), `object ${k} offset`).toBe(true);
  }
  const trailer = buf.subarray(tableStart + count * 20, tableStart + count * 20 + 200).toString("latin1");
  const size = Number(/\/Size (\d+)/.exec(trailer)?.[1]);
  expect(size).toBe(count);
  const body = (k: number) => {
    const s = buf.subarray(offsets[k]).toString("latin1", 0, 1200);
    return s.slice(s.indexOf("\n") + 1, s.indexOf("\nendobj"));
  };
  const rootNum = Number(/\/Root (\d+) 0 R/.exec(trailer)![1]);
  const infoNum = Number(/\/Info (\d+) 0 R/.exec(trailer)![1]);
  const pagesNum = Number(/\/Pages (\d+) 0 R/.exec(body(rootNum))![1]);
  // The Pages object grows with the page count, so read it whole.
  const pagesStart = offsets[pagesNum];
  const pagesText = buf.subarray(pagesStart, buf.indexOf("endobj", pagesStart)).toString("latin1");
  const declared = Number(/\/Count (\d+)/.exec(pagesText)![1]);
  const kids = [...pagesText.slice(pagesText.indexOf("/Kids")).matchAll(/(\d+) 0 R/g)].map((x) => Number(x[1]));
  const mediaBoxes = kids.map((k) => {
    const b = body(k);
    expect(b).toMatch(/\/Type \/Page /);
    expect(b).toContain(`/Parent ${pagesNum} 0 R`);
    return [.../\/MediaBox \[([^\]]+)\]/.exec(b)![1].split(" ").map(Number)].flat();
  });
  return { objects: count - 1, pageCount: kids.length, pagesDeclared: declared, mediaBoxes, subject: /\/Subject \(([^)]*)\)/.exec(body(infoNum))![1] };
}

function countOf(buf: Buffer, needle: string): number {
  let n = 0;
  for (let i = buf.indexOf(needle); i !== -1; i = buf.indexOf(needle, i + needle.length)) n++;
  return n;
}

function readPng(buf: Buffer) {
  expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks: { type: string; data: Buffer }[] = [];
  for (let o = 8; o < buf.length;) {
    const len = buf.readUInt32BE(o);
    chunks.push({ type: buf.toString("ascii", o + 4, o + 8), data: buf.subarray(o + 8, o + 8 + len) });
    o += 12 + len;
  }
  const ihdr = chunks.find((c) => c.type === "IHDR")!.data;
  const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4);
  const raw = inflateSync(Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data)));
  const text = Object.fromEntries(chunks.filter((c) => c.type === "tEXt").map((c) => c.data.toString("latin1").split("\0") as [string, string]));
  return { width, height, bitDepth: ihdr[8], colorType: ihdr[9], raw, text, last: chunks[chunks.length - 1].type };
}

// ---- state -----------------------------------------------------------------------------------

let built: ReturnType<typeof buildAll>;
let manifest: Manifest;
let corpus: Corpus;
const fixture = (id: string): ManifestFixture => manifest.fixtures.find((f) => f.id === id)!;

beforeAll(() => {
  built = buildAll();
  manifest = JSON.parse(read(MANIFEST_PATH).toString("utf8")) as Manifest;
  corpus = JSON.parse(read(CORPUS_PATH).toString("utf8")) as Corpus;
}, 60000);

describe("VC-CONTRACT-2 fixture manifest", () => {
  it("validates against the tooling schema", () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    const fn = ajv.compile(JSON.parse(readFileSync(TOOL_SCHEMA, "utf8")) as object);
    expect(fn(manifest), JSON.stringify(fn.errors)).toBe(true);
  });

  it("matches the generator output byte for byte", () => {
    const out = built.outputs.find((o) => o.path === MANIFEST_PATH)!;
    expect(read(MANIFEST_PATH).equals(out.data)).toBe(true);
  });

  it("lists the five required fixture kinds", () => {
    const kinds = new Set(manifest.fixtures.map((f) => f.kind));
    expect(kinds).toEqual(new Set(["large_pdf", "calibrated_raster", "multi_inset_plate", "same_name_variant", "edition"]));
    expect(manifest.fixtures.filter((f) => f.kind === "same_name_variant")).toHaveLength(2);
    expect(manifest.fixtures.filter((f) => f.kind === "edition")).toHaveLength(2);
  });

  it("records origin and permission for every fixture, all generated and synthetic", () => {
    for (const f of manifest.fixtures) {
      expect(f.synthetic).toBe(true);
      expect(f.origin).toMatchObject({ kind: "generated", generator: "tools/fixtures", thirdPartyContent: false });
      expect(f.permission.basis).toBe("generated-in-repository");
      expect(f.permission.statement.length).toBeGreaterThan(20);
      expect(f.permission.rightsRef).toBe(f.rights.sourceRef);
    }
  });

  it("validates every embedded rights, catalog and calibration document against the contract schemas", () => {
    for (const f of manifest.fixtures) {
      expect(validate("rights", f.rights), `${f.id} rights`).toEqual({ ok: true });
      expect(validate("catalog", f.catalog), `${f.id} catalog`).toEqual({ ok: true });
      expect(f.catalog.rights).toEqual(f.rights);
      for (const c of f.calibrations ?? []) expect(validate("calibration", c), `${f.id} calibration`).toEqual({ ok: true });
    }
    expect(manifest.fixtures.filter((f) => f.calibrations?.length).map((f) => f.id).sort()).toEqual(["fx-calibrated-raster", "fx-multi-inset-plate"]);
  });

  it("stores permissions as data: at least one fixture allows every action and one denies every action", () => {
    const actions: (keyof Rights)[] = ["host", "offlineDownload", "transfer", "transform", "export"];
    expect(manifest.fixtures.some((f) => actions.every((a) => f.rights[a] === "allow"))).toBe(true);
    expect(manifest.fixtures.some((f) => actions.every((a) => f.rights[a] === "deny"))).toBe(true);
  });

  it("contains no reference to third-party chart sources", () => {
    const banned = /airservices|jeppesen|navigraph|aeronav|faa\.gov|dap\b/i;
    expect(banned.test(read(MANIFEST_PATH).toString("utf8"))).toBe(false);
    expect(banned.test(read(CORPUS_PATH).toString("utf8"))).toBe(false);
    for (const o of built.outputs) expect(banned.test(o.data.toString("latin1", 0, Math.min(o.data.length, 4096))), o.path).toBe(false);
  });
});

describe("VC-CONTRACT-2 hashes, sizes and page counts", () => {
  for (const [id, pin] of Object.entries(PINNED)) {
    it(`${id}: pinned size, hash and pages match the manifest and a fresh build`, () => {
      const f = fixture(id);
      const out = built.outputs.find((o) => o.path === f.path)!;
      expect(f.bytes).toBe(pin.bytes);
      expect(f.sha256).toBe(pin.sha256);
      expect(f.pages).toBe(pin.pages);
      expect(out.data.length).toBe(pin.bytes);
      expect(sha(out.data)).toBe(pin.sha256);
      expect(f.catalog.assetSha256).toBe(pin.sha256);
      expect(f.catalog.assetBytes).toBe(pin.bytes);
      expect(f.catalog.pages).toBe(pin.pages ?? 1);
    });
  }

  it("corpus file size and hash are pinned", () => {
    const b = read(CORPUS_PATH);
    expect(b.length).toBe(PINNED_CORPUS.bytes);
    expect(sha(b)).toBe(PINNED_CORPUS.sha256);
    expect(manifest.corpus.sha256).toBe(PINNED_CORPUS.sha256);
    expect(manifest.corpus.bytes).toBe(PINNED_CORPUS.bytes);
  });

  it("two independent builds produce identical bytes", () => {
    const again = buildAll();
    expect(again.outputs.map((o) => [o.path, sha(o.data)])).toEqual(built.outputs.map((o) => [o.path, sha(o.data)]));
  });

  it("the large PDF meets the size and page thresholds recorded in DR-0012", () => {
    expect(LARGE_PDF).toEqual({ minBytes: 25 * 1024 * 1024, minPages: 200 });
    expect(manifest.thresholds.largePdf).toEqual({ minBytes: LARGE_PDF.minBytes, minPages: LARGE_PDF.minPages, decision: "DR-0012" });
    const f = fixture("fx-large-pdf");
    const data = built.outputs.find((o) => o.path === f.path)!.data;
    expect(data.length).toBeGreaterThanOrEqual(LARGE_PDF.minBytes);
    const pdf = readPdf(data);
    expect(pdf.pageCount).toBeGreaterThanOrEqual(LARGE_PDF.minPages);
    expect(pdf.pageCount).toBe(f.pages);
    expect(pdf.pagesDeclared).toBe(f.pages);
  }, 60000);

  it("no other fixture is mistaken for large", () => {
    for (const f of manifest.fixtures.filter((x) => x.kind !== "large_pdf")) expect(f.bytes).toBeLessThan(LARGE_PDF.minBytes);
  });

  it("the generated large file on disk, when present, equals the generator output", () => {
    const f = fixture("fx-large-pdf");
    const p = join(FIXTURES_DIR, f.path);
    if (!existsSync(p)) return;
    const disk = readFileSync(p);
    expect(disk.length).toBe(f.bytes);
    expect(sha(disk)).toBe(f.sha256);
  }, 60000);

  it("committed fixtures on disk equal the generator output and no stray files exist", () => {
    const large = existsSync(join(FIXTURES_DIR, fixture("fx-large-pdf").path));
    expect(checkAll(FIXTURES_DIR, built.outputs, { includeLarge: large })).toEqual([]);
  }, 60000);

  it("every PDF is well formed with the declared page count and a synthetic label on every page", () => {
    for (const f of manifest.fixtures.filter((x) => x.mediaType === "application/pdf")) {
      const data = built.outputs.find((o) => o.path === f.path)!.data;
      const pdf = readPdf(data);
      expect(pdf.pageCount, f.id).toBe(f.pages);
      expect(pdf.pagesDeclared, f.id).toBe(f.pages);
      expect(pdf.subject, f.id).toBe(SYNTHETIC_LABEL);
      expect(countOf(data, `(${SYNTHETIC_LABEL}) Tj`), f.id).toBe(f.pages);
      for (const box of pdf.mediaBoxes) expect(box.length).toBe(4);
    }
  }, 60000);

  it("the raster is a valid indexed PNG with the declared size and a synthetic label", () => {
    const f = fixture("fx-calibrated-raster");
    const png = readPng(built.outputs.find((o) => o.path === f.path)!.data);
    expect([png.width, png.height]).toEqual([f.width, f.height]);
    expect([png.bitDepth, png.colorType, png.last]).toEqual([8, 3, "IEND"]);
    expect(png.raw.length).toBe((png.width + 1) * png.height);
    expect(png.text["Comment"]).toBe(SYNTHETIC_LABEL);
    // banner rows are filled with the dark palette entry at both edges
    expect(png.raw[1]).toBe(2);
    expect(png.raw[(png.width + 1) * (png.height - 1) + 1]).toBe(2);
  });

  it("write and check round trip detects a changed, missing and unexpected file", () => {
    const dir = mkdtempSync(join(tmpdir(), "simplate-fixtures-"));
    try {
      writeAll(dir, built.outputs, { includeLarge: false });
      expect(checkAll(dir, built.outputs, { includeLarge: false })).toEqual([]);
      expect(checkAll(dir, built.outputs, { includeLarge: true })).toEqual([`missing ${fixture("fx-large-pdf").path}`]);
      const target = join(dir, fixture("fx-edition-yssy-ils-34l-a").path);
      writeFileSync(target, Buffer.concat([readFileSync(target), Buffer.from("x")]));
      mkdirSync(join(dir, "extra"));
      writeFileSync(join(dir, "extra", "stray.pdf"), "x");
      rmSync(join(dir, fixture("fx-calibrated-raster").path));
      expect(checkAll(dir, built.outputs, { includeLarge: false }).sort()).toEqual([
        `differs ${fixture("fx-edition-yssy-ils-34l-a").path}`, "missing raster/calibrated-raster.png", "unexpected extra/stray.pdf",
      ].sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("VC-CONTRACT-2 fixture content", () => {
  const dist = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
    const k = (Math.PI / 180) * 6371008.8;
    return Math.hypot((a.lat - b.lat) * k, (a.lon - b.lon) * k * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180)));
  };
  const at = (m: Matrix, p: [number, number]) => applyMatrix(m, p[0], p[1]);

  it("calibrations bind to their asset and are consistent with their own transform", () => {
    for (const f of manifest.fixtures.filter((x) => x.calibrations)) {
      for (const c of f.calibrations!) {
        expect(c.assetSha256).toBe(f.sha256);
        expect(c.page).toBeLessThanOrEqual(f.pages ?? 1);
        expect(c.referencePoints.length).toBeGreaterThanOrEqual(4);
        for (const r of c.referencePoints) expect(dist(at(c.transform.matrix, r.page), r.geo)).toBeLessThan(0.5);
        for (const k of c.checkPoints) {
          expect(Math.abs(dist(at(c.transform.matrix, k.page), k.geo) - k.residualMeters)).toBeLessThan(0.02);
          expect(k.residualMeters).toBeLessThanOrEqual(c.validity.maxResidualMeters);
        }
      }
    }
  });

  it("calibrations stay in open ocean so no plotted position can fall on an airport", () => {
    for (const f of manifest.fixtures.filter((x) => x.calibrations)) {
      for (const c of f.calibrations!) for (const r of c.referencePoints) {
        expect(r.geo.lat).toBeLessThan(-49);
        expect(r.geo.lon).toBeGreaterThan(119);
        expect(r.geo.lon).toBeLessThan(123);
      }
    }
  });

  it("the multi-inset plate calibrates only the plan view and excludes the insets", () => {
    const f = fixture("fx-multi-inset-plate");
    const [plan, ...others] = f.regions!;
    expect(plan).toMatchObject({ kind: "plan", calibrated: true });
    expect(others.map((r) => r.kind).sort()).toEqual(["inset", "profile"]);
    for (const r of others) expect(r.calibrated).toBe(false);
    const calibration = f.calibrations![0];
    const region: number[][] = calibration.validity.regionPage;
    const xs = region.map((p) => p[0]), ys = region.map((p) => p[1]);
    expect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]).toEqual(plan.rectPage);
    const overlap = (a: number[], b: number[]) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    for (const r of others) expect(overlap(plan.rectPage, r.rectPage), r.name).toBe(false);
    for (const p of [...calibration.referencePoints.map((x) => x.page), calibration.checkPoints[0].page]) {
      expect(p[0]).toBeGreaterThan(plan.rectPage[0]);
      expect(p[0]).toBeLessThan(plan.rectPage[2]);
      expect(p[1]).toBeGreaterThan(plan.rectPage[1]);
      expect(p[1]).toBeLessThan(plan.rectPage[3]);
    }
  });

  it("two editions share one chart identity and differ in edition, dates and bytes", () => {
    const a = fixture("fx-edition-yssy-ils-34l-a"), b = fixture("fx-edition-yssy-ils-34l-b");
    for (const k of ["chartId", "airport", "title", "procedure", "family"] as const) expect(a.catalog[k]).toEqual(b.catalog[k]);
    expect(a.catalog.edition).not.toBe(b.catalog.edition);
    expect(a.sha256).not.toBe(b.sha256);
    expect(a.catalog.effectiveTo! < b.catalog.effectiveFrom).toBe(true);
    expect(a.group).toBe(b.group);
  });

  it("same-name variants share airport, runway, title and edition and differ in variant, identity and bytes", () => {
    const y = fixture("fx-variant-ymml-ils-16r-y"), z = fixture("fx-variant-ymml-ils-16r-z");
    for (const k of ["airport", "title", "edition", "family"] as const) expect(y.catalog[k]).toEqual(z.catalog[k]);
    expect(y.catalog.procedure!.runway).toBe(z.catalog.procedure!.runway);
    expect([y.catalog.procedure!.variant, z.catalog.procedure!.variant]).toEqual(["Y", "Z"]);
    expect(y.catalog.chartId).not.toBe(z.catalog.chartId);
    expect(y.sha256).not.toBe(z.sha256);
  });
});

describe("VC-CONTRACT-2 matching corpus", () => {
  const known = () => new Map<string, CatalogDoc>(corpus.candidates.map((c) => [`${c.chartId}@${c.edition}`, c]));
  const airports = () => new Set<string | undefined>(corpus.candidates.map((c) => c.airport));
  const tokens = (c: CorpusCase) => `${c.filename} ${c.metadata?.title ?? ""}`;

  it("matches the generator output, the manifest hash and the pinned size", () => {
    const out = built.outputs.find((o) => o.path === CORPUS_PATH)!;
    expect(read(CORPUS_PATH).equals(out.data)).toBe(true);
    expect(manifest.corpus.caseCount).toBe(corpus.cases.length);
    expect(manifest.corpus.candidateCount).toBe(corpus.candidates.length);
    expect(corpus.synthetic).toBe(true);
  });

  it("candidates validate as catalog documents and are unique", () => {
    const keys = corpus.candidates.map((c) => `${c.chartId}@${c.edition}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const c of corpus.candidates) expect(validate("catalog", c), c.chartId).toEqual({ ok: true });
  });

  it("fixture-backed candidates are the manifest catalog documents", () => {
    for (const f of manifest.fixtures.filter((x) => x.catalog.airport)) {
      expect(corpus.candidates.find((c) => c.chartId === f.catalog.chartId && c.edition === f.catalog.edition)).toEqual(f.catalog);
    }
  });

  it("covers every required category and every outcome", () => {
    const by = (k: string) => corpus.cases.filter((c) => c.category === k).length;
    for (const k of ["correct", "runway_variants", "duplicate_editions", "generic_names", "no_match"]) expect(by(k), k).toBeGreaterThanOrEqual(5);
    for (const o of corpus.outcomes) expect(corpus.cases.some((c) => c.expected.outcome === o), o).toBe(true);
    expect(corpus.cases.every((c) => corpus.categories.includes(c.category))).toBe(true);
    expect(manifest.corpus.byCategory).toEqual(Object.fromEntries(corpus.categories.map((k): [string, number] => [k, by(k)]).filter((e) => e[1] > 0)));
  });

  it("labels are well formed: unique ids, resolvable references, arity per outcome", () => {
    const ids = corpus.cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const index = known();
    for (const c of corpus.cases) {
      const refs = c.expected.candidates.map((r) => `${r.chartId}@${r.edition}`);
      for (const r of refs) expect(index.has(r), `${c.id} ${r}`).toBe(true);
      expect(new Set(refs).size, c.id).toBe(refs.length);
      const n = refs.length;
      if (c.expected.outcome === "match") expect(n, c.id).toBe(1);
      if (c.expected.outcome === "ambiguous") expect(n, c.id).toBeGreaterThanOrEqual(2);
      if (c.expected.outcome === "no_match") expect(n, c.id).toBe(0);
    }
  });

  it("inputs are plain file names with an optional flight context", () => {
    const air = airports();
    for (const c of corpus.cases) {
      expect(c.filename, c.id).toMatch(/\.pdf$/);
      // The check is for control characters in file names, so the pattern names them on purpose.
      // eslint-disable-next-line no-control-regex
      expect(c.filename, c.id).not.toMatch(/[\\/\u0000-\u001f]/);
      expect(c.filename.length, c.id).toBeLessThanOrEqual(120);
      for (const a of c.flightAirports ?? []) {
        expect(a).toMatch(/^[A-Z]{4}$/);
        expect(air.has(a), `${c.id} ${a}`).toBe(true);
      }
    }
  });

  it("labels agree with the airport and runway named in the input", () => {
    const air = airports();
    const index = known();
    for (const c of corpus.cases.filter((x) => x.expected.outcome !== "no_match")) {
      const named = (tokens(c).toUpperCase().match(/\b[A-Z]{4}\b/g) ?? []).filter((t) => air.has(t));
      const rwy = /RWY[ _-]*(\d{2}[LRC]?)\b/i.exec(tokens(c))?.[1]?.toUpperCase();
      const named2 = named.length ? named : (c.flightAirports ?? []);
      for (const r of c.expected.candidates) {
        const cand = index.get(`${r.chartId}@${r.edition}`);
        if (named2.length) expect(named2, `${c.id} airport`).toContain(cand!.airport);
        if (rwy && c.expected.outcome === "match") expect(cand!.procedure!.runway, `${c.id} runway`).toBe(rwy);
      }
    }
  });

  it("a match on a chart with several editions names the edition in its input", () => {
    const index = known();
    for (const c of corpus.cases.filter((x) => x.expected.outcome === "match")) {
      const only = index.get(`${c.expected.candidates[0].chartId}@${c.expected.candidates[0].edition}`);
      // A match on a chart with several editions needs an edition in the input.
      const sameChart = corpus.candidates.filter((x) => x.chartId === only!.chartId);
      if (sameChart.length > 1) {
        const text = tokens(c).toUpperCase().replace(/[^A-Z0-9]/g, "");
        const ed = (c.metadata?.edition ?? "").toUpperCase();
        expect(text.includes(only!.edition.toUpperCase().replace(/[^A-Z0-9]/g, "")) || ed === only!.edition.toUpperCase(), c.id).toBe(true);
      }
    }
  });
});
