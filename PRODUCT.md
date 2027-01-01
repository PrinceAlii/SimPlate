# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Stack

Native SwiftUI for iPhone and iPad, React and TypeScript for laptop browsers, and C#/.NET with WPF and NotifyIcon for Windows. Cloudflare hosts core services. Amazon Bedrock assists with ambiguous chart matches when requested.

## Users

Home Microsoft Flight Simulator 2020 and 2024 pilots flying IFR and VFR, including pilots who use online flight networks. They prepare and follow a simulated flight with a phone, tablet, or laptop beside the Windows simulator PC.

## Product Purpose

SimPlate keeps the route, relevant plates, annotations, and simulated aircraft position within reach from briefing to parking. A pilot can prepare the complete workspace before a flight and reopen it during an internet outage.

## Positioning

The flight workspace ties chart versions and pilot notes to a specific trip. Aircraft position appears on a plate only within a validated chart region. SimBridge supplies live simulator data independently of chart, account, and sync services.

## Operating Context

- Australia is the first region. The chart system supports additional providers and private files.
- Pilots can brief without running the simulator, use a prepared pack without internet, and pair locally without a sync account.
- Native iPad and iPhone, laptop browser, and Windows tray workflows adapt to their devices.
- The product is for simulation and education only.

## Capabilities and Constraints

- Manual flight phases, native markup on iOS, edition-aware notes, and separately verified chart and basemap downloads.
- At-home and remote live telemetry with optional per-device remote pairing and encrypted relay payloads.
- Compact cockpit workspace on iPad and laptop. Opening a plate gives it the larger pane. On iPhone, resuming an open plate restores zoom and position.
- Source and edition stay visible. Keep original chart colors when the app theme changes.
- Airservices acquisition and delivery remain deferred. Its conditions allow unaltered personal, non-commercial viewing only, and SimPlate has no permission to store, host or deliver its charts. Airservices' written permission covers local testing only ([DR-0009](docs/decisions/DR-0009-australian-chart-acquisition.md)). The product supports private import and provider-neutral delivery for permitted assets.

## Evidence on Hand

The [product specification](docs/PRODUCT_SPEC.md), [architecture](docs/ARCHITECTURE.md), and [workspace design](docs/UX_SPEC.md) record the agreed product. No release exists. A development iOS app opens private PDFs in the Xcode simulator, with synthetic fixtures. Foundation code and tests are in place. No physical device, Windows, MSFS, browser or deployed-service check has run. See [status](docs/STATUS.md).

## Product Principles

- Start from the pilot's flight and keep the relevant plate easy to reach.
- Keep briefing and annotations usable when simulator or internet connectivity changes.
- Show position, freshness, and source status plainly.
- Keep private chart files under the pilot's control.
