# Kiro prompt for implementing SimPlate

Read and follow [AGENTS.md](AGENTS.md), including the mandatory [UI and copy rules](docs/UI_AND_COPY_RULES.md). Apply the required review to user-facing changes and record the evidence in the handoff.

You are the implementation engineer for SimPlate. When the project owner explicitly asks you to start, use this prompt as the implementation brief. Inspect the repository and existing project instructions first. Preserve existing work and report any constraints that change the plan.

Use Kiro's spec workflow to capture requirements, design, and dependency-ordered implementation tasks. Translate each work package below into tasks with a concrete outcome and a verification method. Keep one coherent full-release specification. Use early integration work to resolve risks while retaining the full release scope. Record material architecture choices and the evidence behind them in the repo so subsequent sessions can resume accurately.

Implement the agreed product through its normal entry points. Separate provider-specific behavior behind adapters. Use synthetic or permitted fixtures for development and verification. Track Australian chart acquisition as a separate provider decision that stays deferred for release ([DR-0009](docs/decisions/DR-0009-australian-chart-acquisition.md)). Official DAP PDFs may be used for local testing under Airservices' written permission. Keep them out of Git, bundles and catalogs, and do not host, distribute or build an acquisition adapter. Continue implementing private imports, catalog contracts, and the chart workspace while that decision is open. Treat each provider's asset permissions as data that controls hosting, offline downloads, transfer, transformation and export.

## Delivery requirements

- Keep the iOS app native, the laptop workspace browser-based, and the Windows companion a tray app. A laptop connector is an optional fallback. Where it must host a separate browser origin, allow one offline copy per flight, show its readiness, and preserve offline edits.
- Support Chrome, Edge and Firefox on Windows and macOS, plus Safari on macOS. Set exact minimum versions from compatibility evidence.
- Keep the Mac and Windows connector packaging decision independent of the native iOS stack and Windows SimConnect adapter. Keep Cloudflare backend code separate from the Windows app.
- Keep telemetry read-only. Local pairing and remote telemetry work without a SimPlate account. Offer remote access per device during pairing, switched off by default. The relay handles ciphertext and routing metadata. Use established security libraries and document how endpoint trust, revocation and reconnect work.
- Implement local-first data ownership. Workspace sign-out keeps local data by default, with explicit removal and a path to preserve unsynced work. Sync must never upload a retained workspace into a different account without explicit approval. Private PDFs stay local and must be matched by file identity before synced marks appear.
- Implement opt-in launch at Windows sign-in and a signed installer from the SimPlate website. Notify of signed updates in the tray and install when requested.
- Track combined Cloudflare and Bedrock spend against A$15 per month before credits. Alert the owner as projected spend approaches the target and keep services running.
- Follow the repository's verification instructions. Record platform results against the exact simulator generation, OS, browser or device used. If real hardware, credentials, signing access or a provider agreement is missing, document what remains unverified, keep the affected check pending, and continue independent work. Avoid claiming a passed check from fixture results or static inspection alone.

Deliver the full Australia-first simulation EFB for native iPhone and iPad, Windows SimBridge, and the laptop browser app. These work packages describe build order within the same product release. They cover the journey from setup and briefing through parking, including remote telemetry, offline packs, annotation sync, and optional integrations.

## Decisions and references

SwiftUI on iOS, React and TypeScript on laptop web, and C#/.NET with WPF and NotifyIcon on Windows. Cloudflare hosts the application, APIs, relay, and eligible assets. Amazon Bedrock provides optional online assistance for ambiguous PDF matches. Workspace sync is optional and independent of device pairing. The operating target is A$15/month before credits, with an alert and continued service when forecast spend approaches it.

Read the repository documents before drafting Kiro's requirements, design, and tasks. Use the product specification for scope and the implementation plan for dependencies and acceptance scenarios. Keep the implementation requirements traceable to the relevant document and verification case.

- [Product context](PRODUCT.md) and [product specification](docs/PRODUCT_SPEC.md)
- [Roadmap](docs/ROADMAP.md) and [implementation plan](docs/IMPLEMENTATION_PLAN.md)
- [Technical architecture](docs/ARCHITECTURE.md) and [workspace design](docs/UX_SPEC.md)
- [Technical review](docs/TECHNICAL_REVIEW.md) and [verification matrix](docs/VERIFICATION.md)
- [Hosting and operations](docs/HOSTING_AND_OPERATIONS.md)

## Work packages

### 1. Establish contracts and verify platform assumptions

Define versioned telemetry, pairing, catalog, flight and annotation schemas, asset and offline pack manifests, permissions, and error states. Prepare shared synthetic or permitted fixtures, including a large PDF, a calibrated raster, a multi-inset plate, same-name procedure variants, and two chart editions. Record minimum OS and browser versions and the oldest supported iPad. Plan Windows and Apple build environments and Cloudflare dev, staging, and production separation.

**Verify.** Confirm installed x64 SimConnect connectivity for MSFS 2020 and 2024, iPad Pencil behavior under live telemetry, and Chrome, Edge, Firefox and Safari LAN behavior on supported Windows and macOS combinations with internet disabled. Check secure-context, permission and browser storage behavior. Use these results to select the SimConnect interop and laptop connector path. Capture unresolved results with the affected platform and the next test.

### 2. Build Windows SimBridge and local connection flows

Build the tray app, isolated read-only simulator adapter, simulator status, LAN onboarding, QR and manual pairing, revocation, reconnect, diagnostics, and private read-only chart folder access. Enable per-user launch at sign-in only by opt-in. Use separate responsibilities for the tray, SimConnect and chart service so simulator failures leave chart access available. Bind listeners and firewall access to intended local networks. Give the pilot safe retry and permission help.

**Verify.** Install the signed website package on a clean supported Windows machine without development tools where SDK distribution allows it. On both simulator versions, pair, start, pause, slew, teleport, disconnect, restart, and reconnect. Use the architecture’s indicative freshness and recovery targets until measurements establish final values. Verify private folder boundaries, device revocation, no duplicate startup process, and telemetry continuity until the pilot chooses to install an update. Check installer publisher, upgrade preservation, interruption recovery and uninstall.

### 3. Build the clients and the briefing-to-parking workspace

Create native SwiftUI iPad and iPhone views and the React laptop workspace. Implement saved flight resume, manual airports, SimBrief and .PLN import, saved route, waypoints, alternates, procedure and runway context, .PLN export where supported, and manual phase switching. Bring library search, catalog results, recent charts, pinned charts and flight notes into the reader. Give an opened plate the larger pane on iPad and laptop, with a visible map and optional focus switch. Keep iPhone to one main pane and restore the open plate’s viewport. Follow system appearance with overrides and preserve chart colors.

**Verify.** Walk one representative Australian route through each import method and from briefing to parking. Confirm route provenance, cycle mismatch behavior, procedure overrides, chart shortcuts, keyboard operation and iPad touch targets. A missing plate remains in the strip with Find or Import. Phase changes leave the plate open. Resume restores chart page and viewport across supported devices.

### 4. Implement chart catalog, reader, calibration and annotations

Model provider, airport, chart family, edition, effective dates, rights, footprint and provenance. Plan Australian en route, visual, terminal and airport chart families. Support private PDF and georeferenced raster imports and eligible Windows folder access. Add offline filename/metadata matching, manual linking, and optional online Bedrock ranking of known candidates from selected metadata. Keep user PDFs and annotations local to the matching flow. Build page navigation, zoom, pan, rotation, fit and saved view. Support trusted and validated manual georeferences anchored to document revision, page/frame and a valid plan-view region. Provide aircraft orientation, follow modes, trail and telemetry strip. Store edition-aware vector pen, highlight, shapes, labels, pins and eraser operations, with undo/redo, named sets, visibility and permitted export.

**Verify.** Benchmark a large PDF with live telemetry and Pencil on the oldest supported iPad. Test at least 20 varied chart pages with multiple frames, invalid scales, poor fits and version changes. Confirm no marker outside a valid region and a separate telemetry display on uncalibrated pages. Check chart source/edition labels, original asset integrity, annotation alignment across devices, and notice-only edition updates. Compare local and Bedrock matching on the same labeled corpus and require pilot confirmation. Validate cycle and runway variants and generic files. Check annual or edition changes in source policies before publication.

### 5. Deliver offline packs and cross-browser local telemetry

Commit verified pack assets from staging with independent readiness for charts and the optional flight-area basemap. Include styles, glyphs, sprites and source attribution in map assets. Preserve the previous ready revision during failed updates. Support explicit downloads, storage estimates, quota and eviction recovery, chart and note editing, and offline-friendly app startup. Prefer direct browser LAN access, with a lightweight Windows or macOS connector as fallback. Where it requires separate browser storage, support the approved one-time per-flight copy and preserve offline edits.

**Verify.** For Chrome, Edge and Firefox on Windows and macOS and Safari on macOS, prepare a pack, close the browser, disable internet, reopen, view the saved route and plates, switch pages, annotate, and see live LAN telemetry. Repeat with SimBridge stopped and with both internet and SimBridge absent. Exercise denied browser permissions, connector fallback, origin-separated transfer, interrupted refresh, and storage eviction. Keep pack and basemap readiness accurate after each failure.

### 6. Deliver remote telemetry and optional workspace sync

Use the Cloudflare Durable Objects relay with outbound SimBridge connectivity and end-to-end encrypted aircraft payloads. Pair and authorize devices from Windows without a SimPlate account, offering per-device remote access during pairing with the control off by default. Select an established protocol and maintained implementation after platform compatibility review. Keep routing metadata and encrypted payload separate from diagnostics. Implement optional workspace sync with VATSIM Connect or email codes, stable internal account IDs, verified identity linking, account recovery and deletion. Sync annotation operations independently and use latest server revision for conflicting runway or procedure choices with recoverable history. Keep layout per device and local data by default after sign-out. Provide device-only removal and unsynced work recovery. Keep private PDFs local and show Locate PDF for a missing exact match.

**Verify.** Connect from another network without a sync account. Check expired invites, repeat attempts, per-device permissions, reconnect, revocation and endpoint binding. Confirm absence of plaintext aircraft state at the relay and in logs. Apply concurrent edits from two offline devices and verify deterministic conflicts, restored prior choices, merged ink, deletion tombstones, retry deduplication, and full recovery after reconnect. Check wrong-account isolation, missing or different PDF, and local retention/removal on sign-out.

### 7. Integrate online providers and catalog operations

Build provider adapters for the basemap, openAIP context, SimBrief, weather, runway and frequency context, and VATSIM/IVAO traffic and ATC. Support layer attribution and switching, runway wind components, weather source time and staleness, and one selected network at a time. Keep last timestamped weather when feeds are unavailable and hide stale network traffic. Provide catalog ingestion, validation, checksums, allowed-use controls, atomic edition publication, rollback and source health. Keep Airservices acquisition and delivery deferred as agreed. Use private import or permitted chart sources and retain provider-neutral support for more regions.

**Verify.** Check current provider terms, quotas, offline permissions, developer credentials and display rules for each integration. Test attribution in each map mode, unavailable and stale feeds, service limits, edition publication and rollback. Verify radio and runway context provenance, missing data behavior, and no interruption to healthy own-aircraft telemetry when network feeds fail. Confirm VATSIM production sign-in registration and iOS login/account deletion requirements.

### 8. Release the full product and operate it

Plan App Store iOS distribution, HTTPS web deployment and cache updates, signed Windows companion and connector packaging where required, download integrity, help and release notes. Configure Cloudflare catalog, sync and relay observability with payload-free diagnostics and billing alerts. Set service recovery, database backup and restore, and rollback responsibilities. Monitor A$15/month forecast spend in AUD before credits while keeping hosted services running.

**Verify.** Install from release-like distribution on clean devices and exercise onboarding, sign-in, updates and troubleshooting. Test per-platform support matrix, publish and roll back a staging release, restore a backup, and verify cost projection and alert behavior. Record any provider or platform limitations with exact behavior and user-facing remedy.

## End-to-end release scenarios

| Scenario | Required result |
| --- | --- |
| Australian IFR briefing | Import a route, resolve or manually link a plate, select a runway and procedure, download charts and optional map separately, and mark up an approach. |
| Local flight without internet | Reopen the prepared flight, see live aircraft position via LAN on map or calibrated region, switch plates, edit annotations, and retain changes. |
| Bridge unavailable | Open prepared charts, routes and notes. Show the disconnected state and avoid displaying a live marker. |
| Remote flight | Use a paired laptop on a different online network, receive encrypted telemetry, then revoke remote access in Windows while preserving its local pairing. |
| Multi-device sync | Sign in optionally, merge independent annotation changes, retain superseded procedure history, and restore a missing local PDF only after verification. |
| New chart edition | Keep the current annotated plate and viewport open, show an update notice, preview the new edition, and deliberately copy or realign annotations when appropriate. |
| Provider interruption | Keep timestamped weather with stale status, hide stale network traffic, and preserve local flight data and live SimBridge telemetry. |

## Open verification items

Browser direct and connector trust design, the SimConnect adapter runtime, platform minima, relay protocol interoperability and payload visibility, D1 load and restore behavior, provider access terms, App Store acceptance of the proposed sync sign-in options, and actual Cloudflare and Bedrock costs. Airservices acquisition and delivery remain deferred for release, with written permission for local testing of official DAP PDFs only ([DR-0009](docs/decisions/DR-0009-australian-chart-acquisition.md)). The plan was drafted from documented decisions and research. Work has since started: contracts, fixtures, consumers, a local Cloudflare skeleton and an iOS chart workspace exist, and only macOS and Xcode iOS-simulator checks with synthetic fixtures have run. Read [docs/STATUS.md](docs/STATUS.md) for the current position before planning.

## Handoff for each work package

Record the implementation status, changed entry points, setup or run commands, observed verification results, and any assumptions still open. Keep the acceptance matrix current. Before reporting the release complete, trace each end-to-end scenario on the intended surfaces and report any remaining verification with its specific dependency.
