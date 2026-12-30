# SimPlate product blueprint

SimPlate is an Australia-first, simulation-only electronic flight bag for Microsoft Flight Simulator 2020 and 2024. The plan covers the full journey from briefing and chart preparation to live flight and parking across native iOS, a laptop web app, and Windows SimBridge.

## In scope

- **Native iPhone and iPad app and laptop web app.** Both are flight workspaces. Plan for landscape on iPad, a compact phone layout, and mouse and keyboard workflows on laptops. The full offline workspace and both telemetry modes must work in Chrome, Edge, Firefox, and Safari wherever each is available on Windows and macOS. On iPad and laptop, opening a plate gives it the larger pane. The iOS and web interfaces follow system appearance on first launch, with light and dark overrides. Use SwiftUI for iOS and React for the laptop web app. When resuming a flight with an open plate on iPhone, reopen that plate at its previous zoom and position. Use a compact cockpit workspace on iPad and laptop, with phase, chart, and telemetry controls close to the plate.

- **Flight briefing.** Import SimBrief or MSFS .PLN, enter airports manually, pick runways and procedures, pin charts by flight phase, preview the route, and support .PLN export where applicable. Include weather, winds, frequencies, and optional VATSIM and IVAO layers. Pilots switch flight phases manually. If an imported procedure has no linked plate, show it in the chart strip with an action to find or import a plate. When online feeds stop refreshing, keep the last weather report with its source, timestamp and freshness state, and hide stale network traffic. Show at most one selected network’s traffic and ATC coverage on the map at a time.

- **Charts and maps.** Search and browse Australian charts, display source and edition, open PDF or georeferenced raster charts, and support private imports from device storage or a selected Windows folder. Plan for replaceable basemap and aviation data sources, attribution, chart updates, and additional regions. Match imported PDFs locally using filename and available metadata. Offer optional Amazon Bedrock assistance online for ambiguous matches. The pilot confirms the link or chooses it manually. Pilots can manually calibrate imported charts. Plot the aircraft only within a validated plan-view region tied to the specific file edition and page. When a new edition is available, show an update notice while keeping the open annotated plate in view. The pilot chooses when to open the new edition.

- **Live simulation.** Windows SimBridge reads SimConnect telemetry for both simulator versions. Plan for tray controls, opt-in launch at Windows sign-in as a per-user tray app, pairing and revocation, reconnect and diagnostics, and live, paused, stale, and disconnected states. Chart overlays require a reliable georeference. Other charts keep telemetry in a separate panel. The Windows companion uses C#/.NET, WPF for status and settings, and WinForms NotifyIcon for the tray. Distribute the Windows companion as a signed installer from the SimPlate website. Notify pilots of updates through the tray and install only when the pilot chooses.

- **Laptop live telemetry.** A paired laptop must show live aircraft position on the same network during an internet outage and from another network when online. Remote access works through device pairing alone. A SimPlate account remains optional for workspace sync. Encrypt remote aircraft telemetry end to end between SimBridge and paired devices so the relay cannot read it. SimBridge offers per-device remote access during Windows pairing approval, off by default. The pilot can manage it later from the paired device list. If a browser needs the connector to use a separate local workspace, allow a one-time offline copy per flight with clear readiness and preservation of edits.

- **Annotations and offline packs.** Include pen, highlighter, shapes, labels, pins, erasing, undo and redo, saved views, and edition-aware notes. Plan for offline pack downloads and refreshes, optional account and workspace sync, and permitted exports. On a laptop prepared for offline use, pilots can reopen the full flight workspace, view their saved route and downloaded plates, switch between charts, and create or edit annotations. Live aircraft position remains available when local SimBridge is reachable. Flight packs offer an optional downloadable basemap for the flight area. For competing offline runway or procedure selections, apply the latest synced edit and retain the previous value in flight history. Show chart and basemap readiness separately so pilots can tell what is usable offline. If a synced plate has notes but its private PDF is missing on this device, show that notes exist and offer to locate the original PDF. Restore the notes to the plate after verifying the match. Optional workspace sync offers VATSIM Connect or an emailed one-time code. Verify VATSIM registration and the applicable App Store sign-in requirements. Signing out keeps local flights and annotations by default, with an explicit option to remove them from the current device.

- **Service and operations.** Plan for a provider-neutral catalog, ingestion and edition releases, source rights and provenance, permitted asset delivery, and operations tooling. Local pairing and chart workflows should work without an account. Host core services on Cloudflare and keep Amazon Bedrock for optional PDF matching. Target A$15 per month in recurring launch hosting and inference spend, before credits. Alert the project owner when forecast recurring spending approaches A$15 and keep services running.

- **Planning deliverables.** This brief will anchor the technical architecture and technology decisions, interface design and workflows, and a coverage and verification plan for all three apps. See [Technical architecture](ARCHITECTURE.md) and [Workspace and interface design](UX_SPEC.md).

## Product requirements by workflow

| Workflow | Required behavior |
| --- | --- |
| Set up | Pair by QR or manual setup. Show permission, firewall and reconnect help. Approve remote access in Windows per device, with the control off by default. Keep catalog preparation usable with the bridge stopped. |
| Brief | Resume a recent flight or start from a route, airport or pack. Retain route, alternates, procedure choices, notes and pinned plates. Provide manual procedure selection and expose cycle mismatches. Update shortcuts when the pilot changes phase. |
| Browse charts | Search by ICAO, airport, name, region or type. Cover Australian visual, terminal, en route and airport procedure chart families, including VNC, VTC, TAC, ERC, WAC and PCA as source coverage permits. Show source and edition and retain the pilot’s selected edition. |
| Read a plate | Navigate pages, pan, zoom, rotate where appropriate, fit the page and restore the viewport. Keep margins and legends reachable. Show the calibrated extent and keep live instruments available separately where no chart position can be shown. |
| Follow the sim | Show position, altitude, heading, track, groundspeed and vertical speed where available. Offer follow, north-up, heading-up, track-up and free-pan, plus a removable aircraft trail and configurable symbol appearance. Distinguish live, paused, stale and disconnected data. |
| Annotate | Support pen, highlighter, text, arrows, lines, circles, pins and eraser, with undo and redo, colors, width, named sets and a visibility toggle. Keep source files intact. Export annotations or eligible chart composites where the source allows it. |
| Prepare offline | Select chart packs and optionally download a flight-area basemap. Show edition, size, progress, refresh and readiness per asset group. Preserve explicitly retained assets where the platform allows it and detect browser eviction on reopen. |
| Connect services | Offer decoded weather, runway wind components and frequencies with source and freshness. Keep OpenFreeMap and openAIP attribution visible when their layers are used. Offer VATSIM, IVAO or Off for traffic and ATC. |
| Publish updates | Validate catalog metadata, permitted assets and checksums, then publish an atomic edition manifest. Retain a rollback path and show newer editions without replacing an open annotated plate. |

## Proposed connection design

SimBridge exposes the same versioned telemetry contract over two paths. The local path connects the prepared browser workspace to SimBridge over the LAN. Browser-only pairing is preferred, and a lightweight Windows or macOS connector is allowed as a fallback where necessary. The remote path uses an opt-in relay reached by an outbound connection from SimBridge. The user enables remote access and authorizes each device from SimBridge. Both paths use revocable pairing and show the same live, paused, stale, and disconnected states. Cloudflare routes encrypted payloads. The pairing design must establish endpoint identity independently of relay routing.

| Flight scenario | Expected behavior |
| --- | --- |
| Laptop and Windows PC on the same Wi-Fi, internet out | A previously paired and prepared laptop opens the workspace, reads downloaded charts, edits notes, and gets live aircraft updates directly. |
| Laptop on another network, both devices online | The paired laptop receives live aircraft updates through the enabled relay. |
| Neither path reachable | The workspace shows the connection state and keeps available charts and notes usable. |

A local WebSocket from a public HTTPS page is subject to browser permission and mixed-content rules. A bridge-hosted web app on a separate PC also needs a trusted HTTPS strategy to support service-worker offline behavior. Verify the chosen path on every supported desktop browser. [Chrome Local Network Access](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access) · [Service workers](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)

## Open questions

- Validate direct and connector-assisted local transport on the full browser matrix with internet access disabled. Choose the fallback mechanism once its browser setup and storage behavior are verified.

- Verify bridge transport and the SimConnect adapter runtime, define the remaining sync contracts, and verify projected costs against the A$15 monthly target using the launch scenarios in the [hosting cost comparison](HOSTING_AND_OPERATIONS.md).

- Verify VATSIM and IVAO data availability and terms for traffic and ATC display. Keep each provider’s attribution and operating limits with its adapter.

## Deferred

- **Airservices delivery.** Revisit source terms and automated delivery when selecting the Australian chart acquisition path. Plan provider-neutral chart handling now and include a manual PDF import path for files users can obtain and use. Record source and edition for those files, and keep acquisition and distribution constraints at the provider level.

[Full implementation plan](IMPLEMENTATION_PLAN.md)
