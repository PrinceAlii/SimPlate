# SimPlate

An Australia-first flight-simulation electronic flight bag for Microsoft Flight Simulator 2020 and 2024. The product includes native iOS, a laptop web app, and a Windows companion.

All contributors and agents must follow [AGENTS.md](AGENTS.md), including the [UI and copy rules](docs/UI_AND_COPY_RULES.md).

| Document | Purpose |
| --- | --- |
| [Product context](PRODUCT.md) | Impeccable product context |
| [Product specification](docs/PRODUCT_SPEC.md) | Scope, capabilities, decisions and deferred items |
| [Roadmap](docs/ROADMAP.md) | Work order for the full release |
| [Implementation plan](docs/IMPLEMENTATION_PLAN.md) | Dependencies, work packages and acceptance scenarios |
| [Kiro prompt](KIRO_IMPLEMENTATION_PROMPT.md) | Standalone implementation instructions to give Kiro |
| [Architecture](docs/ARCHITECTURE.md) | Stack, data flow, pairing, storage, calibration and open checks |
| [Workspace design](docs/UX_SPEC.md) | Device layouts and pilot workflows |
| [Technical review](docs/TECHNICAL_REVIEW.md) | Alternatives, risks and responses |
| [Verification matrix](docs/VERIFICATION.md) | Platform and end-to-end checks |
| [Hosting and operations](docs/HOSTING_AND_OPERATIONS.md) | Cloudflare, Bedrock and recurring cost assumptions |
| [UI and copy rules](docs/UI_AND_COPY_RULES.md) | Required standard for every user-facing surface |
| [Kiro spec](.kiro/specs/simplate-release/requirements.md) | Requirements, [design](.kiro/specs/simplate-release/design.md) and [tasks](.kiro/specs/simplate-release/tasks.md) for the full release |
| [Status and next steps](docs/STATUS.md) | Work package status, ordered next steps and handoff log |
| [Acceptance matrix](docs/ACCEPTANCE_MATRIX.md) | Every verification case with environment and status |
| [Support matrix](docs/SUPPORT_MATRIX.md) | Platform and browser minimums, unverified until tested, and build environments |
| [Decision records](docs/decisions/README.md) | Material architecture choices, evidence and open decisions |

## Status

Foundation work is in progress and no release exists. Contracts, fixtures, Swift and C# golden-file consumers, and a local Cloudflare skeleton exist and their tests pass on a macOS development machine. The iOS app target (iPhone and iPad) imports private PDFs, restores page and zoom, keeps local ink, links a chart to a procedure, calibrates one page by hand, and previews a manually entered coordinate against the calibrated region on iPad. `SimPlateCore` holds the Swift contract validator, local chart matcher and calibration math. The app checks ran in the Xcode iOS simulator with synthetic fixtures only, and the `SimPlateCore` tests ran on macOS. No physical iPhone or iPad, Windows, MSFS, browser or deployed-service check has run, and no iOS minimum is tested. Those cases are pending in the [acceptance matrix](docs/ACCEPTANCE_MATRIX.md). The laptop web app, the SimBridge host and the tray app, remote telemetry and sync are not started.

Australian chart acquisition is deferred. Airservices conditions allow unaltered personal, non-commercial viewing only, and SimPlate has no permission or licence to store, host or deliver its charts ([DR-0009](docs/decisions/DR-0009-australian-chart-acquisition.md)). Airservices has granted written permission to use its official DAP PDFs for local testing only. Five of them are staged outside Git for simulator testing, and one, the aerodrome chart, has been imported in the iPad simulator. Matching, calibration and evaluation on official charts have not run. The permission does not cover distribution, hosting, bundling, redistribution, an acquisition adapter or commercial use. The [YSSY test set](tools/fixtures/testdata/yssy/README.md) is synthetic test material and does not change that. Next steps are in [docs/STATUS.md](docs/STATUS.md#next-steps).

## Repository layout

| Path | Contents |
| --- | --- |
| `contracts/` | JSON Schemas, golden documents, generated fixtures and shared calibration test vectors |
| `packages/contracts-ts/` | TypeScript validator and golden-file tests |
| `packages/domain-ts/` | Authored error and telemetry strings and copy lint |
| `tools/fixtures/` | Deterministic fixture and corpus generator |
| `apps/ios/SimPlate/` | SwiftUI iPhone and iPad app (Xcode project, local package dependency on `SimPlateCore`) |
| `apps/ios/SimPlateCore/` | Swift package: golden-file consumer, local chart matcher, chart calibration |
| `apps/simbridge/` | .NET solution with the golden-file consumer. No host, tray or SimConnect adapter yet |
| `services/cloud/` | Cloudflare Worker, relay Durable Object stub and D1 migration stub |

## Run the checks

Requires Node 24 and npm, Swift 6.4 with Xcode, and the .NET 10 SDK.

```
npm ci
npm run lint
npm run typecheck
npm test
npm run fixtures:generate   # writes the git-ignored large PDF that fixtures:check needs
npm run fixtures:check
swift format lint --strict --recursive apps/ios
(cd apps/ios/SimPlateCore && swift test)
(cd apps/simbridge && dotnet format SimPlate.SimBridge.sln --verify-no-changes && dotnet test SimPlate.SimBridge.sln --blame-hang --blame-hang-timeout 2m --blame-hang-dump-type none)
```

`.github/workflows/ci.yml` runs the same commands on a clean checkout.

The .NET tests open real sockets. `--blame-hang-timeout 2m` makes a test that hangs stop the run and name itself, instead of blocking it. Each network wait in the tests also has its own limit. A test that starts `SimPlate.Host` must stop it, and must not leave the process running: `HostProcessTests` shows how, and `pgrep -fl SimPlate.Host.dll` should print nothing after a run.

