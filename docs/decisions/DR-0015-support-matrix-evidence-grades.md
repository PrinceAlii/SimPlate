# DR-0015 Support matrix evidence grades
Status: accepted (2026-12-31)
## Context
R2.1 and R2.2 require minimum OS and browser versions, the oldest supported iPad and the build environments to be recorded "backed by compatibility evidence", and exact browser minimums only from recorded evidence. Vendor documentation is plentiful and often contradicts itself or lags behind releases. No device, Windows machine or Edge or Firefox install exists for this project, so no minimum has been tested.
## Options
1. Record each minimum from the vendor's published requirements.
2. Record a minimum only when SimPlate has a recorded test run on it. Keep vendor documentation in its own column as context. Mark every other minimum `unverified` with the case that would test it.
3. Leave minimums out until the spikes finish.
## Evidence
Vendor sources fetched on 2026-12-31 disagree on the Windows floor. MSFS 2020 lists Windows 10 version 1909 and MSFS 2024 lists Windows 10 with the latest update. Windows 10 Home and Pro support ended 2025-10-14. The .NET 10 supported-OS page lists Windows 10 only for enterprise and IoT builds. Visual Studio 2026 and Wrangler list Windows 11 only. On the Apple side, the iPadOS 27 page text pairs generation numbers with chip qualifiers that do not agree. A vendor-derived minimum would therefore pick a side without a test. See `docs/SUPPORT_MATRIX.md` section 6.
## Decision
Option 2.
- A minimum is `unverified` or `tested`. `tested` needs a recorded case run with environment and date in `docs/ACCEPTANCE_MATRIX.md`.
- Vendor documentation, secondary reports and the build-environment observations from the dev Mac are never test evidence for a device, browser or Windows version. Each is labeled by kind and dated.
- Every `unverified` row names its next test and what that test needs.
- Simulator runs and fixture or static results do not move a device or browser row to `tested`.
## Change trigger
A case in VC-PLAT-8 to VC-PLAT-11, VC-IOS-1 or VC-PLAT-1 to VC-PLAT-5 produces a recorded run. The row it covers then moves to `tested` and records the floor it was run on. The owner may also decide a floor, such as Windows 10 22H2, before any test (open item O-1). That decision gets its own record.
