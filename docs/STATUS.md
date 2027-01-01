# Work package status

| WP | Status | Notes |
| --- | --- | --- |
| 1 Contracts and platform assumptions | in progress | Done: spec, acceptance matrix, decision index, nine schemas and golden suite (1.2), fixtures and labeled corpus (1.3), Swift and C# golden consumers (1.4), support matrix document (1.6). Cloud skeleton: local part done, remote deploy pending credentials (1.5). Open: 1.1 lint and CI, 1.5a, spikes 1.7 to 1.11. No minimum version is tested. |
| 2 Windows SimBridge | not started | .NET 10 SDK is installed on the dev Mac, so platform-neutral parts can be built and tested here. SimConnect, WPF, tray, installer and runtime checks need a Windows machine with MSFS. |
| 3 Clients and workspace | in progress | Native iOS target and private PDF workspace started. The iPad has a plate-first split view, collapsible details, and chart shortcuts. Flight and map workspace remain pending. |
| 4 Catalog, reader, calibration, annotations | in progress | iOS private PDF import, reader and local ink started. Swift local matching and private procedure links are implemented. Swift calibration math is implemented. In-app suggestions, shared annotation operations, calibration UI, and overlays remain pending. |
| 5 Offline packs and browser telemetry | not started | |
| 6 Remote telemetry and sync | not started | |
| 7 Providers and catalog operations | not started | |
| 8 Release and operations | not started | |

## Next steps

Ordered by dependency. Items marked (needs owner) cannot finish without something from the project owner.

1. **Finish task 1.1.** Add lint, a CI definition that runs `npm test`, `swift test` and `dotnet test` on a clean checkout, and decide whether to approve the npm install scripts for esbuild, workerd and fsevents. Closes part of VC-PLAT-11.
2. **Task 1.5a.** Map every error code and telemetry state to a string-catalog key in each client stack, with a lint for missing keys and banned copy patterns (R20, VC-UI-1).
3. **Spike 1.8, browser LAN harness.** Build the test page and local WebSocket server in `tools/spikes/browser-lan` and run it on the macOS browsers with internet disabled. Windows browsers stay pending (DR-0002, DR-0006; VC-PLAT-3 to 5).
4. **Spike 1.9, relay protocol.** Shortlist E2E protocols and maintained libraries for Swift, TypeScript and C#, and check cross-language vectors (DR-0003; VC-PLAT-6).
5. **Spike 1.10, reader prototype.** PDFKit with PencilKit and a simulated telemetry feed on the large fixture, in the iOS simulator. This is a prototype only. VC-IOS-1 needs a physical iPad (needs owner: the oldest iPad to support, DR-0007).
6. **Start the work that needs no special hardware.** Pure logic in `domain-ts` and `SimPlateCore` (freshness state machine 2.2, calibration math 4.7, annotation reducer 4.11, rights check 4.1, local matcher 4.3, flight model 3.1). Platform-neutral .NET parts of SimBridge (2.1, 2.2, 2.4, 2.6) build and test on this Mac with the .NET 10 SDK.
7. **Run the pending checks once the dependency exists.**
   - Windows machine with MSFS 2020 and MSFS 2024 installed: spike 1.7 (SimConnect runtime, DR-0001), then WP2 runtime cases. (needs owner)
   - Cloudflare account and credentials, plus a staging environment: remote deploy for 1.5 (VC-CLOUD-3) and the D1 spike 1.11. (needs owner)
   - Physical iPhone and iPad: VC-PLAT-8 and VC-IOS-1. (needs owner)
   - AWS credentials for Bedrock: VC-MATCH-3. (needs owner)
   - Apple developer account, Windows code-signing certificate, VATSIM developer registration, SimBrief access: WP6 to WP8 cases. (needs owner)
8. **Owner decisions.** Windows 10 support (O-1 in the support matrix). Companion product name check (TR 11). Which oldest iPad and iOS version to claim, after VC-PLAT-8 evidence. Airservices acquisition stays deferred (DR-0009).

## Handoff log

Newest first. Include the UI and copy review: screens, states and platforms inspected, issues fixed, render checks pending. Each entry: status, changed entry points, run commands, observed results, open assumptions.

### 2027-01-01 Swift chart calibration foundation

- **Status.** Implemented the Swift part of task 4.7. The core fits affine and projective page-to-geographic transforms, validates independent checkpoints in ground meters, and requires an exact asset hash, edition, and page or frame match before coordinate conversion. It refuses points outside the approved plan-view polygon, including inset cutouts. Callers supply acceptance limits. Release limits still depend on the chart evaluation.
- **Entry points.** `ChartCalibration.swift` in `SimPlateCore` and shared synthetic vectors in `contracts/testdata/calibration/calibration-vectors.synthetic.json`. The matrix uses normalized page coordinates with x increasing right and y down. Contract page numbers are one-based.
- **Verification.** Ran `swift test --package-path apps/ios/SimPlateCore`, `npm test`, `npm run typecheck`, and `npm run fixtures:check`. The Swift vectors check the fit, meter residuals, binding, weak geometry, and region containment. The independent review reproduced unsafe fits for unrelated control points and a near-collinear control layout and confirmed that the revised implementation rejects both.
- **UI and copy review.** No user-facing surface changed. Native page/crop conversion and verified file identity at the reader boundary are still required before plotting. TypeScript parity, calibration UI, chart-class evaluation, and telemetry overlays remain pending. The Swift core rejects calibrations that cross the antimeridian.

### 2026-12-31 Private chart procedure links and Swift matching

- **Status.** Imported charts can be linked to an airport ICAO and a user-entered procedure label, edited, or unlinked. The association is local to the chart record and works without an account or a flight plan. Flight phase pinning and suggestions in the app remain pending.
- **Entry points.** Plate details on iPad and chart details in the iPhone library open the shared association editor. The chart store validates and persists the optional association in the existing catalog, so older imports reopen normally. The Swift matcher in `SimPlateCore` ranks supplied candidates and returns structured evidence. It does not write links or ship fixture charts.
- **Verification and UI review.** Built the native app for the iPad simulator. On iPad Pro 11-inch (M5), iPadOS 27.2, opened the editor in landscape light and portrait dark at accessibility-medium text size, checked invalid-ICAO feedback, saved and relaunched with the link visible, and confirmed removal. The chart stayed on page 2 at the same zoom, and stored PDF and ink digests were unchanged. On iPhone 17 (iOS 26.5), opened the editor from Chart library, saved a link, reopened its prefilled fields, and confirmed removal. A macOS store harness also checked replacement, invalid labels, older and partially damaged catalog data, and preserved viewport. Physical devices and VoiceOver interaction remain pending.
- **Swift matcher baseline.** `swift test --package-path apps/ios/SimPlateCore` validated all 45 synthetic labeled cases. The matcher suggested the expected edition for all 21 labeled matches (100% precision and recall on this corpus), withheld suggestions in all 12 ambiguous cases, and returned no match in the 12 negative cases. It also tests conflicting input, insufficient evidence, and distinct providers. The baseline covers one synthetic corpus and no app/provider integration.

### 2026-12-31 iPad plate-first layout

- **Status.** Updated the native iPad workspace for task 3.4. The plate takes the larger pane in landscape, with a collapsible panel for available PDF details and a persistent strip for imported chart shortcuts. In portrait and narrow windows, plate details open in a sheet. The iPad reader header puts page controls and markup beside the chart identity. Flight, phase, map, and telemetry UI remain pending.
- **Entry points.** `IPadWorkspaceView.swift`, `ChartContextPane.swift`, `WorkspaceView.swift`, and the iPad header in `ChartReaderView.swift`, in the existing `SimPlate` Xcode scheme.
- **Verification.** Simulator build passed on Xcode 27.3. On iPad Pro 11-inch (M5), iPadOS 27.2, switched between the synthetic multi-inset and 240-page PDFs and confirmed the large PDF returned to page 2 with the same zoom. Confirmed the detail-pane toggle and the portrait details sheet. On iPhone 17, iOS 26.5, the same build reopened a local PDF with the existing reader controls.
- **UI and copy review.** Inspected iPad landscape in light and dark appearance, portrait at accessibility-medium text size, Files import and the invalid-PDF recovery alert. Inspected the empty state on iPad (A16), iPadOS 27.2. Removed the chart-library shortcut from the empty workspace and checked that populated shortcuts remain individual 44-point accessibility targets. The context pane uses available PDF metadata, and the source label reads “Imported PDF”. Physical Pencil and iPad tests, VoiceOver interaction, and Stage Manager window resizing remain pending.

### 2026-12-31 iOS private chart workspace

- **Status.** First iOS slice for tasks 3.4, 4.2, 4.6 and 4.13. It imports a private PDF from Files, keeps the source bytes on the device, and persists the selected chart, page, viewport and local page ink. The broader work package cases remain open.
- **Entry points.** The `SimPlate` scheme in `apps/ios/SimPlate/SimPlate.xcodeproj`. The target uses SwiftUI for the workspace, PDFKit for document loading and PencilKit drawing data for local markup. The app excludes imported PDFs from OS backup. Chart catalog metadata, viewport and ink can be backed up by the OS.
- **Verification.** `npm run fixtures:check` and `swift test --package-path apps/ios/SimPlateCore` passed. Simulator build with the `SimPlate` scheme passed on Xcode 27.3. On iPhone 17 (iOS 26.5), imported the regenerated 240-page PDF via Files, checked the stored copy with `cmp`, advanced to page 2, pinched to about 1.55× fit, and confirmed page and zoom after relaunch. On iPad Pro 11-inch (M5), iPadOS 27.2, the integrated build imported the synthetic multi-inset plate and restored zoom, rotation and visible pen ink after relaunch. The reader harness additionally covered highlighter, eraser, and undo and redo.
- **UI and copy review.** Inspected the iPhone empty state, Files picker, PDF reader, and invalid-PDF alert in the rendered app. Verified that Try another PDF reopened Files and a valid file could be imported. Inspected the iPad reader harness in portrait light and the integrated iPad workspace in landscape dark, including the chart library, reader and invalid-PDF alert. Inspected the iPhone reader at accessibility-medium text size. Physical hardware, VoiceOver interaction and full workspace recovery coverage remain pending.
- **Open assumptions.** The iOS 17 deployment target is provisional. Physical iPhone and iPad coverage, Pencil hardware, the large-PDF benchmark with live telemetry (VC-IOS-1), manual procedure association, local matching, calibration, and the shared annotation format remain pending.

### 2026-12-31 WP1 partial: tasks 1.3 to 1.6 integrated
- **Status.** Tasks 1.3, 1.4 and 1.6 done to their stated scope. Task 1.5 is `[~]`: the local Worker skeleton is done, remote deploy is pending Cloudflare account credentials. Tasks 1.1, 1.5a and 1.7 to 1.11 open. Nothing staged or committed. Each task passed its own gate review (APPROVED).
- **Entry points.** `tools/fixtures` and `contracts/fixtures/` (1.3). `apps/ios/SimPlateCore` and `apps/simbridge/SimPlate.SimBridge.sln` (1.4). `services/cloud` (1.5). `docs/SUPPORT_MATRIX.md` (1.6). `docs/decisions/DR-0011` to `DR-0015`, all listed in the decisions README. Existing contract schemas and golden files are unchanged.
- **Run.** At the repo root: `npm install`, `npm test`, `npm run typecheck`, `npm run fixtures:check`. In `apps/ios/SimPlateCore`: `swift test`. In `apps/simbridge`: `dotnet test SimPlate.SimBridge.sln`.
- **Observed.** macOS 27.2.1 arm64, Node 24.22.2, npm 11.19.1, Swift 6.4.4, Xcode 27.3, .NET SDK 10.0.405 (runtime 10.0.16), 2026-12-31. `npm test`: exit 0, contracts 80, cloud 32 (4 files), fixtures 36 passed. `npm run typecheck`: exit 0 for all three workspaces. `swift test`: exit 0, 14 tests in 2 suites (80 parameterized golden cases and 9 other tests). `dotnet test`: exit 0, 89 passed, 0 failed. Logs: `.agents/tasks/simplate-1-3-to-1-6/final-*.log`.
- **Acceptance matrix.** Passed: VC-CONTRACT-1 (TypeScript), VC-CONTRACT-2, VC-CONTRACT-3 (Swift on macOS and C# on macOS), VC-CLOUD-1 (local Miniflare), VC-CLOUD-2 (static), VC-PLAT-7 (document review only). Still pending with the missing dependency: VC-CLOUD-3 (Cloudflare account credentials), VC-MATCH-1 (local matcher, task 4.3), VC-PLAT-8 (iOS app, physical iPhone and iPad), VC-PLAT-9 (Windows machines, SimBridge build, owner decision on Windows 10), VC-PLAT-10 (Windows, Edge and Firefox on macOS, older pinned browsers, web workspace), VC-PLAT-11 (Windows 11 host, second Mac or CI, Linux image), VC-PLAT-1 to VC-PLAT-6, VC-IOS-1 and VC-READ-1 (physical iPad, render benchmark).
- **Not covered.** Swift on an iOS simulator or device. C# on Windows. Swift and C# reading the fixtures and corpus (only the golden files). Another OS or Node major for the generated fixture bytes. Remote Cloudflare deploy. No minimum OS, browser or device version is tested: 36 of 39 support matrix rows are `unverified`.
- **Open assumptions.** Large PDF threshold of 25 MiB and 200 pages is indicative (DR-0012). Corpus labels are authored judgments until the matcher runs (task 4.3). Swift and C# use a keyword-subset validator that differs from Ajv on `date-time` forms no golden file uses (DR-0013). D1 `database_id` values are placeholders (DR-0014). Owner questions in `docs/SUPPORT_MATRIX.md` stay open: Windows 10 22H2 (O-1), Apple floor (O-2), and case numbering VC-PLAT-7 to VC-PLAT-11 against R2 (O-4). npm install-script notice for esbuild, workerd and fsevents is not approved; tests run without it. `~/.kiro/settings/permissions.yaml` was changed on 2026-12-30 21:52 at the owner's request, before these tasks, and was not touched by them.
- **UI and copy review.** These tasks did not change a user-facing surface. No screen, string catalog, error message shown to a pilot or public page was added or edited. Strings added are fixture content (PDF and PNG text carrying the synthetic label), developer diagnostics in the Swift and C# validators, the operator-only `/health` JSON, and development documents. Inspected: the generated PDFs and raster in one-off renders (task 1.3), and the diff for user-visible strings. A rendered review on iOS, web and Windows is not applicable until a client consumes them (VC-UI-1, VC-UI-2 pending).
### 2026-12-30 WP1 partial: spec and contracts

- **Status.** Spec written. Schemas for telemetry, pairing, catalog, rights, flight, annotation, manifest, calibration and errors done. Task 1.2 complete. Tasks 1.1, 1.3 to 1.11 open.
- **Entry points.** `.kiro/specs/simplate-release/{requirements,design,tasks}.md`, `docs/ACCEPTANCE_MATRIX.md`, `docs/decisions/`, `contracts/schemas/`, `contracts/golden/`, `packages/contracts-ts/`.
- **Run.** `npm install`, then `npm test` and `npm run typecheck` at the repo root.
- **Observed.** 80 tests pass on macOS 27.2.1, Node 24.22.2. This covers the TypeScript consumer only. Toolchains present here: Xcode 27.3 with iOS 26.5, 27.0 and 27.2 simulators. Not present: .NET SDK, Windows, MSFS, a physical iPad, Cloudflare and AWS credentials.
- **Design choices in the schemas.** `stale` is not a wire state, clients derive it. Telemetry `live` and `paused` require a position. The error contract carries a code and a remedy key and no message text. Viewport lives per device, not in the flight record. Manual calibration requires four reference points and a check point. Rights default to explicit values with no implicit allow.
- **UI and copy review.** Not applicable: no user-facing surface changed. The error contract was shaped so clients map codes to authored strings (R20.3). The string catalog lint is task 1.5a and is still open.
- **Open assumptions.** Schema field sets, enum values and the 1.x compatibility rule are first drafts and will change as clients consume them. Phase names are a draft list. Thresholds and the 5 s recovery target are indicative only.
- **Workflow note.** One earlier `npm install` was cancelled mid-run. It was rerun and completed.
