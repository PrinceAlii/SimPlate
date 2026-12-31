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
| [Support matrix](docs/SUPPORT_MATRIX.md) | Platform and browser minimums, all unverified until tested, and build environments |
| [Decision records](docs/decisions/README.md) | Material architecture choices, evidence and open decisions |

## Status

Foundation work is in progress. Contracts, fixtures, Swift and C# golden-file consumers, and a local Cloudflare skeleton exist and their tests pass on a macOS development machine. No Windows, simulator, browser, device or deployed-service check has run. Those cases are pending in the [acceptance matrix](docs/ACCEPTANCE_MATRIX.md). Next steps are in [docs/STATUS.md](docs/STATUS.md#next-steps).

## Repository layout

| Path | Contents |
| --- | --- |
| `contracts/` | JSON Schemas, golden documents and generated fixtures |
| `packages/contracts-ts/` | TypeScript validator and golden-file tests |
| `tools/fixtures/` | Deterministic fixture and corpus generator |
| `apps/ios/SimPlateCore/` | Swift package with the golden-file consumer |
| `apps/simbridge/` | .NET solution with the golden-file consumer |
| `services/cloud/` | Cloudflare Worker, relay Durable Object stub and D1 migration stub |

## Run the checks

Requires Node 24 and npm, Swift 6.4 with Xcode, and the .NET 10 SDK.

```
npm install
npm test
npm run typecheck
npm run fixtures:check
(cd apps/ios/SimPlateCore && swift test)
(cd apps/simbridge && dotnet test SimPlate.SimBridge.sln)
```

