# SimPlate full release: requirements

Follow [AGENTS.md](../../../AGENTS.md). The mandatory [UI and copy rules](../../../docs/UI_AND_COPY_RULES.md) apply to every user-facing requirement and its acceptance criteria.

One specification for the whole Australia-first release (iPhone and iPad, Windows SimBridge, laptop browser app, Cloudflare services). Work packages order the build. They do not reduce scope.

Sources: [PRODUCT.md](../../../PRODUCT.md) (PROD), [PRODUCT_SPEC](../../../docs/PRODUCT_SPEC.md) (SPEC), [ROADMAP](../../../docs/ROADMAP.md), [IMPLEMENTATION_PLAN](../../../docs/IMPLEMENTATION_PLAN.md) (PLAN, with WP1 to WP8), [ARCHITECTURE](../../../docs/ARCHITECTURE.md) (ARCH), [UX_SPEC](../../../docs/UX_SPEC.md) (UX), [TECHNICAL_REVIEW](../../../docs/TECHNICAL_REVIEW.md) (TR, with decisions 1 to 15), [VERIFICATION](../../../docs/VERIFICATION.md) (VER), [HOSTING_AND_OPERATIONS](../../../docs/HOSTING_AND_OPERATIONS.md) (HOST).

Verification case IDs (VC-*, E2E-*) are defined in [docs/ACCEPTANCE_MATRIX.md](../../../docs/ACCEPTANCE_MATRIX.md). A requirement is satisfied only when its linked cases are `passed` on the recorded environment. A fixture or static-inspection result never moves a hardware, browser, credential or provider-dependent case to `passed`.

## Fixed decisions (not reopened here)

- iOS: Swift/SwiftUI. Laptop: React, TypeScript, Vite. Windows: C#/.NET LTS, WPF window, WinForms NotifyIcon tray, isolated read-only SimConnect adapter.
- Cloudflare: Workers Static Assets, Worker API, Durable Objects relay, D1 (to validate), R2, Queues. Amazon Bedrock only for optional PDF match ranking.
- Telemetry is read-only. Pairing and remote telemetry need no SimPlate account. Workspace sync is optional.
- Airservices chart acquisition and delivery are deferred. Private import and permitted sources proceed.

## R1 Contracts and fixtures (WP1)

User story: as an implementer on any platform, I want one set of versioned contracts and fixtures so that three clients and two services agree.

1. The repo SHALL define versioned schemas for telemetry, pairing, catalog, flight, annotation, asset manifest, offline pack manifest, asset permissions and error states. [PLAN WP1, ARCH "Shared contracts"]
2. Every schema SHALL carry an explicit version, and a consumer SHALL reject or degrade on an unknown major version with a defined error state.
3. Asset permissions SHALL be data on each asset or provider: host, offline download, transfer, transform and export, each allow/deny with a source reference. Behavior SHALL be driven by that data. [PLAN intro, TR 1]
4. Shared fixtures SHALL include: a large PDF, a calibrated raster, a multi-inset plate, same-name procedure variants, two editions of one chart, and a labeled matching corpus (correct, runway variants, duplicate editions, generic names, no-match). Each fixture SHALL be synthetic or carry a recorded permission. [PLAN WP1, ARCH "Imported PDF matching"]
5. A contract test suite SHALL validate every fixture and example against its schema and SHALL run in CI. Swift, TypeScript and C# consumers SHALL each pass the same golden cases. [TR decision "Share schemas and fixtures"]
6. Cloudflare dev, staging and production SHALL be separate environments with separate bindings and secrets, and the Cloudflare code SHALL not depend on Windows app code. [PLAN WP1]

Cases: VC-CONTRACT-1..3.

## R2 Platform assumptions and support matrix (WP1)

1. The team SHALL record minimum OS and browser versions, the oldest supported iPad, and the build environments (Windows, Apple, Cloudflare) in a support matrix backed by compatibility evidence.
2. Browser support SHALL cover Chrome, Edge and Firefox on Windows and macOS, and Safari on macOS. Exact minimum versions SHALL be set only from recorded evidence.
3. Early spikes SHALL resolve the main risks and their results SHALL be recorded as decisions: x64 SimConnect connectivity and interop path for MSFS 2020 and 2024, browser LAN access and secure-context behavior with internet disabled, connector path and origin trust, iPad Pencil under live telemetry, relay E2E protocol, D1 load and restore.
4. An unresolved spike SHALL be recorded with the affected platform and next test, and dependent verification SHALL stay `pending`.

Cases: VC-PLAT-1..6.

## R3 Windows SimBridge (WP2)

1. SimBridge SHALL be a per-user tray app with a status/settings window, simulator status (live, paused, stale, disconnected), diagnostics, and a signed-update notice.
2. Tray, SimConnect adapter and chart/file service SHALL be separate responsibilities so that an adapter failure leaves chart access available.
3. The adapter SHALL be read-only toward the simulator.
4. Launch at Windows sign-in SHALL be opt-in, per user, and SHALL never create duplicate instances.
5. Listeners and firewall rules SHALL be bound to intended private local networks only.
6. Private chart folder access SHALL be read-only, limited to folders the user selected, to verified paths, and to authorized devices.
7. When a simulator or permission fault occurs, the UI SHALL give safe retry and permission help.
8. The signed installer SHALL be downloadable from the SimPlate website. Updates SHALL be announced in the tray, installed only on user request, verified for signature before applying, and SHALL not interrupt an active telemetry session until the user chooses to install. Upgrade SHALL preserve pairing and preferences. Interrupted upgrade SHALL recover. Uninstall SHALL be clean.

Cases: VC-WIN-1..9. Sources: PLAN WP2, SPEC "Live simulation", TR 10, ARCH "Windows companion comparison".

## R4 Local pairing and endpoint trust (WP2, WP5, WP6)

1. Pairing SHALL work by QR and by manual entry, with no SimPlate account.
2. Invites SHALL be short-lived and single use. Windows SHALL approve each device. Each device SHALL receive its own revocable credential.
3. The client SHALL verify the bridge's endpoint identity (QR fingerprint for native clients, and a separately verified trust model for browsers). Browser origin checks and rate limits SHALL apply.
4. Revocation SHALL close active sessions, and a revoked device SHALL be unable to read later data.
5. Pairing SHALL default to LAN only. Remote access SHALL be offered per device during Windows approval and SHALL default to off. It SHALL be changeable later without breaking the LAN pairing.
6. The design document SHALL document endpoint trust, revocation, reconnect, lost-device re-pairing, and the hosted-page-compromise trust boundary.
7. Setup SHALL give permission, firewall and reconnect help.

Cases: VC-PAIR-1..7. Sources: TR 4, SPEC "Connection design", UX step 1.

## R5 Telemetry semantics (WP1, WP2)

1. Telemetry SHALL be timestamped snapshots with sequence, session, bridge time and simulator time, at about 5 Hz as a test default.
2. Clients SHALL judge freshness with monotonic receipt time. Test defaults: live under 2 s, stale after 2 s, hidden after 10 s. These SHALL be recorded as indicative until measured.
3. Live, paused, stale and disconnected SHALL be distinct and identical across LAN and relay paths.
4. Clients SHALL request a full snapshot on reconnect and foreground. Trails SHALL reset on slew, teleport and session change. Clients SHALL not extrapolate stale data.
5. Indicative recovery target: 5 s after both endpoints are reachable, until measured.
6. A failure in any network or provider feed SHALL not remove healthy own-aircraft telemetry.

Cases: VC-TEL-1..4, VC-WIN-4.

## R6 Flight workspace, briefing to parking (WP3)

1. A flight SHALL be resumable and SHALL retain route, alternates, procedure and runway choices, notes, pinned charts, open plate, page and viewport.
2. Flights SHALL start from manual airports, SimBrief import, MSFS .PLN import, or a saved pack. .PLN export SHALL be offered where supported.
3. Route provenance and the route, chart and simulator cycles SHALL be shown, and a cycle mismatch SHALL be exposed.
4. The pilot SHALL be able to override procedure and runway.
5. Phases SHALL be switched manually. A phase change SHALL update shortcuts and SHALL leave the open plate in view.
6. A procedure with no linked plate SHALL stay in the chart strip as a named slot with Find and Import actions and keep its original label until the pilot confirms. The slot action reads "Find or import plate".
7. On iPad and laptop, an opened plate SHALL take the larger pane with the map visible and an optional focus switch. iPhone SHALL show one main pane with a Map or Chart control and SHALL restore the open plate's zoom and position.
8. Appearance SHALL follow the system with light and dark overrides, and chart colors SHALL be preserved.
9. Keyboard operation (laptop) and iPad touch target sizes SHALL meet the thresholds recorded in the design.
10. Library search, catalog results, recent charts, pinned charts and flight notes SHALL be reachable from the reader.

Cases: VC-FLIGHT-1..6, E2E-1. Sources: PLAN WP3, UX.

## R7 Catalog and rights model (WP4, WP7)

1. The catalog SHALL model provider, airport, chart family, edition, effective dates, rights, footprint and provenance.
2. Chart families SHALL cover Australian en route, visual, terminal and airport charts (for example VNC, VTC, TAC, ERC, WAC, PCA, as source coverage permits).
3. Each chart SHALL display source and edition in a consistent place.
4. The catalog SHALL be provider-neutral and SHALL allow more regions and providers by adapter.
5. Provider adapters SHALL be separate from core catalog code. No Airservices adapter SHALL be built until the deferred decision is made. Private import SHALL remain fully functional.
6. Asset permissions (R1.3) SHALL gate hosting, offline download, transfer, transformation and export in every client and service.
7. Before each publication, source policy changes (annual or edition) SHALL be checked and recorded.

Cases: VC-CAT-1..4, VC-DATA-1. Sources: PLAN WP4, TR 1, SPEC "Deferred".

## R8 Reader and PDF matching (WP4)

1. The reader SHALL support PDF and georeferenced raster, page navigation, zoom, pan, rotation where appropriate, fit, saved view and viewport restore, with margins and legends reachable.
2. Users SHALL import private PDFs and rasters from device storage and, on Windows, from a selected read-only folder.
3. Local filename and metadata matching SHALL propose a link with its reason. The pilot SHALL confirm or override, and ambiguous charts SHALL stay unlinked. Manual linking SHALL always be available.
4. Optional online Bedrock ranking SHALL send only selected metadata and candidate IDs through the backend, SHALL validate output against candidate IDs, and SHALL require pilot confirmation before a link is saved. PDFs and annotations SHALL never be sent.
5. The local and Bedrock matchers SHALL be compared on the same labeled corpus.
6. Original asset bytes SHALL never be modified.
7. Large PDFs SHALL render within benchmark thresholds set in the design, with live telemetry and Pencil active, on the oldest supported iPad.

Cases: VC-READ-1..4, VC-MATCH-1..3, VC-IOS-1. Sources: PLAN WP4, ARCH "Imported PDF matching".

## R9 Calibration and aircraft overlay (WP4)

1. A calibration SHALL be bound to document revision, page or frame, transform, validation result and valid plan-view polygon.
2. Insets, profiles and unknown-scale areas SHALL be excluded.
3. Manual calibration SHALL use well-spaced reference points (starting at four) and at least one independent check point, with residuals in ground units. Thresholds SHALL be validated per chart class and zoom, and SHALL be set from the 20-page evaluation.
4. A weak fit, failed check or replaced edition SHALL not plot. Chart SHALL stay readable, and a separate telemetry strip SHALL show live data.
5. The aircraft marker SHALL never be drawn outside a valid region.
6. The reader SHALL provide aircraft orientation, follow, north-up, heading-up, track-up and free-pan, a removable trail, and configurable symbol appearance.
7. Calibration status and chart edition SHALL be visible.

Cases: VC-CAL-1..5, E2E-1, E2E-6. Sources: TR 2, ARCH "Manual chart calibration", UX.

## R10 Annotations (WP4, WP6)

1. Annotations SHALL be stored as versioned vector operations (pen, highlighter, shapes, arrows, lines, circles, text labels, pins, eraser) in normalized page coordinates with stable IDs, document hash, crop and rotation.
2. The tools SHALL support undo/redo, colors, widths, named sets and a visibility toggle.
3. Annotations SHALL be pinned to an edition. A new edition SHALL show a notice only. The user SHALL choose to preview, copy or realign.
4. Export SHALL happen only where the asset permissions allow.
5. iOS SHALL use PencilKit for input and the canonical vector form for storage.
6. Annotations SHALL align across devices.

Cases: VC-ANN-1..4, E2E-1, E2E-6. Sources: TR 7, SPEC "Annotate".

## R11 Offline packs (WP5)

1. Packs SHALL have independent readiness for charts and the optional flight-area basemap, shown separately.
2. Assets SHALL be verified by hash, size and edition and then committed. A failed update SHALL keep the previous ready revision.
3. Basemap assets SHALL include styles, glyphs, sprites and attribution, with tile bounds, zoom range and source version in the manifest.
4. Downloads SHALL be explicit, with size estimate, progress, quota and eviction recovery. Readiness SHALL be re-checked at launch.
5. The web app SHALL start offline from a service worker. Chart and note editing SHALL work offline.
6. Readiness SHALL remain accurate after each failure.

Cases: VC-OFF-1..6, VC-DATA-2..4, E2E-2, E2E-3. Sources: PLAN WP5, TR 9.

## R12 Browser local telemetry and connector (WP1, WP5)

1. The browser SHALL prefer direct LAN access to SimBridge. A signed lightweight Windows and macOS connector is the fallback where a browser cannot do this.
2. If the connector needs a separate origin, the pilot SHALL be offered a one-time copy per flight, with readiness shown and offline edits preserved. The copy SHALL reopen later and SHALL be refreshable on demand.
3. Local use SHALL need no account.
4. Behavior SHALL be verified for permission denial, mixed content, interrupted refresh and storage eviction.
5. The connector packaging decision SHALL be independent of the native iOS stack and of the Windows SimConnect adapter.

Cases: VC-WEB-1..8, VC-CON-1..4, E2E-2, E2E-3.

## R13 Remote telemetry relay (WP6)

1. A Cloudflare Durable Object relay SHALL connect SimBridge (outbound) to authorized devices. No router port forwarding.
2. Aircraft payloads SHALL be end-to-end encrypted with an established protocol and a maintained library. The relay SHALL see only routing metadata and ciphertext.
3. Routing metadata and payload SHALL be kept apart from diagnostics. Logs SHALL contain no plaintext aircraft state.
4. Expired invites, repeated attempts, per-device permission, reconnect and revocation SHALL behave as defined in R4. Endpoint binding SHALL be verified.
5. Revocation of remote access SHALL preserve LAN pairing.
6. Protocol selection SHALL follow a compatibility review recorded as a decision.

Cases: VC-RELAY-1..6, E2E-4.

## R14 Local-first ownership and optional sync (WP6)

1. Each client SHALL own its offline replica. SimBridge SHALL not depend on sync.
2. Sync sign-in SHALL use VATSIM Connect or an emailed one-time code, with stable internal account IDs, verified identity linking, recovery and deletion.
3. Annotation operations SHALL sync independently, with tombstones and retry de-duplication. Conflicting runway or procedure choices SHALL use the latest server revision and retain prior values as recoverable history. Restore SHALL create a new revision.
4. Layout and viewport SHALL be per device.
5. Sign-out SHALL keep local data by default. Explicit device-only removal SHALL warn about unsynced work and offer export or cancel.
6. Sync SHALL never upload a retained workspace into a different account without explicit approval.
7. Private PDFs SHALL stay local. When a synced plate has notes and the PDF is missing, the app SHALL show that notes exist and a Locate PDF action. Notes SHALL be restored only after the hash matches. A different file SHALL import separately and leave the synced plate unresolved.
8. An export/import recovery path SHALL exist for eligible user content.

Cases: VC-SYNC-1..8, E2E-5.

## R15 Online providers (WP7)

1. Adapters SHALL exist for basemap (OpenFreeMap), openAIP context, SimBrief, weather, runway and frequency context, and VATSIM and IVAO.
2. Each layer SHALL show attribution. Layers SHALL be switchable.
3. Weather SHALL show source, observation time and staleness, with runway wind components. The last timestamped report SHALL be kept when a feed fails.
4. One network (VATSIM, IVAO or Off) SHALL be shown at a time for traffic and ATC. Stale traffic SHALL be hidden.
5. Provider terms, quotas, offline permission, credentials and display rules SHALL be checked and recorded per provider before it is enabled.
6. Radio and runway context SHALL show provenance and a clear missing-data state.
7. VATSIM production registration and iOS login and account deletion requirements SHALL be confirmed. App Store acceptance of the sign-in options SHALL be reviewed against Guideline 4.8.

Cases: VC-PROV-1..7, E2E-7.

## R16 Catalog operations (WP7)

1. Ingestion SHALL validate metadata, permissions and checksums.
2. Edition publication SHALL be atomic with rollback, and source health SHALL be visible.
3. Allowed-use controls SHALL be enforced at publication.
4. Newer editions SHALL not replace an open annotated plate.

Cases: VC-CAT-2..4, VC-OPS-2.

## R17 Release and distribution (WP8)

1. iOS SHALL be distributed through the App Store. The web app SHALL be deployed over HTTPS with defined cache update behavior. The Windows companion and any connector SHALL be signed, with download integrity checks, help and release notes.
2. Platform limits SHALL be recorded with exact behavior and user remedy.

Cases: VC-REL-1..5.

## R18 Cost and operations (WP8)

1. Combined Cloudflare and Bedrock recurring spend SHALL be tracked in AUD before credits against A$15 per month, with a forecast.
2. An alert SHALL reach the owner when projected spend approaches the target. Services SHALL keep running.
3. Observability SHALL cover catalog, sync and relay, with payload-free diagnostics.
4. Database backup, restore, service recovery and rollback responsibilities SHALL be defined and exercised in staging.
5. Cost model SHALL be re-run against measured usage, covering D1, backups, logs and relay billed duration.

Cases: VC-OPS-1..5.

## R19 Verification discipline (all)

1. Every verification result SHALL record the exact simulator generation, OS, browser or device, build and date.
2. Missing hardware, credentials, signing access or provider agreement SHALL leave the case `pending` with the missing dependency named. Independent work SHALL continue.
3. Each work package handoff SHALL record status, changed entry points, run commands, observed results, open assumptions, and the UIC review evidence (R20.6). The acceptance matrix SHALL be kept current. Each E2E scenario SHALL be traced on its intended surfaces before the release is called complete.
4. Material architecture choices and their evidence SHALL be recorded in `docs/decisions/`.

## R20 UI and copy standard (all surfaces)

Source: [AGENTS.md](../../../AGENTS.md), [docs/UI_AND_COPY_RULES.md](../../../docs/UI_AND_COPY_RULES.md) (UIC). The standard is mandatory on iOS, laptop web, Windows tray, status window and installer, the connector, notifications, emails, public pages and user documentation, and on backend changes that affect displayed text or states.

1. Every user-facing string SHALL be authored for the pilot's task and current state. It SHALL use labels, values and statuses first, and a sentence only for a consequence, required disclosure, unusual constraint or recovery step. No eyebrows, no spec or prompt language, no filler, no promotional copy in errors or settings.
2. State SHALL be reported truthfully and distinctly: paused simulator, stale telemetry (with measured age), disconnected bridge, missing chart files, offline feed. Success wording SHALL appear only after success. Nothing SHALL imply real-world navigation approval.
3. Model output, prompts, raw provider payloads, stack traces and debug logs SHALL never be rendered. Backends SHALL return error codes from the shared `errors` contract, and clients SHALL map each code to an authored message and remedy. Bedrock results SHALL be accepted only as validated candidate IDs, with no model rationale shown, an authored message on failure, a manual-linking path, and a concise disclosure before selected details are sent.
4. Imported filenames, metadata, network data and annotations SHALL be rendered as untrusted text.
5. Visuals SHALL follow UIC: no decorative gradient, glow, glass, ornamental pills or card-wall layouts, one visual system, consistent icons, chart colors preserved, visible focus, sufficient contrast and target size, reduced motion, Dynamic Type where supported, and light/dark with overrides.
6. Each change to a user-facing surface SHALL complete the UIC review (string inventory, rendered review of the affected states and sizes, and recorded evidence) before its task is marked done. If the rendering environment is missing, the render check SHALL stay `pending`.
7. Test fixtures, placeholders and synthetic screenshots SHALL not reach production paths, and any demo SHALL be labeled.

Cases: VC-UI-1..4. Applies to every task that touches a surface (WP2, WP3, WP4, WP5, WP6, WP7, WP8).

## Deferred and out of scope

- Airservices acquisition and delivery (a separate provider decision).
- Any write access to the simulator.
- Chart bytes through the telemetry relay.
