# SimPlate roadmap

These are dependencies within the full release. Australian chart delivery from Airservices remains a separate provider decision.

| Sequence | Work | Outcome |
| --- | --- | --- |
| Foundation | Shared contracts and fixtures, platform support, early browser, SimConnect, and reader checks | All three apps can implement against common formats and validate the hardest paths |
| Core flight | Windows companion, client workspace, chart catalog, reader and annotation model | Import and brief an Australian flight, open and mark plates, pair to either MSFS generation |
| Map and offline | Validated calibration, aircraft overlays, offline asset groups, connector fallback | A prepared laptop or iOS workspace stays usable through a network outage |
| Connected product | Encrypted remote telemetry, optional account and sync, provider integrations | Away-from-home live access and recoverable multi-device edits |
| Release operations | Signed distribution, App Store and browser delivery, catalog operations and billing alerts | Pilots can install, fly, update and recover through normal product flows |

See the [implementation plan](IMPLEMENTATION_PLAN.md) for work packages and the [verification matrix](VERIFICATION.md) for release checks.

## Current position (2026-12-31)

Foundation is in progress. Done: contracts and golden files (TypeScript, Swift, C# consumers), synthetic fixtures with a labeled matching corpus, a local Cloudflare Worker skeleton with separate dev, staging and production environments, and a support matrix with every minimum version marked unverified. Open: CI, string-catalog lint, and the platform spikes. No simulator, browser, device or Windows check has run. See [status and next steps](STATUS.md#next-steps) and the [acceptance matrix](ACCEPTANCE_MATRIX.md).
