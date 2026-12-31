# Fixtures, golden-file consumers, Cloudflare skeleton and support matrix (tasks 1.3 to 1.6, final integration)

Four tasks land as untracked work on top of two commits. They add a generated fixture set with a 45-case labeled matching corpus, Swift and C# consumers of the shared golden files, a local-only Cloudflare Worker skeleton with three isolated environments, and a support matrix in which no minimum version is stated as fact. The recorded final runs (`final-*.log`, not re-run here) show `npm test` (80 contract, 32 cloud, 36 fixture tests), `npm run typecheck`, `swift test` (14 tests, 80 golden cases plus 9 others) and `dotnet test` (89 of 89) all exiting 0, and the acceptance matrix, `tasks.md` and `STATUS.md` match those logs.

Watch for: S20 in the support matrix is labeled "primary" although it is a community post known only from a search snippet, and BRW-4 calls the same source "secondary" (confirmed, doc label only, changes no row status). VC-PLAT-7 is `passed` on the author's own review of a document that verifies no minimum (confirmed, labeled in the row). `fixtures:check` is listed as a run command in STATUS but was not rerun at final integration (confirmed, STATUS does not claim a result for it).

**Verdict**: APPROVED

## High-level view

The tests and typecheck claimed in the done criteria are backed by exit-0 logs from 13:52 on 2026-12-31, and the counts in STATUS, the acceptance matrix and `tasks.md` agree with the logs and with each other. Swift and C# are recorded as running on macOS only, with iOS simulator or device and Windows listed as not covered.

The Cloudflare code has no import path to `apps/simbridge` and no secret values. Remote deploy is `pending` on account credentials, `database_id` values are placeholders, and `tasks.md` marks 1.5 as `[~]` rather than done.

The support matrix has 39 rows. 36 are `unverified`, each with a next test and its missing dependency. 2 are `tested` and cover configuration separation, not a version minimum. 1 has no minimum. Vendor documentation sits in its own column, apart from observed results. The only overclaim found is one source label.

Nothing is staged or committed. `/Users/ali/.kiro/settings` was last modified before the baseline. No schema or golden file is newer than the baseline. DR-0011 to DR-0015 are all in the decisions index. The STATUS entry is first in the log with all five required parts and a UI and copy note.

<details>
<summary>Issues (4)</summary>

1. **S20 source grade** — `docs/SUPPORT_MATRIX.md` S20 is "primary, not opened" but is a community post seen as a search snippet, and BRW-4 calls it secondary. Relabel S20 as secondary. Non-blocking.
2. **Self-reviewed VC-PLAT-7 pass** — the case is `passed (document review only)` on the author's review; the gate review is the independent check. Keep the label. Non-blocking.
3. **`fixtures:check` not rerun at final** — STATUS lists it under Run but the final run did not execute it, and the large PDF is git-ignored and regenerated. Run it once when convenient. Non-blocking.
4. **Unapproved install scripts** — the npm notice for esbuild, workerd and fsevents postinstall scripts is recorded as unapproved and tests pass without them. Decide whether to approve them before CI is defined (task 1.1). Non-blocking.

</details>

<details>
<summary>Details</summary>

## Source grading and the VC-PLAT-7 pass in the support matrix

Section 7 grades each source primary or secondary, and the intro says secondary sources are leads only. S20 breaks the pattern. It is a Chrome help community post, seen only as a search snippet, graded "primary", while BRW-4 attributes the macOS 12 end-of-support claim to it with the word "(secondary)". The row text is the accurate one, so the section 7 grade should match it. The row stays `unverified` either way, so no minimum depends on it.

VC-PLAT-7 is `passed (document review only)` on the author's own count of 39, 36, 2 and 1 rows. The counts match the file, and the row says the independent check is the task gate (`gate-1-6.json` is APPROVED). The case verifies the document and no minimum. VC-PLAT-8 to VC-PLAT-11, the cases that could set a minimum, stay `pending`.

## Evidence left unrun at final integration

`npm run fixtures:check` appears in STATUS under Run and in VC-CONTRACT-2, whose recorded run is from 2026-12-30. The final run did not execute it. The fixture files are dated 22:18 on 2026-12-30, and the 36 fixture tests that passed at 13:52 assert the manifest against the generator byte for byte, so drift would have failed there. The gap is in the record, not in the code. The npm install-scripts notice is in STATUS as an open assumption. Cloud tests and `wrangler dev` ran without the scripts, so nothing depends on approving them yet.

</details>

<details>
<summary>File map</summary>

Scope is the working tree against `baseline-status.txt`, limited to paths named in `results-1-3.md` to `results-final.md`. There is no git diff to point at because nothing is committed. Review with `git status --short` and the paths below.

- `tools/fixtures/` — generator, manifest schema and 36-test suite.
- `contracts/fixtures/` — manifest, 45-case corpus, small PDFs and PNG. The 38,652,346-byte large PDF is git-ignored and regenerated.
- `apps/ios/SimPlateCore/` — Swift package with a keyword-subset validator and golden tests.
- `apps/simbridge/` — .NET solution with `SimPlate.Contracts` and an xUnit project.
- `services/cloud/` — Worker, `PairRelay` stub, D1 migration stub, `wrangler.jsonc` with dev, staging and production, and 32 tests.
- `docs/SUPPORT_MATRIX.md` — 39 rows, 29 sources and open items O-1 to O-5.
- `docs/ACCEPTANCE_MATRIX.md`, `docs/STATUS.md`, `.kiro/specs/simplate-release/tasks.md` — status reflects the final run.
- `docs/decisions/` — DR-0011 to DR-0015 added, DR-0010 evidence line edited, README index updated.
- `package.json`, `package-lock.json`, `.gitignore` — workspaces, scripts and ignore rules.

</details>
