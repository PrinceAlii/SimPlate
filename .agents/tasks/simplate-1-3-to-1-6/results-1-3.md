# Task 1.3 results: fixture set and labeled matching corpus

Environment: macOS 27.2.1, Node v24.22.2, npm 11.19.1, vitest 2.1.9, ajv 8.21.0, TypeScript 5.x (workspace), 2026-12-30 (AEDT). Nothing staged or committed.
No gate-1-3.json existed, so this is the first implementation pass.

## Commands and results
| Command (repo root) | Exit | Result |
| --- | --- | --- |
| `npm install --offline` (adds the `tools/*` workspace link) | 0 | 2 packages added |
| `npm run fixtures:generate` | 0 | 9 files written, including the 38,652,346 byte large PDF in `contracts/fixtures/generated/` |
| `npm run fixtures:check` | 0 | 9 outputs match the generator |
| `npm test` | 0 | `@simplate/contracts` 80 passed (1 file). `@simplate/fixtures` 36 passed (1 file). 116 total |
| `npm run typecheck` | 0 | both workspaces clean |

An earlier run of the fixtures suite failed one test (a `</script>` corpus filename contained `/`). The corpus case now uses `<img src=x onerror=alert(1)>`, the pins were updated, and all tests were rerun together.

## Decisions
- Large PDF threshold: at least 25 MiB and 200 pages (DR-0012, indicative). Generated fixture: 38,652,346 bytes, 240 pages.
- Generator approach: hand-written uncompressed PDF and PNG writers, seeded integer PRNG, fixed metadata, no clock reads (DR-0011). Small outputs are committed. The large PDF is regenerated and git-ignored.
- No contract schema changed. No golden file changed. The manifest has a tooling schema in `tools/fixtures/fixtures-manifest.schema.json`, kept out of `contracts/schemas`.

## What the tests assert (`tools/fixtures/test/fixtures.test.ts`)
- Manifest validates against the tooling schema and equals the generator output byte for byte.
- Pinned bytes, SHA-256 and page count for all seven fixtures and the corpus, independent of the manifest. Two independent builds are identical.
- Large PDF meets DR-0012 (bytes and pages parsed from the xref and page tree, not read from the generator). No other fixture reaches the byte limit.
- Every PDF: xref offsets, page tree count, label on every page and in Subject. PNG: chunks, size, indexed colour, label text, banner pixels.
- Every embedded `rights`, `catalog` and `calibration` document validates with the existing contract schemas. Calibration residuals and reference points are recomputed independently from the matrix. The multi-inset plate calibrates only the plan region, which does not overlap the inset or profile.
- Edition pair shares chart identity and differs in edition, dates and bytes. Variant pair shares airport, runway, title and edition and differs in variant, chartId and bytes.
- Rights vary as data (one allow-all, one deny-all). No third-party source name appears in generated output.
- Corpus: validates as catalog documents, unique references, fixture-backed candidates equal the manifest documents, five required categories with at least 5 cases each plus all outcomes, label arity per outcome, airport and runway agree with the input, multi-edition matches name the edition. Check and write round trip detects changed, missing and stray files.

Corpus: 14 candidates, 45 cases. Categories: correct 7, runway_variants 11, duplicate_editions 7, generic_names 11, no_match 6, untrusted_text 3. Outcomes: match 21, ambiguous 12, no_match 12.

## Acceptance matrix and tasks
- VC-CONTRACT-2 set to `passed` (TypeScript only, environment above). VC-MATCH-1 stays `pending`, naming the missing local matcher (task 4.3). VC-IOS-1 and VC-READ-1 untouched and pending.
- `tasks.md` item 1.3 set to `[x]` with the scope noted: Swift and C# do not read the fixtures yet.
- `docs/STATUS.md` not edited.

## One-off checks, not in the suite
- macOS PDFKit (swiftc, Xcode 27.3) opened all six PDFs: 240, 1, 1, 1, 1, 1 pages with the expected titles. Rendered images of the large PDF page 240, the multi-inset plate, an edition plate and the raster were viewed. The raster frame was hidden by the banners in the first render. Banners were shortened and the render rechecked.
- Known cosmetic point: the diagonal SYNTHETIC watermark sits under the inset heading on the multi-inset plate. It is light grey and the text stays legible.

## UI and copy review
No product surface changed. Strings added are fixture content: PDF and PNG page text, catalog titles, corpus filenames and notes. All fixture pages carry "SYNTHETIC FIXTURE - NOT FOR NAVIGATION" and a diagonal "SYNTHETIC" mark. Fixture text is for developers and tests and must stay out of production paths (UIC rule on test placeholders). Render check on iOS, web and Windows surfaces: not applicable, pending until a client consumes the fixtures.

## Unverified
- Swift and C# reading of the manifest and corpus (task 1.4 covers golden files only; fixtures are not yet in scope there).
- Byte-identical output on a different Node major or OS. Only this machine was run.
- Render performance of the large PDF on any device (VC-IOS-1, VC-READ-1).
- Corpus labels are authored judgments. The local matcher (task 4.3) may expose labels that need review.

## Paths added
- `tools/fixtures/package.json`, `tsconfig.json`, `fixtures-manifest.schema.json`
- `tools/fixtures/src/{prng,hash,geo,png,raster,pdf,fixtures,corpus,manifest,io,cli,index}.ts`
- `tools/fixtures/test/fixtures.test.ts`
- `contracts/fixtures/fixtures.manifest.json`, `matching-corpus.json`
- `contracts/fixtures/plates/multi-inset-plate.pdf`
- `contracts/fixtures/plates/variants/ymml-ils-rwy-16r-y.pdf`, `ymml-ils-rwy-16r-z.pdf`
- `contracts/fixtures/plates/editions/yssy-ils-rwy-34l-2026-A.pdf`, `yssy-ils-rwy-34l-2026-B.pdf`
- `contracts/fixtures/raster/calibrated-raster.png`
- `contracts/fixtures/generated/large-synthetic-240p.pdf` (git-ignored, regenerated)
- `docs/decisions/DR-0011-fixture-generation.md`, `DR-0012-large-pdf-threshold.md`
- logs under `.agents/tasks/simplate-1-3-to-1-6/` (`npm-test.log`, `typecheck.log`, `t1.log`, `gen.log`, `npm-install.log`)

## Paths changed
- `package.json` (workspace `tools/*`, scripts `fixtures:generate`, `fixtures:check`), `package-lock.json` (workspace link)
- `.gitignore` (adds `contracts/fixtures/generated/`)
- `docs/decisions/README.md` (index rows for DR-0011, DR-0012)
- `docs/ACCEPTANCE_MATRIX.md` (VC-CONTRACT-2, VC-MATCH-1 note, header line)
- `.kiro/specs/simplate-release/tasks.md` (item 1.3)
