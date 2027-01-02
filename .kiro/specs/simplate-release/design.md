# SimPlate full release: design

Follow [AGENTS.md](../../../AGENTS.md) and the mandatory [UI and copy rules](../../../docs/UI_AND_COPY_RULES.md) when designing screens, writing strings, and mapping service responses to UI states.

Implements [requirements.md](requirements.md). The detailed rationale stays in [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md), [docs/TECHNICAL_REVIEW.md](../../../docs/TECHNICAL_REVIEW.md) and [docs/UX_SPEC.md](../../../docs/UX_SPEC.md). This file records how the repository is organized, the module boundaries, and which choices are open.

## 1. Repository layout

```
contracts/                 Source of truth for all wire and storage formats
  schemas/                 JSON Schema 2020-12, one file per contract, versioned
  fixtures/                Synthetic or permitted files + fixtures.manifest.json (origin, permission)
  golden/                  Valid and invalid example documents per schema (shared by all languages)
  openapi/                 HTTP API description for the Worker
packages/
  contracts-ts/            Generated types + validators (Ajv). Runs the golden suite
  domain-ts/               Coordinate, calibration, annotation, edition, freshness, sync rules (pure TS)
apps/
  web/                     React + TS + Vite laptop workspace, service worker, IndexedDB
  ios/                     SwiftUI app (iPhone, iPad). Swift package SimPlateCore for domain + contracts
  simbridge/               .NET solution: Tray, Ui, Core, Adapter.SimConnect, FileService, Installer
  connector/               Laptop connector (Windows and macOS). Packaging decided in DR-0004
services/
  cloud/                   Cloudflare Worker API, Durable Object relay, ingestion Queue consumers, D1 migrations
  providers/               Provider adapters (OpenFreeMap, openAIP, weather, VATSIM, IVAO, SimBrief) behind one interface
tools/                     Fixture generators, corpus labeler, cost model, verification-record helpers
docs/decisions/            Decision records DR-nnnn (context, options, evidence, decision, change trigger)
docs/ACCEPTANCE_MATRIX.md  Case IDs, environment, status, evidence link
docs/STATUS.md             Per work package handoff
```

Present at 2027-01-01: `contracts/` (schemas, golden, fixtures, testdata), `packages/contracts-ts`, `packages/domain-ts` (strings and copy lint only), `apps/ios` (the `SimPlate` app and `SimPlateCore`), `apps/simbridge` (contract and message libraries and tests only), `services/cloud` and `tools/fixtures`. The other entries are planned and not yet created, including `apps/web`, `apps/connector`, `services/providers`, `contracts/openapi`, `docs/providers/` and `docs/reviews/`.

Rules: Cloudflare code imports nothing from `apps/simbridge`. Providers are reached through `services/providers` interfaces only. Clients depend on `contracts/` and never on each other.

## 2. Contracts (WP1)

Each contract has a `schemaVersion` (`major.minor`). Consumers accept the same major, ignore unknown optional fields, and return the error state `unsupported_schema_version` for an unknown major.

| Contract | Key content |
| --- | --- |
| `telemetry` | `session`, `seq`, `bridgeTime`, `simTime`, position, altitude, heading, track, groundspeed, vertical speed, `state` (live, paused, stale, disconnected), `event` (slew, teleport, session_change). Freshness is computed client side from monotonic receipt time. |
| `pairing` | Invite (expiry, single use, nonce, bridge fingerprint), approval, device credential, remote-access flag (default false), revocation. |
| `catalog` | Provider, airport, chart family, chart, edition (effective from and to), footprint, provenance, `rights`. |
| `rights` | Per asset or provider: `host`, `offlineDownload`, `transfer`, `transform`, `export`, each `allow` or `deny`, plus `sourceRef` and `reviewedOn`. Default is deny. |
| `flight` | Route (provenance, cycles), alternates, runway and procedure choices as revisioned values with history, phase, pins, notes, open plate and per-device viewport. |
| `annotation` | Operation log: `op` id, `chartAssetHash`, `edition`, page/frame, normalized coordinates, crop, rotation, kind, style, tombstone, set, `deviceId`, `clientOpId` for deduplication. |
| `assetManifest`, `packManifest` | Asset groups (`charts`, `basemap`) with hash, size, edition, calibration, tile bounds and zoom range, styles, glyphs, sprites, attribution, source version. Each group has its own state. |
| `calibration` | Asset revision, page/frame, transform, reference points, check points, residuals, validity polygon, validation result, class. |
| `errors` | Closed set of error codes with user-facing remedy key, shared by clients and services. |

Tests: `contracts/golden/<schema>/{valid,invalid}/*.json`. TS (Ajv), Swift (`SimPlateCore` tests decoding the same files) and C# (xUnit) each run them. A schema change without a golden update fails CI.

## 3. Windows SimBridge (WP2)

Processes:

- `SimPlate.Tray` (user session): NotifyIcon, WPF status/settings window, update notice, pairing approval.
- `SimPlate.Core` host (ASP.NET Core, Kestrel): pairing, telemetry fan-out, relay uplink, diagnostics.
- `SimPlate.FileService`: read-only chart folder serving. It has its own failure domain and is not affected by adapter faults.
- `SimPlate.Adapter.SimConnect`: separate process. It speaks a small local protocol (named pipe) to Core, and Core never links SimConnect. The runtime (native x64 interop or a .NET Framework helper) is decided in DR-0001 after the WP1 spike.

Core restarts the adapter on exit with backoff. When the adapter is down, telemetry state is `disconnected`, and FileService and pairing keep working.

Network binding: listeners bind to the selected private interfaces only. The installer adds a firewall rule limited to the Private profile and the app binary. Tray shows rule status and help when it is blocked.

Trust (LAN): native clients pin the bridge certificate fingerprint carried in the QR code. Browser trust is the open point in DR-0002 (see §6).

Startup: opt-in sets a per-user Run entry or Task Scheduler logon task (DR-0005). A named mutex prevents duplicate instances.

Install and update: signed installer (MSIX or WiX/MSI, DR-0005) from the website. Update manifest is signed. The updater verifies the signature and publisher before applying. It runs only after the pilot clicks Install, and the tray shows pending status during a session.

## 4. Clients

Shared concept, separate code. Both implement the same state machines from `domain-ts` / `SimPlateCore`, validated by shared golden vectors for calibration, annotation transforms, freshness, and sync reduction.

**Workspace state.** Flight store (SQLite on iOS, IndexedDB on web), asset store (app files / Cache Storage + OPFS or IndexedDB, chosen in the WP5 spike), op log, per-device layout. Readiness is computed from the store on launch, never cached as a flag.

**Reader.** iOS: PDFKit + PencilKit capture to the canonical vector form. Web: PDF.js + pointer events + canvas overlay. Both draw ink in normalized page coordinates from the op log. Telemetry overlay is drawn only when `calibration.validity` contains the transformed point for the current document hash and page/frame.

**Layout.** iPad landscape: header, phase strip, primary pane (plate larger when open), map beside it, chart strip. iPhone: one pane with Map/Chart switch. Laptop: resizable panes, keyboard navigation, focus mode. Design tokens are shared. Chart colors are never themed.

**Telemetry transport abstraction.** `TelemetrySource` has `lan` and `relay` implementations that deliver the same contract. The UI reads one state.

## 5. Cloudflare services (WP6, WP7, WP8)

- Worker routes: catalog, pairing rendezvous, sync, Bedrock match, ingestion admin. OpenAPI in `contracts/openapi`.
- Durable Object `PairRelay`: one per pair. It forwards ciphertext frames and stores no payload. Its logs carry only pair id hash, byte counts, and timings.
- D1: catalog, accounts, sync revisions. Query patterns, load and restore are validated in WP6 and WP8 (DR-0008). Fallback is Postgres via Hyperdrive.
- R2: permitted assets only, gated by `rights`. Chart bytes never go through the relay.
- Publication: build a manifest in staging, validate (schema, hashes, rights), then flip one pointer row. Rollback flips back.
- Environments: `dev`, `staging`, `production` as separate Wrangler environments with separate D1, R2, DO namespaces and secrets.
- Cost monitor: scheduled Worker reads Cloudflare billing/usage and AWS Cost Explorer/Bedrock usage, converts to AUD, projects month end, and alerts the owner at a configurable fraction of A$15. It never disables services.

## 6. Open decisions and how each gets resolved

| ID | Question | Candidates | Resolved by |
| --- | --- | --- | --- |
| DR-0001 | SimConnect runtime | Native x64 interop in adapter process, .NET Framework helper with managed wrapper | VC-PLAT-1/2 on installed MSFS 2020 and 2024 |
| DR-0002 | Browser local trust | Direct `wss://` to bridge with a trusted cert, loopback connector, `ws://` where the browser allows | VC-PLAT-3..5 on the browser matrix, internet disabled |
| DR-0003 | Relay E2E protocol | Noise (IK/XX), libsodium sealed box + ratchet, MLS | Library maintenance, Swift/TS/C# availability, interop test (VC-PLAT-6) |
| DR-0004 | Connector packaging | Signed Windows helper + macOS helper, one cross-platform runtime | After DR-0002 |
| DR-0005 | Windows installer and startup | MSIX, WiX MSI, Velopack-like updater | VC-WIN-8 |
| DR-0006 | Web asset storage | OPFS, IndexedDB blobs, Cache Storage | Quota/eviction spike per browser |
| DR-0007 | Oldest iPad and OS minimum | Set from the device available for the benchmark | VC-IOS-1 |
| DR-0008 | D1 vs Postgres | D1, Hyperdrive + Postgres | Load and restore test |
| DR-0009 | Australian chart acquisition | Deferred, not in scope | Owner |

Each record states the evidence and what would change the decision.

## 7. Security notes

- Secrets in Wrangler secrets and OS credential stores, never in the repo.
- Parameterized queries only. Validate at every HTTP and WebSocket boundary with the contract schemas.
- Relay credentials are per device. Revocation deletes the credential at the relay and in the bridge, and closes sockets.
- Hosted-page compromise is a separate trust boundary: the page holds device keys. The design records that and uses strict CSP, no third-party scripts in the workspace, and subresource integrity where scripts are external.

## 8. UI and copy implementation

Applies [UI_AND_COPY_RULES.md](../../../docs/UI_AND_COPY_RULES.md) (R20).

- **Authored strings only.** The `errors` contract carries a code and a remedy key, never text. Each client holds a string catalog (`Localizable.xcstrings` on iOS, a typed message map on web, resx on Windows) keyed by those codes and by state names. A missing key fails a unit test, and there is no fallback that prints a server message.
- **State copy comes from measurements.** Telemetry labels are built from the state and measured age ("Aircraft position is 8 seconds old"), never from a fixed string for "stale".
- **Bedrock.** The matching endpoint returns `{candidateId, rank}` only. Anything else is dropped. The client shows existing chart and procedure data, a short disclosure before the first send, and an authored failure message with Link manually.
- **Untrusted content.** Filenames, annotation text, network callsigns and provider fields render through text-only components. No HTML or Markdown interpretation.
- **String lint.** A test scans catalogs and rendered DOM/accessibility trees for banned patterns: exclamation marks in routine feedback, uppercase tracked eyebrow styles, task or requirement IDs, and "AI-powered" style claims. It flags and does not replace the rendered review.
- **Layout.** Workspace layouts follow UX_SPEC. Chips appear only as filters, selections or state. Chart colors are rendered in an unthemed layer.
- **Review artifacts.** Rendered screenshots (permitted or labeled synthetic fixtures) go to `docs/reviews/<wp>-<surface>/` with a short record: states inspected, sizes, appearance, platform, issues fixed, items pending.

## 9. Verification approach

Each requirement maps to cases in `docs/ACCEPTANCE_MATRIX.md`. A case has: environment (exact device, OS, browser, simulator build), steps, expected result, observed result, status (`pending`, `passed`, `failed`, `blocked`), evidence. Automated cases (schemas, domain logic, Worker routes, relay unit tests) can pass on any machine. Cases needing MSFS, Windows, physical iPad, other browsers, signing or provider accounts stay `pending` until run there.
