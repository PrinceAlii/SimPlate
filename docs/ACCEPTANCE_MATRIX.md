# SimPlate acceptance matrix

Status values: `pending` (not run), `passed`, `failed`, `blocked` (dependency missing, named). Record the exact environment and evidence when a case leaves `pending`. Fixture, simulator-runtime or static results never close a case that names real hardware, a browser build, credentials, signing or a provider.

Last updated: 2027-01-01. VC-CONTRACT-1 (TypeScript), VC-CONTRACT-2, VC-CONTRACT-3 (Swift and C#), VC-CLOUD-1 and VC-CLOUD-2 have passed, all on the dev machine. VC-PLAT-7 is a document review of `docs/SUPPORT_MATRIX.md` and verifies no minimum. No case has been run on target hardware. The iOS app and the Swift matcher and calibration code have had partial runs in the Xcode iOS simulator with synthetic fixtures and on the macOS host. They are noted in the evidence column of the cases they touch, and those cases stay `pending` because each also names a physical device, the laptop client, a benchmark or data that has not run. Statuses were not changed in the 2027-01-01 documentation audit or in the later 2027-01-01 reconciliation, which added the iPad manual-coordinate preview and the local-testing Airservices permission. Five official DAP PDFs are staged for local testing only ([DR-0009](decisions/DR-0009-australian-chart-acquisition.md)). One of them, `SSYAD01-187_26NOV2026.pdf`, has been imported through Files in the iPad Pro 11-inch (M5) simulator, iPadOS 27.2. The reader showed page 1 of 1, and the parent verified that the stored bytes equal the source SHA-256. The other four are staged only. No case has passed against them, and official matching, calibration and the 20-page evaluation are pending.

Needs column: `auto` = can pass on any dev machine. Otherwise the named dependency.

## Contracts and platform (WP1)

| ID | Case | Reqs | Needs | Status | Environment / evidence |
| --- | --- | --- | --- | --- | --- |
| VC-CONTRACT-1 | Every schema validates its golden valid files and rejects its invalid files; unknown major version gives `unsupported_schema_version` | R1.1 R1.2 | auto | passed (TypeScript consumer only) | 80 tests, `npm test`. macOS 27.2.1, Node 24.22.2, vitest 2.1.9, ajv 8.21.0. 2026-12-30. Rerun at final integration on 2026-12-31 (`npm test`, exit 0, same 80 tests). Swift and C# consumers are VC-CONTRACT-3, still pending. |
| VC-CONTRACT-2 | Fixture set complete, hashes and permissions recorded, large PDF meets size and page thresholds | R1.4 | auto | passed | `npm test`: 36 fixture tests plus the 80 contract tests, `npm run typecheck`, `npm run fixtures:check`. macOS 27.2.1, Node 24.22.2, npm 11.19.1, vitest 2.1.9, ajv 8.21.0. 2026-12-30. Large PDF 38,652,346 bytes and 240 pages against the DR-0012 floor of 25 MiB and 200 pages. Hashes pinned in the test. Checked by TypeScript only. PDFKit on macOS 27.2.1 opened all six PDFs with the expected page counts, one-off and not part of the suite. No render benchmark: VC-IOS-1 and VC-READ-1 stay pending. |
| VC-CONTRACT-3 | Swift and C# consumers decode the same golden files | R1.5 | Swift: auto; C#: .NET SDK | passed (Swift and C#) | Swift: `swift test` in `apps/ios/SimPlateCore`, 14 tests, 89 test cases, exit 0. Swift 6.4.4 (swiftlang-6.4.4.3.6), Xcode 27.3 (27C47), macOS 27.2.1 arm64. C#: `dotnet test apps/simbridge/SimPlate.SimBridge.sln`, 89 tests, 0 failed, exit 0. .NET SDK 10.0.405, runtime 10.0.16, net10.0, xunit 2.9.3, xunit.runner.visualstudio 3.1.4, Microsoft.NET.Test.Sdk 17.14.1, macOS 27.2.1 arm64. Date 2026-12-31. Both suites were rerun at final integration on 2026-12-31 with the same counts and exit 0. Both read `contracts/golden` in place: 22 valid and 31 invalid files over nine schemas, plus the unsupported-major and higher-minor cases. Both use a keyword-subset validator per DR-0013, not a general JSON Schema library. Not covered: Swift on an iOS simulator or device, C# on Windows. TypeScript run is VC-CONTRACT-1. |
| VC-CLOUD-1 | Worker health route, D1 migration stub, R2 binding and Durable Object stub run locally in workerd for each of dev, staging and production | R1.6 | auto | passed (local only) | `npm test` in `services/cloud`: 3 Worker projects (dev, staging, production) of 8 tests each, exit 0. macOS 27.2.1 arm64, Node 24.22.2, npm 11.19.1, wrangler 4.177.0, miniflare 5.20261217.1, workerd 1.20261217.1, vitest 4.1.12, @cloudflare/vitest-plugin 1.13.2, TypeScript 5.9.3. 2026-12-31. Each project loads that environment's own bindings from `wrangler.jsonc` and checks `/health` reports the same environment name. A one-off `wrangler dev --env dev --local` run returned HTTP 200 with the same body for `/health` and 404 for another path; that run is not part of the suite. Runs in Miniflare, not on Cloudflare. |
| VC-CLOUD-2 | Wrangler environments are separate: no bindings at top level, distinct worker name, D1 database name and id, R2 bucket per environment, no secret-like values or `.dev.vars`/`.env` files in the package, no reference to `apps/simbridge` in `src` | R1.6 | auto | passed (static) | `npm test` in `services/cloud`, `config` project, 8 tests, exit 0. Configuration is resolved by wrangler's `unstable_readConfig`. macOS 27.2.1 arm64, Node 24.22.2, npm 11.19.1, wrangler 4.177.0, miniflare 5.20261217.1, workerd 1.20261217.1, vitest 4.1.12, @cloudflare/vitest-plugin 1.13.2, TypeScript 5.9.3. 2026-12-31. The D1 `database_id` values are placeholders until `wrangler d1 create` runs with credentials. A configuration check does not show that separate resources exist on Cloudflare. |
| VC-CLOUD-3 | Each environment deploys with its own D1 database, R2 bucket and Durable Object namespace, and `/health` answers on the deployed Worker | R1.6 | Cloudflare account credentials | pending | Missing: Cloudflare account credentials. No `wrangler login`, deploy or remote call was made. |
| VC-PLAT-1 | SimConnect x64 connect, read and reconnect on MSFS 2020 | R2.3 | Windows + MSFS 2020 | pending | |
| VC-PLAT-2 | Same on MSFS 2024 | R2.3 | Windows + MSFS 2024 | pending | |
| VC-PLAT-3 | Browser LAN access, secure-context and permission behavior, internet disabled: Chrome, Edge on Windows | R2.3 R12 | Windows + browsers | pending | |
| VC-PLAT-4 | Same on macOS Chrome, Edge, Firefox | R2.3 R12 | macOS + browsers | pending | |
| VC-PLAT-5 | Same on Safari macOS; Firefox Windows | R2.3 R12 | macOS, Windows | pending | |
| VC-PLAT-6 | Relay E2E protocol interop across Swift, TypeScript, C# with shared vectors | R2.3 R13.2 | auto (C# needs SDK) | pending | |
| VC-PLAT-7 | `docs/SUPPORT_MATRIX.md` exists, every minimum is `unverified` or `tested` with a recorded run, every `unverified` row names its next test, vendor documentation is kept apart from observed results | R2.1 R2.2 | manual (document review) | passed (document review only) | Reviewed by the author on 2026-12-31 on macOS 27.2.1 arm64 by reading the file and counting rows with `grep`: 39 rows in sections 1 to 5, 36 `unverified`, 2 `tested` (SEP-1 static, SEP-2 local, both about configuration separation and neither a version minimum), 1 with no minimum (BLD-A3). Each `unverified` row has a next test. 29 sources are listed with fetch date 2026-12-31. This verifies the document and no minimum version: no iOS, iPadOS, Windows, browser or build-host minimum has been tested. An independent review is the task gate. |
| VC-PLAT-8 | The iOS app installs and completes the core flow on the lowest iOS and iPadOS versions claimed, on a physical iPhone and a physical iPad (rows IOS-1, IOS-2, IPAD-1, IPAD-2, IPAD-3) | R2.1 | iOS app (task 3.4), physical iPhone and iPad at the floor OS | pending | Missing: physical devices on the candidate floor versions, the owner's proposed floor, and a completed core flow (flight, phase and map are not built). The iOS app target exists and its simulator runs do not count. Its iOS 17.0 deployment target is provisional and untested. |
| VC-PLAT-9 | SimBridge installs, runs and pairs on each Windows version claimed (x64), and the Windows 10 question (O-1) has a recorded decision (rows WIN-1 to WIN-5) | R2.1 | Windows machines, SimBridge build, owner decision | pending | Missing: Windows machines on the candidate versions, a SimBridge build (tasks 2.1 to 2.8), and the owner's decision on Windows 10 22H2. |
| VC-PLAT-10 | The offline workspace and LAN telemetry run with internet disabled on the lowest claimed version of Chrome, Edge and Firefox on Windows and macOS, and Safari on macOS (rows BRW-1 to BRW-9) | R2.2 | browsers pinned at the floor version on Windows and macOS | pending | Missing: a Windows machine, Edge and Firefox on macOS (not installed on the dev Mac), older pinned browser builds, and the web workspace (WP3 and WP5). Chrome 159.0.8154.113 and Safari 27.2 are installed on the dev Mac and untested. |
| VC-PLAT-11 | Clean-checkout build and tests run on each documented build host: Windows 11 x64, a second Mac or CI image, and the Cloudflare tooling on Windows 11 and Linux (rows BLD-W1 to BLD-C3) | R2.1 | Windows machine, second Mac or CI, Linux CI | pending | Observed, not a pass: macOS 27.2.1 (build 26B131) arm64, Apple M5, Xcode 27.3 (27C47), Swift 6.4.4, .NET SDK 10.0.405, Node 24.22.2, npm 11.19.1, wrangler 4.177.0, 2026-12-31. Missing: a Windows 11 host, a clean Mac or CI image, a Linux image. |

## Windows (WP2)

| ID | Case | Reqs | Needs | Status |
| --- | --- | --- | --- | --- |
| VC-WIN-1 | Signed installer installs on clean Windows without dev tools | R3.8 | Windows VM, cert | pending |
| VC-WIN-2 | Tray, status window, single instance | R3.1 R3.4 | Windows | pending |
| VC-WIN-3 | Pair, start, pause, slew, teleport on MSFS 2020 | R3 R5 | Windows + MSFS 2020 | pending |
| VC-WIN-4 | Same on MSFS 2024; disconnect, restart, reconnect within the indicative target | R3 R5 | Windows + MSFS 2024 | pending |
| VC-WIN-5 | Opt-in startup takes effect next sign-in, no duplicate process | R3.4 | Windows | pending |
| VC-WIN-6 | Folder boundaries: traversal, symlink, unauthorized device denied; chart access survives adapter failure | R3.2 R3.6 | auto (logic) + Windows | pending |
| VC-WIN-7 | Firewall rule bound to private networks; help shown when blocked | R3.5 R3.7 | Windows | pending |
| VC-WIN-8 | Installer publisher, signature verification, upgrade preserves pairing, interrupted upgrade recovery | R3.8 | Windows, cert | pending |
| VC-WIN-9 | Update available does not interrupt telemetry; uninstall clean | R3.8 | Windows | pending |

## Pairing and telemetry

| ID | Case | Reqs | Needs | Status |
| --- | --- | --- | --- | --- |
| VC-PAIR-1 | Expired invite rejected | R4.2 | auto | pending |
| VC-PAIR-2 | Single-use invite; replay rejected | R4.2 | auto | pending |
| VC-PAIR-3 | Per-device credential; approval required | R4.2 | auto | pending |
| VC-PAIR-4 | Revocation closes active session and blocks reconnect | R4.4 | auto + Windows | pending |
| VC-PAIR-5 | Browser pairing and endpoint trust per browser | R4.3 | browsers | pending |
| VC-PAIR-6 | Remote access off by default, per device, toggle leaves LAN pairing | R4.5 | auto + Windows | pending |
| VC-PAIR-7 | Lost-device re-pairing and rate limits | R4 | auto | pending |
| VC-TEL-1 | Freshness state machine: live, paused, stale, disconnected, slew, teleport | R5 | auto | pending |
| VC-TEL-2 | LAN and relay show identical states | R5.3 | auto + hardware | pending |
| VC-TEL-3 | Foreground and reconnect request full snapshot; no extrapolation | R5.4 | auto | pending |
| VC-TEL-4 | Network or provider feed failure leaves own-aircraft telemetry | R5.6 | auto | pending |

## Workspace, catalog, reader, calibration, annotations (WP3, WP4)

| ID | Case | Reqs | Needs | Status | Environment / evidence |
| --- | --- | --- | --- | --- | --- |
| VC-FLIGHT-1 | SimBrief import of a representative Australian route | R6.2 | auto + SimBrief account for live | pending |
| VC-FLIGHT-2 | .PLN import and export | R6.2 | auto | pending |
| VC-FLIGHT-3 | Manual airports; route provenance and cycle mismatch shown | R6.1 R6.3 R6.4 | auto | pending |
| VC-FLIGHT-4 | Resume restores page and viewport on iPhone, iPad, laptop | R6.1 R6.7 | devices | pending | Partial, iOS simulator with synthetic PDFs: iPhone 17 (iOS 26.5) restored page 2 and about 1.55× zoom after relaunch. iPad Pro 11-inch (M5), iPadOS 27.2, restored zoom, rotation and pen ink. No flight record, laptop or physical device. See the 2026-12-31 handoffs in STATUS. |
| VC-FLIGHT-5 | Missing-plate slot; phase change keeps plate open | R6.5 R6.6 | auto | pending |
| VC-FLIGHT-6 | Keyboard operation (laptop), iPad touch targets | R6.9 | auto + iPad | pending | Partial: the iPad chart shortcuts were inspected as individual 44-point targets in the iPad simulator. No laptop client and no physical iPad. |
| VC-CAT-1 | `canDo` permission matrix | R7.6 | auto | pending |
| VC-CAT-2 | Ingestion validation and checksums | R16.1 | auto | pending |
| VC-CAT-3 | Atomic publish and rollback in staging | R16.2 | Cloudflare staging | pending |
| VC-CAT-4 | Source and edition labels visible; newer edition does not replace open plate | R7.3 R16.4 | auto | pending |
| VC-DATA-1 | Source policy check recorded before publication | R7.7 | manual | pending |
| VC-DATA-2 | Interrupted pack update keeps previous ready revision | R11.2 | auto | pending |
| VC-DATA-3 | Missing files and equivalent PDF match | R11 R8 | auto | pending |
| VC-DATA-4 | Annotation edition pinning and deliberate migration | R10.3 | auto | pending |
| VC-READ-1 | Page navigation, zoom, pan, rotate, fit, saved view | R8.1 | auto | pending | Partial: the iOS reader (PDFKit) navigated pages, zoomed and restored the viewport in the simulator. No web reader and no render benchmark. |
| VC-READ-2 | Private import from device and Windows folder | R8.2 | devices | pending | Partial: iOS Files import in the simulator with synthetic PDFs, and the invalid-PDF recovery alert. No physical device, web picker or Windows folder access. |
| VC-READ-3 | Margins and legends reachable | R8.1 | auto | pending |
| VC-READ-4 | Original asset bytes unchanged after import and use | R8.6 | auto | pending | Partial, iOS simulator: the stored copy matched the source with `cmp`, and stored PDF and ink digests were unchanged after the calibration session. No automated byte-identity test is recorded, and there is no web or Windows path. |
| VC-MATCH-1 | Local matcher on labeled corpus: metrics recorded, ambiguous left unlinked | R8.3 | auto | pending | Swift matcher (`swift test` on the macOS host) passed all 45 synthetic cases: 21 correct suggestions, 12 ambiguous with no suggestion, 12 no match. Precision and recall were 100% on this corpus. App confirmation flow and web matcher remain pending. |
| VC-MATCH-2 | Bedrock ranking validated against candidate IDs, pilot confirmation required | R8.4 | auto (mock) | pending |
| VC-MATCH-3 | Local vs Bedrock comparison on same corpus | R8.5 | AWS credentials | pending |
| VC-IOS-1 | Large PDF + live telemetry + Pencil on the oldest supported iPad | R8.7 | physical iPad | pending | Not a benchmark. The 240-page fixture opened in the iPhone 17 simulator reader. No physical iPad, no Pencil and no telemetry feed. |
| VC-CAL-1 | Fit and validation math golden vectors | R9.3 | auto | pending | Swift vectors pass for affine and projective fits, independent meter residuals, weak geometry and gated regions. TypeScript parity remains pending. |
| VC-CAL-2 | Calibration UI flow on both clients | R9.7 | auto + iPad | pending | Partial, iPad Pro 11-inch (M5) simulator, iPadOS 27.2: calibrated one page of the synthetic multi-inset PDF by hand (affine fit, outline, 4 reference points, 1 check point, synthetic limits), saved, reopened after relaunch, and showed Needs review when the PDF bytes changed. The web client, iPhone, intrinsic PDF rotation, VoiceOver and physical hardware are not covered. |
| VC-CAL-3 | At least 20 varied pages evaluated | R9.3 | auto + permitted charts | pending | Not run. Five official DAP PDFs (aerodrome, SID, STAR, ILS or LOC, RNP) are staged outside Git in simulator Files under Airservices' written permission for local testing (DR-0009). Only `SSYAD01-187_26NOV2026.pdf` has been imported (iPad Pro 11-inch (M5) simulator, iPadOS 27.2, page 1 of 1, stored bytes equal the source SHA-256, parent-verified). The other four are staged and not imported. None is matched, calibrated or evaluated, and the five are fewer than 20 pages of varied content. |
| VC-CAL-4 | Poor fits, invalid scales, replaced editions refuse to plot | R9.4 | auto | pending |
| VC-CAL-5 | No marker outside valid region; telemetry strip on uncalibrated pages | R9.4 R9.5 | auto | pending | Partial, iPad Pro 11-inch (M5) simulator, iPadOS 27.2, landscape, 49 Swift tests and an Xcode simulator build (parent-verified, carried here): the manual-coordinate preview from Page options showed an in-region synthetic point and removed the marker for an out-of-region point, with authored feedback. It checks the exact verified PDF snapshot, page and approved polygon. No live telemetry, aircraft overlay, telemetry strip, iPhone, portrait, dark appearance, VoiceOver, physical hardware or official chart was covered. Limitation: per-page undo and redo history resets when the reader switches documents for the preview. Saved ink remains. |
| VC-ANN-1 | Op log reducer identical on both clients | R10.1 | auto | pending |
| VC-ANN-2 | Annotation alignment across devices | R10.6 | devices | pending |
| VC-ANN-3 | Edition update is notice-only; copy or realign deliberate | R10.3 | auto | pending |
| VC-ANN-4 | Export respects rights | R10.4 | auto | pending |

## Offline, web, connector (WP5)

| ID | Case | Reqs | Needs | Status |
| --- | --- | --- | --- | --- |
| VC-OFF-1 | Verify-then-commit per asset group | R11.2 | auto | pending |
| VC-OFF-2 | Failed update preserves previous revision | R11.2 | auto | pending |
| VC-OFF-3 | Basemap manifest completeness incl. attribution | R11.3 | auto | pending |
| VC-OFF-4 | Quota estimate and handling | R11.4 | browsers | pending |
| VC-OFF-5 | Eviction detected on reopen, readiness accurate | R11.4 R11.6 | browsers | pending |
| VC-OFF-6 | Charts and basemap readiness shown separately | R11.1 | auto | pending |
| VC-WEB-1..4 | Prepare pack, close, disable internet, reopen, view route and plates, switch pages, annotate: Chrome, Edge, Firefox on Windows and macOS, Safari on macOS (one case per browser family) | R11 R12 | browsers | pending |
| VC-WEB-5 | Same with live LAN telemetry | R12.1 | browsers + Windows bridge | pending |
| VC-WEB-6 | SimBridge stopped, internet on | R12 | browsers | pending |
| VC-WEB-7 | Internet and SimBridge both absent | R12 | browsers | pending |
| VC-WEB-8 | Denied browser permissions | R12.4 | browsers | pending |
| VC-CON-1 | Connector install and local origin trust | R12.1 | Windows, macOS | pending |
| VC-CON-2 | Connector fallback telemetry | R12.1 | browsers | pending |
| VC-CON-3 | One-time per-flight copy reopens and refreshes | R12.2 | browsers | pending |
| VC-CON-4 | Offline edits preserved on return | R12.2 | browsers | pending |

## Relay, sync, providers (WP6, WP7)

| ID | Case | Reqs | Needs | Status |
| --- | --- | --- | --- | --- |
| VC-RELAY-1 | Connect from another network without account | R13 | two networks | pending |
| VC-RELAY-2 | Expired and repeated invites, per-device permission | R13.4 | auto | pending |
| VC-RELAY-3 | Relay sees ciphertext only | R13.2 | auto | pending |
| VC-RELAY-4 | No plaintext aircraft state in logs | R13.3 | auto | pending |
| VC-RELAY-5 | Revocation and endpoint binding | R13.4 R13.5 | auto + hardware | pending |
| VC-RELAY-6 | Reconnect restores authorized session only | R13.4 | auto | pending |
| VC-SYNC-1 | VATSIM Connect and email OTP sign-in, linking, recovery, deletion | R14.2 | credentials | pending |
| VC-SYNC-2 | Two offline devices: deterministic conflicts | R14.3 | auto | pending |
| VC-SYNC-3 | Prior choice restorable as new revision | R14.3 | auto | pending |
| VC-SYNC-4 | Ink merge, tombstones | R14.3 | auto | pending |
| VC-SYNC-5 | Retry dedup and recovery after reconnect | R14.3 | auto | pending |
| VC-SYNC-6 | Wrong-account isolation; no upload without approval | R14.6 | auto | pending |
| VC-SYNC-7 | Missing or different PDF; Locate PDF after hash match | R14.7 | auto | pending |
| VC-SYNC-8 | Sign-out retains; device removal warns of unsynced work | R14.5 | auto | pending |
| VC-PROV-1 | Provider terms, quotas, offline permissions recorded | R15.5 | manual | pending |
| VC-PROV-2 | Weather source time and staleness | R15.3 | auto | pending |
| VC-PROV-3 | Last report retained on failure | R15.3 | auto | pending |
| VC-PROV-4 | One network at a time; stale traffic hidden | R15.4 | auto | pending |
| VC-PROV-5 | Runway and radio provenance; missing-data state | R15.6 | auto | pending |
| VC-PROV-6 | Attribution in each map mode | R15.2 | auto | pending |
| VC-PROV-7 | VATSIM production registration; App Store sign-in review | R15.7 | accounts | pending |

## Release and operations (WP8)

| ID | Case | Reqs | Needs | Status |
| --- | --- | --- | --- | --- |
| VC-REL-1 | Web deploy and cache update | R17.1 | Cloudflare | pending |
| VC-REL-2 | App Store/TestFlight build | R17.1 | Apple account | pending |
| VC-REL-3 | Signed Windows package integrity | R17.1 | certificate | pending |
| VC-REL-4 | Signed connector packages | R17.1 | certificates | pending |
| VC-REL-5 | Platform limits recorded with remedy | R17.2 | manual | pending |
| VC-OPS-1 | Payload-free observability | R18.3 | Cloudflare | pending |
| VC-OPS-2 | Staging publish and rollback | R16.2 | Cloudflare | pending |
| VC-OPS-3 | D1 load and restore | R18.4 | Cloudflare | pending |
| VC-OPS-4 | Service recovery and rollback drill | R18.4 | Cloudflare | pending |
| VC-OPS-5 | Cost projection and alert; services stay running | R18.1 R18.2 | auto (synthetic) + billing APIs | pending |

## UI and copy (all surfaces)

| ID | Case | Reqs | Needs | Status | Environment / evidence |
| --- | --- | --- | --- | --- | --- |
| VC-UI-1 | String inventory and catalog lint pass for the surface; every error code maps to an authored message and remedy | R20.1 R20.3 | auto | pending | Partial, 2027-01-01: catalog coverage and pattern lint tests pass for the TypeScript, Swift and .NET catalogs on macOS. No surface uses them yet, so no surface inventory has passed. |
| VC-UI-2 | Rendered review with permitted or labeled synthetic data: loading, empty, offline, error, recovery states, sizes, light and dark, focus, contrast, targets | R20.5 R20.6 | device or browser per surface | pending | Partial, iOS simulator only (iPhone 17 and iPad simulators): empty state, Files picker, reader, invalid-PDF alert, plate-first workspace, procedure-link editor and calibration editor were inspected, and the manual-coordinate preview was checked on the iPad simulator in landscape with a synthetic point and an out-of-region point, with the unrendered states listed per handoff in STATUS. No web, Windows, physical-device or VoiceOver review, and no rendered review of an official chart (one was imported and showed page 1 of 1, and nothing more was inspected), and the preview's other states and appearances are not rendered. |
| VC-UI-3 | Malformed Bedrock result and provider failure show authored copy and manual path; imported text rendered as text | R20.3 R20.4 | auto | pending |
| VC-UI-4 | Telemetry state wording matches measured state (paused, stale with age, disconnected, offline feed) | R20.2 | auto | pending |

## End-to-end scenarios (PLAN)

| ID | Scenario | Surfaces | Status |
| --- | --- | --- | --- |
| E2E-1 | Australian IFR briefing | iPad, iPhone, laptop | pending |
| E2E-2 | Local flight without internet | laptop all browsers, iPad, Windows + MSFS | pending |
| E2E-3 | Bridge unavailable | laptop, iPad | pending |
| E2E-4 | Remote flight | laptop on another network, Windows | pending |
| E2E-5 | Multi-device sync | two devices | pending |
| E2E-6 | New chart edition | iPad, laptop | pending |
| E2E-7 | Provider interruption | laptop, iPad | pending |
