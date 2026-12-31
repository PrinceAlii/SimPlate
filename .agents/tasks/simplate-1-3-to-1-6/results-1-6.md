# Task 1.6 results: support matrix
Date: 2026-12-31. Nothing staged or committed. `docs/STATUS.md` and `/Users/ali/.kiro` untouched. No `gate-1-6.json` existed, so this is the first implementation pass.
## Outcome
`docs/SUPPORT_MATRIX.md` covers iOS and iPadOS, the oldest iPad and Pencil, Windows and MSFS, Chrome, Edge and Firefox on Windows and macOS, Safari on macOS, build environments for Windows, Apple and Cloudflare, and dev/staging/production separation.
- 39 rows in sections 1 to 5. **36 `unverified`.** 2 `tested`: SEP-1 (static, VC-CLOUD-2) and SEP-2 (local Miniflare, VC-CLOUD-1), both about configuration separation and neither a version minimum. 1 row with no minimum: BLD-A3, simulator runtimes.
- No minimum version is stated as fact. Every `unverified` row has a next test and what it needs.
- Vendor documentation sits in its own column, and each source is listed with kind (primary or secondary) and page date. Observed results are in a separate column.
- tasks.md item 1.6 is checked for the document deliverable only. The text in tasks.md says no minimum is verified.
## Count method
`grep -c -E '^\| [A-Z]+-[A-Z0-9]+ \|.*\| unverified \|' docs/SUPPORT_MATRIX.md` gave 36. Row IDs counted by pattern: 39. `grep -c "| tested ("` gave 2.
## Commands run (all read-only, on the dev Mac)
| Command | Result |
| --- | --- |
| `date`, `sw_vers`, `uname -m`, `sysctl -n machdep.cpu.brand_string` | 2026-12-31 AEDT; macOS 27.2.1 build 26B131; arm64; Apple M5 |
| `node -v`, `npm -v` | v24.22.2, 11.19.1 |
| `swift --version` | Swift 6.4.4 (swiftlang-6.4.4.3.6), target arm64-apple-macosx27.2.0 |
| `xcodebuild -version`, `xcodebuild -showsdks` | Xcode 27.3, build 27C47; SDKs iOS 27.3, macOS 27.3 and others |
| `xcrun simctl list runtimes` | iOS 26.5 (23F73), 27.0 (24A434), 27.2 (24B8117), 27.2 (24B91016s, id `iOS-27-2-iPhone19-4`) |
| `dotnet --version`, `dotnet --list-runtimes` | SDK 10.0.405; Microsoft.NETCore.App and AspNetCore.App 10.0.16 |
| `defaults read <app>/Contents/Info CFBundleShortVersionString` | Safari 27.2, Chrome 159.0.8154.113; Edge and Firefox not installed |
| `services/cloud/node_modules/.bin/wrangler --version`, package.json read | wrangler 4.177.0; vitest 4.1.12 (services/cloud), 2.1.9 (root); @cloudflare/vitest-plugin 1.13.2; TypeScript 5.9.3 |
| `find`, `cat` over `apps/simbridge`, `apps/ios/SimPlateCore/Package.swift`, `services/cloud/wrangler.jsonc` | simbridge has only `SimPlate.Contracts` and its test project, both `net10.0`; Package.swift has swift-tools-version 6.0 and no `platforms`; wrangler.jsonc has no routes or domains |
No test suite was rerun. Earlier results (VC-CONTRACT-3, VC-CLOUD-1, VC-CLOUD-2, miniflare and workerd versions) are cited from the acceptance matrix and results-1-5.md as what they are. One early compound command (`xcrun simctl list devicetypes` plus an `npx wrangler` call) hit the 120 s tool timeout. It was rerun in parts without those two calls. No browser, simulator or device test was run.
## Sources fetched or searched on 2026-12-31
Listed with URL, page date and kind in `docs/SUPPORT_MATRIX.md` section 7 (S1 to S29). Fetched in full or by phrase: Apple submitting page, Apple developer news (2026-09-09), iPadOS 27 and 26 download pages, Apple Pencil compatibility (2026-11-05), Safari 27.2 security notes, Microsoft lifecycle pages for Windows 10 and 11, Edge supported OS, .NET 10 supported OS, .NET support policy, Windows 11 requirements, Visual Studio 2026 requirements, MSFS 2020 requirements page (updated 2026-12-23), MSFS 2024 FAQ, MSFS 2020 SimConnect SDK page, Chrome system requirements, Chrome Enterprise OS support, Chrome Local Network Access blog and guide, Firefox system requirements, Wrangler install page, Wrangler environments page, workerd README, Node release schedule.
Search snippets only (page not opened or secondary): Xcode 27 deployment and debug range, Xcode 27 host requirements, Chrome macOS 12 end, Firefox 153 local network access, macOS Sonoma left out of Safari 27.
## Sources that failed
- Apple Xcode 27 release notes: page returned no text.
- Apple Xcode system requirements: newest entry shown was Xcode 16.4, so not used.
- Mozilla support page on local network access: challenge page.
- MSFS 2024 support article: HTTP 403. MSFS 2024 SimConnect page: HTTP 404.
- Apple PencilKit and PDFKit pages: no text. `flightsimulator.com/system-requirements` and the 2024 requirements URL: HTTP 404.
## Findings worth the owner's attention (no change made)
- **Windows 10.** MSFS lists Windows 10. Microsoft ended Windows 10 Home and Pro support on 2025-10-14. .NET 10, Visual Studio 2026 and Wrangler do not list Windows 10 Home or Pro as a supported host. Whether SimBridge supports Windows 10 22H2 is an owner decision (O-1).
- **Apple floor.** The store rule is a target of iOS 15 or later from April 2027. A secondary report says Xcode 27 debugs only iOS 17 or later devices (O-2, unconfirmed). `SimPlateCore/Package.swift` has no `platforms`.
- **Case numbering.** `requirements.md` R2 says VC-PLAT-1 to VC-PLAT-6. The new cases are VC-PLAT-7 to VC-PLAT-11 in the matrix only (O-4).
## Acceptance matrix
- VC-PLAT-7 added, `passed (document review only)`. It verifies the document and no minimum.
- VC-PLAT-8 (iOS floor), VC-PLAT-9 (Windows floor), VC-PLAT-10 (browser floor), VC-PLAT-11 (build hosts) added as `pending`, each naming the missing dependency. VC-PLAT-11 records the dev Mac's tool versions as observed, not as a pass.
- VC-PLAT-1 to VC-PLAT-6 unchanged and `pending`. "Last updated" line edited.
## UI and copy review
No user-facing surface changed. `SUPPORT_MATRIX.md` is a development document with no pilot-facing strings, like the acceptance matrix. If a public support page is drawn from it, that page needs its own string inventory and rendered review. No em-dashes, exclamation marks, task IDs in product copy or promotional text were introduced. No render or device check applies.
## Paths added
- docs/SUPPORT_MATRIX.md
- docs/decisions/DR-0015-support-matrix-evidence-grades.md
- .agents/tasks/simplate-1-3-to-1-6/results-1-6.md
## Paths changed
- docs/ACCEPTANCE_MATRIX.md (VC-PLAT-7 to VC-PLAT-11 rows; last-updated line)
- docs/decisions/README.md (DR-0015 row)
- .kiro/specs/simplate-release/tasks.md (item 1.6 checked, document deliverable only)
