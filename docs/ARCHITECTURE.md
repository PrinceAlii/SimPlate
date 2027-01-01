# SimPlate technical architecture

Proposed technology choices and component responsibilities for the full SimPlate product. The client is responsible for charts and flight workspace state. Live simulator state comes from SimBridge.

## Technology choices

| Component | Proposal and reason |
| --- | --- |
| iPhone and iPad | Swift and SwiftUI, PDFKit for document pages, MapLibre Native for maps, SQLite for structured local data, and app-managed chart files. SwiftUI supports a native iPad workspace and compact iPhone layout. |
| Laptop web | React, TypeScript and Vite, with PDF.js, MapLibre GL JS, a service worker for the offline application, IndexedDB for workspace and pack data, and explicit storage readiness checks. A client-rendered app keeps the prepared workspace usable without the server. |
| Windows SimBridge | C# on supported .NET LTS, WPF for status and settings, WinForms NotifyIcon for the tray, and an isolated read-only SimConnect adapter. ASP.NET Core is the proposed local pairing and telemetry host. |
| Laptop connector fallback | Evaluate a signed lightweight Windows and macOS helper. One candidate serves the same web build and telemetry from a stable loopback origin on the laptop. Verify secure-context behavior and keep workspace continuity explicit if origin separation requires a pack transfer. |
| Hosted services | Cloudflare Workers Static Assets for web delivery, a TypeScript Worker for HTTP APIs, Durable Objects for the relay, D1 as the catalog and sync database to validate, R2 for permitted assets, and Queues for ingestion jobs when needed. Bedrock provides optional online matching. |
| Shared contracts | Versioned JSON telemetry and manifests, OpenAPI for HTTP, and common coordinate, edition and annotation rules. Share schemas and scenarios across platforms while each client owns its presentation. |

Map engines support both targets, but chart rendering, gestures, map overlays, and offline behavior need platform verification. [MapLibre Native for iOS](https://maplibre.org/maplibre-native/ios/latest/documentation/maplibre-native-for-ios/gettingstarted/) · [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/) · [ASP.NET Core WebSockets](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/websockets)

## Client stack comparison

This comparison focused on the iOS and laptop clients. All three options retain a separate Windows companion and independently hosted services.

| Option | What can be shared | What needs platform work |
| --- | --- | --- |
| SwiftUI on iOS and React on web | Wire formats, coordinate and annotation rules, design tokens, fixtures and verification scenarios | Two client UI and domain implementations. Use PDFKit and PencilKit on iOS, and PDF.js and browser pointer input on laptop. Each client has its own local storage and transport integration. |
| Expo and React Native Web | TypeScript domain logic for flights, annotations and sync, plus some navigation, settings, and workspace controls | Plan an iOS native reader and Pencil module, with a web PDF.js reader. Keep separate MapLibre and storage adapters, native pairing, and browser service-worker and input behavior. |
| Flutter for iOS and web | Dart domain logic and much of the widget layout, plus a cross-platform MapLibre package candidate | Validate mapping and offline support per platform. Either integrate a native reader and Pencil interface, or validate a Flutter reader for large PDFs and Pencil input. Web offline provisioning, keyboard access and browser transport stay platform-specific. |

Use this case to verify the selected clients during implementation. Open a large approach plate on the oldest supported iPad, draw with Pencil while telemetry updates, and reopen the same annotation on a prepared laptop after disabling internet. Verify saved zoom and pan, chart-to-ink alignment, keyboard navigation, and local telemetry on the agreed browser matrix. Storage eviction and browser LAN permissions still apply to every web runtime.

**Decision.** Use SwiftUI on iPhone and iPad and React on the laptop web. This gives the iOS reader direct access to native PDF and Pencil APIs and lets the browser workspace use web-native input and storage. Share data contracts and verification cases. Cloudflare is the chosen hosting provider, with Bedrock for optional matching. See [hosting costs and service choices](HOSTING_AND_OPERATIONS.md). Reader and connection performance still need verification.

[Expo web](https://docs.expo.dev/workflow/web/) · [Flutter web FAQ](https://docs.flutter.dev/platform-integration/web/faq) · [MapLibre Flutter platform features](https://maplibre.org/flutter-maplibre/features/)

## Windows companion comparison

| Stack | Strength for SimPlate | Tradeoff |
| --- | --- | --- |
| C#/.NET, WPF and WinForms NotifyIcon | Native status and settings windows, a built-in tray component, and a modern .NET host for LAN pairing and file serving. WPF gives the status window room to grow. | Maintain WPF styling and isolate the SimConnect SDK runtime boundary. |
| C#/.NET and WinForms | NotifyIcon and settings can live in one UI framework. Good fit if the companion stays a compact utility. | More hand-built work for a custom visual system or larger responsive settings surfaces. |
| C#/.NET and WinUI 3 | Modern Fluent controls for a more polished Windows settings experience. Can use the same bridge backend. | Adds Windows App SDK deployment and tray integration work for a utility that usually stays in the tray. |
| Rust and Tauri with React | Has a tray API and Windows installer tooling. Some UI and TypeScript can be reused if a macOS helper ends up needing a UI. | Adds Rust or a Windows adapter sidecar for SimConnect, plus WebView2 and a privileged UI-to-native boundary to maintain. The optional laptop helper can be chosen separately. |

**Decision.** Use C# on modern .NET LTS, WPF for the status window and settings, and WinForms NotifyIcon for the tray. Keep the read-only SimConnect adapter behind a narrow interface. Microsoft documents the managed wrapper for .NET Framework; test the native x64 SDK path via interop or an adapter process and keep a Framework helper available if the official managed wrapper is the better-supported integration. Neither WPF nor WinUI settles SDK compatibility.

Verify the installed companion on a clean supported Windows machine without developer SDK tools, subject to SDK redistribution requirements. Test MSFS 2020 and 2024, simulator shutdown and restart, tray lifecycle, signed install and update, and whether pairing and selected-folder access survive an adapter failure. Use a per-user tray app with opt-in launch at Windows sign-in. Verify that enabling or disabling launch takes effect on the next sign-in and does not spawn duplicate instances. No installer or runtime tests have been run. Distribute a signed installer from the SimPlate website. Verify signature and publisher on a clean install, preserve pairing and preferences on upgrade, and test interrupted upgrade and uninstall. Show signed updates in the tray and start installation only at the pilot’s request. Verify that a pending update leaves an active telemetry session running, and verify installer signatures before applying an upgrade.

[SimConnect SDK](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/simconnect-sdk/) · [Managed SimConnect guidance](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/programming-simconnect-clients-using-managed-code/) · [NotifyIcon](https://learn.microsoft.com/en-us/dotnet/api/system.windows.forms.notifyicon) · [Windows App SDK](https://learn.microsoft.com/en-us/windows/apps/windows-app-sdk) · [Tauri tray](https://v2.tauri.app/learn/system-tray/) · [Tauri Windows installer](https://v2.tauri.app/distribute/windows-installer/)

## Flight and data flow

1. The pilot opens a saved flight or imports SimBrief, an MSFS .PLN, or manual airport entries. The client stores route, procedure selections and pins locally and can retrieve catalog editions independently of SimBridge.

2. An offline pack tracks chart assets and the optional basemap independently. Verify and commit each asset group before marking it ready. A failed refresh keeps the previous ready version available. The client stores notes against the chart edition and page or frame. Where browser storage is cleared or evicted, the app checks available assets and reports what must be restored.

3. SimBridge sends timestamped snapshots and connection state. Local and remote transports feed the same client state. The map and calibrated charts show the aircraft. Ordinary PDFs retain a telemetry panel. For remote transport, only SimBridge and authorized clients can read the telemetry payload. Cloudflare Durable Objects handle routing metadata and ciphertext. Track weather and network data freshness separately. Retain timestamped weather with stale or expired state as applicable. Drop stale traffic positions from view. Verify that a network feed failure does not remove healthy local own-aircraft telemetry.

4. Optional sync sends user-created workspace and annotation changes. Provider ingestion and the catalog handle source assets and editions. Keep user-imported chart files private and anchor annotations to stable local identifiers. Apply competing runway or procedure selections in server revision order. Keep the previous selection in flight history. Deduplicate retries, and record a restore as a new revision. Merge independent annotation operations separately. When the PDF is absent, retain the synced annotations and show that notes exist. Use the stored document hash to verify the located PDF before restoring annotations to the plate. A different file can be imported independently while the synced plate remains unresolved. On sign-out, end the sync session and keep local data by default. Offer device-only removal. Before removal, identify unsynced work and offer export or cancellation. Preserve cloud revisions and prevent a different signed-in account from uploading retained data without explicit approval.

## Imported PDF matching

Extract airport, chart type, runway and procedure tokens from filenames and available on-device metadata. Rank only known candidates from the selected flight, catalog or approved regional navigation source. Show the reason for a proposed match, let the pilot confirm or override it, and leave ambiguous charts unlinked. Treat edition and cycle mismatches explicitly. Use a shared test corpus with correct links, different runway variants, duplicate editions, generic filenames and no-match cases.

**Decision.** Use local matching with optional Amazon Bedrock assistance. For ambiguous cases, let the pilot request a second pass when online. Send only selected metadata and existing candidate IDs through the backend. Keep PDFs and annotations on the device. Validate model output against candidate IDs and require pilot confirmation before saving any link. Verify regional retention settings and compare correct suggestions, wrong suggestions and misses against the local baseline. [Amazon Bedrock data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html)

## Manual chart calibration

**Decision.** Include validated manual calibration for imported charts. A calibration records the document revision, page or frame, coordinate transform, validation result and valid plan-view boundary. Exclude insets, profiles and areas of unknown scale. Bind the result to the file revision and require a fresh validation for an updated chart.

The proposed validation uses well-spaced reference points and at least one independent check point. Reject geometrically weak fits or errors above a chart-type tolerance measured in ground units. The number of reference points and error thresholds are starting design parameters to verify against representative chart families. A failed check keeps the chart readable and shows live telemetry separately. Verify points both inside and outside approved regions, wrong-runway and outlier cases, and replacement by a different edition.

## Verification to plan

- For each agreed laptop browser and operating system, prepare a pack, close the app, disconnect the internet, reopen the flight, switch charts, edit a note, and verify LAN telemetry and recovery. Check browser permission denial and connector fallback where needed.

- Verify both MSFS generations through pairing, pause, stale stream, reconnect and revocation. Check remote telemetry while both ends are online and ensure the local workspace remains usable when the relay drops. Verify a paired laptop can use remote telemetry without signing in, and that removing its pairing ends access. Verify that the relay and its logs receive no plaintext aircraft state, revoked devices cannot receive or decrypt future updates, and reconnect restores authorized sessions. Verify that pairing defaults to LAN only, that Windows can grant remote access during pairing, and that changing that permission later leaves LAN pairing intact.

- Verify whether the hosted browser workspace can keep its data when the connector is enabled. If a separate origin is needed, define an explicit pack and annotation transfer, including a way to check what moved and what is accessible offline.

## Laptop connector tradeoff

Prefer a connector that the existing hosted web origin can reach locally when direct SimBridge pairing fails. This keeps the browser's flight packs and unsynced annotations together. Verify lookup, trust, permission prompts and reconnection with internet disabled in Chrome, Edge, Firefox and Safari before selecting that approach.

If a browser needs a connector-hosted workspace at a separate local origin, its browser storage is separate. The fallback proposal is to offer an explicit offline handoff during connected setup. Copy only the selected, eligible pack and its workspace data, check that the local copy can reopen, and make its readiness visible. Preserve pending edits during transfer or return to the hosted workspace. If the pilot needs access to private PDFs in both workspaces, use local transfer and verify the file identity. Keep hosted and local workspace versions visible if the pilot edits them independently. A one-time copy per flight is approved where needed. Reopen the existing copy on later sessions and refresh it explicitly. Verify the copy and merge unsynced edits on return without requiring a SimPlate account for local use.

## Open architecture decisions

- Verify D1 catalog and sync workloads and model Cloudflare costs at expected load against the A$15/month launch target before credits. Design optional sync sign-in and recovery independently of account-free telemetry pairing. Sync sign-in uses VATSIM Connect or an emailed one-time code. Use a stable internal account ID, let an authenticated user explicitly link a second verified sign-in method, and keep VATSIM identity scopes minimal. Plan production registration, delivery and abuse limits for codes, recovery, and account deletion. Review the proposed iOS sign-in options against App Store Review Guideline 4.8 before release. [VATSIM Connect](https://vatsim.dev/services/connect/) · [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/#login-services)

- Supported OS versions, Windows installer and signing, transport trust, and connector distribution.

- Offer an optional flight-area basemap. Include tile bounds, zoom range, style, glyphs, sprites, attribution and source version in its manifest. OpenFreeMap permits user-initiated downloads within its limits. Evaluate a self-hosted regional extract for larger packs. [OpenFreeMap terms](https://openfreemap.org/tos/)

- Sync conflicts, edition migration, and storage recovery behavior.

## Implementation status at 2027-01-01

The sections above are the agreed design. This list records where the code differs from or has not reached it. Checks were on macOS and the Xcode iOS simulator with synthetic fixtures. No physical device, Windows, browser or deployed service has been tested.

- **iOS.** SwiftUI, PDFKit and PencilKit are in use. The local chart catalog is JSON files in app storage, not SQLite. MapLibre is not integrated. Imported PDFs are kept as copied bytes and excluded from OS backup. Ink is local PencilKit page data, not yet the shared vector annotation format.
- **`SimPlateCore`.** Holds the keyword-subset contract validator, the local PDF matcher and the chart calibration math (affine and projective fits, meter residuals, region gating). The iPad calibration editor exposes the affine fit only. A manual-coordinate preview on iPad (opened from Page options) checks the exact verified PDF snapshot, page and approved polygon before it shows a typed position, and removes the marker outside the region. It uses no live telemetry, and aircraft plotting is not built. Known limitation: per-page undo and redo history resets when the reader switches documents for the preview. Saved ink remains.
- **Windows.** `apps/simbridge` holds the contract library and its tests. There is no host, tray, SimConnect adapter or installer.
- **Web and connector.** Not started.
- **Cloudflare.** `services/cloud` has a health route, a relay Durable Object stub and a D1 migration stub, tested locally in Miniflare. Nothing is deployed and the D1 ids are placeholders.
- **Chart sources.** Only synthetic fixtures (including the [YSSY test set](../tools/fixtures/testdata/yssy/README.md), a public-domain runway diagram and two invented plates for tests only) and user-imported files exist. Airservices charts are not fetched, hosted or bundled by the product ([DR-0009](decisions/DR-0009-australian-chart-acquisition.md)). Five official DAP PDFs are used for local testing under Airservices' written permission. They stay outside Git and are staged only in simulator Files.
