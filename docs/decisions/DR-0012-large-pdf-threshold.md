# DR-0012 Large PDF threshold
Status: accepted, indicative (2026-12-30)
## Context
R8.7 and VC-IOS-1 refer to "large PDFs" and to thresholds "set in the design". The design sets none. Task 1.3 needs a size and page count to assert (VC-CONTRACT-2).
## Options
1. At least 10 MiB or 100 pages.
2. At least 25 MiB and at least 200 pages.
3. At least 50 MiB, matching the pack size used in HOSTING_AND_OPERATIONS.
## Evidence
No measurement on a target device exists. [HOSTING_AND_OPERATIONS](../HOSTING_AND_OPERATIONS.md) prices a 50 MB chart pack, so a single PDF at half that size is already an unusually large asset. A single approach plate is far below 1 MB. A page count of 200 or more exercises page navigation and thumbnail paths that short documents do not. Requiring both limits stops a few huge images or a long text-only document from passing alone. The generated fixture is 38,652,346 bytes (36.9 MiB) with 240 pages, which clears both limits with margin.
## Decision
Option 2. For fixtures and benchmarks, a PDF is large when it is at least 26,214,400 bytes (25 MiB) and has at least 200 pages. The constants are `LARGE_PDF` in `tools/fixtures/src/fixtures.ts` and are repeated in the manifest. A test asserts the generated large PDF meets both and that no other fixture reaches the byte limit.
This sets what qualifies as a fixture for the benchmark. It does not set render-time or memory limits. Those stay open until VC-IOS-1 on the oldest physical iPad (tasks 1.10 and 4.6) and VC-READ-1 give measurements.
## Change trigger
A benchmark device or a real permitted chart set shows that a smaller or larger file is the practical limit, or the design sets render thresholds that imply a different file size.
