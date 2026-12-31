# Final integration results: tasks 1.3 to 1.6
Date: 2026-12-31 (AEDT). No `gate-final.json` existed, so this is the first pass. Nothing staged or committed (`git diff --cached --name-only` is empty, no tracked file modified, everything is untracked work).

## Environment
macOS 27.2.1 (26B131) arm64, Node v24.22.2, npm 11.19.1, Swift 6.4.4 (swiftlang-6.4.4.3.6), Xcode 27.3, .NET SDK 10.0.405 with runtime 10.0.16 (`/usr/local/share/dotnet/dotnet`, on PATH).

## Commands and results (detached, logs in this directory)
| Command | Exit | Result | Log |
| --- | --- | --- | --- |
| `npm test` (repo root) | 0 | contracts 80 passed (1 file), cloud 32 passed (4 files), fixtures 36 passed (1 file) | final-npm-test.log |
| `npm run typecheck` (repo root) | 0 | `tsc --noEmit` clean for contracts, cloud, fixtures | final-typecheck.log |
| `swift test` (apps/ios/SimPlateCore) | 0 | 14 tests in 2 suites passed (80 parameterized golden cases plus 9 other tests) | final-swift-test.log |
| `dotnet test SimPlate.SimBridge.sln` (apps/simbridge) | 0 | 89 total, 89 passed, 0 failed | final-dotnet-test.log |

No failure occurred, so no code was changed.

## C# status
`dotnet` is available (SDK 10.0.405). The C# project ran green on macOS, so VC-CONTRACT-3 stays `passed (Swift and C#)`. It does not cover C# on Windows or Swift on an iOS simulator or device. Both limits are written in the matrix row.

## Claim review (working tree against baseline-status.txt, this run's paths)
Corrected:
- `tasks.md` 1.5 was `[x]` while remote deploy is pending credentials. Now `[~]`, matching the legend and the 1.1 precedent.
- `docs/decisions/DR-0011` said Swift and C# consumers read the fixtures under task 1.4. Task 1.4 reads golden files only. Wording fixed.
- `DR-0010` and the VC-CONTRACT-1 row said ajv 8.17. Installed and used version is 8.21.0. Both now say 8.21.0 and the matrix notes the 2026-12-31 rerun.
- VC-CONTRACT-3 row notes the final rerun.
- `docs/STATUS.md` WP1 row was stale (listed fixtures, consumers, cloud and support matrix as open). Updated.
Checked and left as is:
- VC-CLOUD-1 `passed (local only)`, VC-CLOUD-2 `passed (static)`, VC-CLOUD-3 `pending` naming Cloudflare account credentials. No `wrangler login`, deploy or remote call was made.
- VC-PLAT-7 `passed (document review only)`, VC-PLAT-8 to VC-PLAT-11 `pending` with dependencies named, VC-MATCH-1, VC-IOS-1, VC-READ-1 `pending`.
- `docs/SUPPORT_MATRIX.md`: 36 `unverified`, 2 `tested` (configuration separation, no version minimum), 1 without a minimum. No minimum is stated as fact.
- Contract schemas and golden files: 0 of 63 files under `contracts/schemas` and `contracts/golden` are newer than the baseline file. Unchanged.
- `/Users/ali/.kiro/settings`: newest file mtime is 2026-12-30 21:52, before the baseline (21:54). It came from the owner's earlier request to auto-approve. This run did not touch it.
- Decisions README: lists DR-0001 to DR-0015, including every record added in this run (DR-0011 to DR-0015). Files and index rows match.

## UI and copy review
No user-facing surface changed. No user-visible string was introduced in this integration pass; the earlier tasks' strings are fixture content, developer diagnostics, operator `/health` JSON and development documents. No rendered review applies. VC-UI-1 and VC-UI-2 stay pending.

## Still pending, with the missing dependency
- VC-CLOUD-3: Cloudflare account credentials.
- VC-MATCH-1: local matcher (task 4.3). VC-MATCH-2 and 3: matcher, mock, AWS credentials.
- VC-PLAT-1 to VC-PLAT-5: Windows with MSFS 2020 and 2024, browsers on Windows and macOS. VC-PLAT-6: relay protocol work.
- VC-PLAT-8: iOS app, physical iPhone and iPad at the floor OS, owner floor. VC-PLAT-9: Windows machines, SimBridge build, Windows 10 decision. VC-PLAT-10: Windows, Edge and Firefox on macOS, pinned older browsers, web workspace. VC-PLAT-11: Windows 11 host, second Mac or CI, Linux image.
- VC-IOS-1 and VC-READ-1: physical iPad, render benchmark.
- Swift on iOS simulator or device, C# on Windows, Swift and C# reading the fixtures.

## Paths changed in this pass
`docs/STATUS.md`, `docs/ACCEPTANCE_MATRIX.md`, `docs/decisions/DR-0010-contract-format.md`, `docs/decisions/DR-0011-fixture-generation.md`, `.kiro/specs/simplate-release/tasks.md`, and the `final-*.log` files and this file.
