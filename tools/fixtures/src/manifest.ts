import { sha256Hex } from "./hash.ts";
import { buildCandidates, buildCases, CATEGORIES, CORPUS_VERSION, LABELING_RULES, OUTCOMES } from "./corpus.ts";
import { buildFixtureFiles, GENERATOR_VERSION, LARGE_PDF, SYNTHETIC_LABEL } from "./fixtures.ts";

export const MANIFEST_PATH = "fixtures.manifest.json";
export const CORPUS_PATH = "matching-corpus.json";

export interface Output { path: string; data: Buffer; committed: boolean }

const json = (v: unknown): Buffer => Buffer.from(JSON.stringify(v, null, 2) + "\n", "utf8");

const PERMISSION_STATEMENT =
  "Created by tools/fixtures from code in this repository. It contains no third-party chart, data, image or font file. Text uses the PDF base-14 Helvetica faces by name and embeds no font.";

/** Builds every fixture, the corpus and the manifest. Pure and deterministic: same code, same bytes. */
export function buildAll(): { outputs: Output[]; manifest: Record<string, unknown>; corpus: Record<string, unknown> } {
  const files = buildFixtureFiles({ includeLarge: true });
  const candidates = buildCandidates();
  const cases = buildCases();
  const corpus = {
    corpusVersion: CORPUS_VERSION, synthetic: true, label: SYNTHETIC_LABEL,
    categories: [...CATEGORIES], outcomes: [...OUTCOMES], labelingRules: LABELING_RULES, candidates, cases,
  };
  const corpusBytes = json(corpus);
  const tally = (key: (c: (typeof cases)[number]) => string) =>
    cases.reduce<Record<string, number>>((m, c) => ({ ...m, [key(c)]: (m[key(c)] ?? 0) + 1 }), {});

  const manifest = {
    schemaVersion: "1.0",
    synthetic: true,
    label: SYNTHETIC_LABEL,
    generator: { name: "tools/fixtures", version: GENERATOR_VERSION, command: "npm run fixtures:generate" },
    calibrationConvention:
      "Row-major 2x3 matrix over normalized page coordinates (x right, y down, 0..1): lat = m0*x + m1*y + m2, lon = m3*x + m4*y + m5. Draft until task 4.7 defines it in the calibration schema.",
    thresholds: { largePdf: { minBytes: LARGE_PDF.minBytes, minPages: LARGE_PDF.minPages, decision: "DR-0012" } },
    corpus: {
      path: CORPUS_PATH, version: CORPUS_VERSION, bytes: corpusBytes.length, sha256: sha256Hex(corpusBytes),
      candidateCount: candidates.length, caseCount: cases.length, byCategory: tally((c) => c.category), byOutcome: tally((c) => c.expected.outcome),
    },
    fixtures: files.map((f) => {
      const e: Record<string, unknown> = {
        id: f.id, kind: f.kind, path: f.path, committed: f.committed, mediaType: f.mediaType, bytes: f.data.length, sha256: sha256Hex(f.data),
        pages: f.pages, width: f.width, height: f.height, group: f.group, seed: f.seed, synthetic: true, notes: f.notes,
        origin: { kind: "generated", generator: "tools/fixtures", generatorVersion: GENERATOR_VERSION, thirdPartyContent: false },
        permission: { basis: "generated-in-repository", statement: PERMISSION_STATEMENT, rightsRef: f.rights.sourceRef },
        rights: f.rights, catalog: f.catalog, calibrations: f.calibrations, regions: f.regions,
      };
      for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
      return e;
    }),
  };

  const outputs: Output[] = [
    ...files.map((f) => ({ path: f.path, data: f.data, committed: f.committed })),
    { path: CORPUS_PATH, data: corpusBytes, committed: true },
    { path: MANIFEST_PATH, data: json(manifest), committed: true },
  ];
  return { outputs, manifest, corpus };
}
