# Review 1.3: fixture set and labeled matching corpus

Verdict: APPROVED. No blockers.

## Evidence
- Scope: the paths in `results-1-3.md` against `baseline-status.txt`. `tools/` is the only new top-level entry. `git diff --cached` is empty and no commit was added (HEAD is still 784da48).
- Recorded verification: `npm test` (80 contract tests and 36 fixture tests), `npm run typecheck`, `npm run fixtures:generate` and `npm run fixtures:check` all exit 0 in `results-1-3.md`. I re-ran only `npm run fixtures:check`. It reports that 9 outputs match the generator.
- R1.4 coverage:
  - `fixtures.ts` builds the large PDF (240 pages, 38,652,346 bytes), the calibrated raster, the multi-inset plate, two same-name variants (YMML ILS Y and Z RWY 16R) and two editions (YSSY ILS RWY 34L, 2026-A and 2026-B).
  - The corpus has 45 cases in the five required categories plus `untrusted_text`. I read all 45 labels against the candidate catalog. None conflicts with the catalog or with the labeling rules. Ambiguous cases list every remaining edition.
- Origin and permission: every manifest entry carries `origin.kind: generated`, `thirdPartyContent: false` and a permission statement. Embedded `rights`, `catalog` and `calibration` documents are validated with the existing contract schemas in the test (`validate(...)`). The manifest has its own tooling schema, which keeps the contract schemas out of it.
- Contract schemas: `contracts/schemas/*` and `contracts/golden` have modification times from before task 1.3 started (21:47 to 21:48, against fixtures at 22:14 or later). No contract schema change was claimed or made.
- Determinism and assertions: the generator uses hand-written PDF and PNG writers, a seeded PRNG and no clock reads. Tests pin bytes, SHA-256 and page counts for all seven fixtures and the corpus. They also assert that two builds are identical and that disk matches the generator. The large PDF's size and page count are parsed from the xref and page tree, not read from the generator.
- Large threshold: DR-0012 sets at least 25 MiB and at least 200 pages. It is justified from `HOSTING_AND_OPERATIONS` and requirement 8.7, and it is marked indicative. `LARGE_PDF` is asserted in a test and recorded in the manifest.
- Third-party content: no fixture embeds any font or image. The test bans source names in the manifest, the corpus and the first 4 KB of each output. A grep of the manifest, corpus, small fixtures and `tools/fixtures/src` for airservices, jeppesen or navigraph finds nothing.
- Synthetic labeling: "SYNTHETIC FIXTURE - NOT FOR NAVIGATION" is in the page content of every PDF page, in the PDF Subject and in the PNG text. Tests check the page content and the Subject, and the raster's PNG text. Calibrations sit in open ocean, and a test enforces that.
- Decision records: DR-0011 (generation) and DR-0012 (threshold) follow the README format, and both have index rows.
- Claims: `ACCEPTANCE_MATRIX.md` marks VC-CONTRACT-2 passed with TypeScript only, names the one-off PDFKit check as outside the suite, and leaves VC-MATCH-1, VC-IOS-1 and VC-READ-1 pending. `tasks.md` 1.3 says Swift and C# do not read the fixtures. Neither document claims more than was run.
- UI and copy: no product surface changed. Strings added are fixture content and are labeled synthetic. The rule on keeping test placeholders out of production paths is noted in the results. The fixtures are not wired into any client.

## Residual, not blocking
- Output was only run on one OS and Node version. The results file lists this under Unverified.
- Swift and C# do not read the fixtures. Task 1.4 does not require them to.
