# Review of Task 1.6: support matrix

Verdict: APPROVED. No blockers.

## Evidence checked
- **Working tree.** `git status --porcelain` differs from the baseline by `apps/`, `services/`, `tools/` (earlier tasks, out of scope) and `docs/SUPPORT_MATRIX.md`. No staged paths. No commits beyond the two prior ones. `docs/STATUS.md` mtime is 2026-12-30, so it is untouched.
- **Coverage (R2.1, R2.2).** `docs/SUPPORT_MATRIX.md` has iOS and iPadOS (IOS-1, IOS-2, IPAD-1), the oldest iPad (IPAD-2) and Pencil (IPAD-3). It has Windows versions (WIN-1 to WIN-5), Chrome, Edge and Firefox on Windows and macOS plus Safari on macOS (BRW-1 to BRW-7), and build environments for Windows, Apple and Cloudflare (BLD-W1 to W6, A1 to A4, C1 to C3). Dev, staging and production separation is SEP-1 to SEP-7.
- **Counts.** 5+5+9+6+4+3+7 = 39 rows. 36 `unverified`, 2 `tested` (SEP-1, SEP-2), 1 `n/a` (BLD-A3). The summary in section 8, the results file, `tasks.md` and VC-PLAT-7 all state the same numbers.
- **No minimum stated as fact.** Every Minimum cell is `unverified`, so no version value appears in that column. Vendor figures sit only in the "Vendor documentation (not a test)" column, with a source ID.
- **Sources.** S1 to S29 each carry URL, page date or "none shown", and kind. Secondary and snippet-only sources are labeled secondary or "not opened". Sources that returned nothing are listed in O-5, and the rows that depend on them say "None gathered".
- **Vendor documentation versus observed results.** Separate columns. Dev-Mac observations (Chrome 159, Safari 27.2, Xcode 27.3, simulator runtimes, .NET 10.0.405) are labeled "Installed, not tested" or "Observed here". BLD-A3 is marked "not evidence for devices". The simulator and the host-only `swift test` and `dotnet test` runs are never used to move an iOS, Windows or browser row. VC-PLAT-8 and VC-PLAT-11 say the same.
- **Next test.** Every `unverified` row names a case and what it needs. SEP-1 and SEP-2 are `tested` and say "None" for the tested scope. SEP-3 covers the remote gap with VC-CLOUD-3.
- **Cross-check against recorded runs.** VC-CONTRACT-3, VC-CLOUD-1 and VC-CLOUD-2 in `ACCEPTANCE_MATRIX.md` match the figures quoted in WIN-3, BLD-A2, BLD-C1, BLD-C2, SEP-1 and SEP-2 (Node 24.22.2, wrangler 4.177.0, miniflare and workerd 5.20261217.1 and 1.20261217.1, 3 projects of 8 tests, 14 Swift tests and 89 cases). The referenced case IDs (VC-IOS-1, VC-WIN-1 to 8, VC-REL-1 to 3, VC-OPS-1, VC-FLIGHT-4, VC-OFF-4 and 5, VC-WEB-1 to 4) exist.
- **Acceptance matrix and tasks.md.** VC-PLAT-7 is `passed (document review only)` and says it verifies no minimum and that an independent review is the gate. VC-PLAT-8 to VC-PLAT-11 are `pending` with the missing dependency named. VC-PLAT-1 to VC-PLAT-6 are unchanged. `tasks.md` 1.6 is checked "document deliverable only" and says no minimum is verified. Neither claims more than was done.
- **Decision record.** DR-0015 and its README row are consistent with the matrix. O-4 discloses that `requirements.md` still names VC-PLAT-1..6 and was not edited.
- **UI and copy.** The document is development-only and has no pilot-facing strings. No em-dashes or exclamation marks (grep). It says a public support page needs its own string inventory and rendered review. No rendered review applies, and that is recorded.
- **Not re-run.** Per instructions, no suite or command was re-run. Source page contents (S1 to S29) were not re-fetched. They are cited as the coder recorded them and are context only, not the basis of any minimum.

## Non-blocking note
O-1 (Windows 10) and O-2 (Apple floor) are open owner decisions. They are disclosed and need no action in this task.

## Blockers
None.
