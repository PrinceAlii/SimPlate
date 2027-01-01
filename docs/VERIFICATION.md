# SimPlate verification matrix

Record the build and environment, expected result, observed result, status and evidence for each case. Case IDs, environments and current status live in the [acceptance matrix](ACCEPTANCE_MATRIX.md). Only contract, fixture and local cloud-skeleton cases have passed, on a macOS development machine. Xcode iOS-simulator runs of the iOS app with synthetic fixtures are recorded in the [status handoff log](STATUS.md#handoff-log) and close no case that names a device. Runtime scenarios on physical devices, browsers, Windows with MSFS and deployed services are pending.

| Area | Environment and check |
| --- | --- |
| Windows | Clean supported x64 Windows with MSFS 2020 and 2024 separately. Verify signed install, tray startup, pairing, pause, reconnect, simulator restart, chart access after adapter failure, upgrade and uninstall. |
| iOS | Smallest supported iPhone and oldest supported iPad plus representative current devices. Verify setup, plate resume, large PDF, Pencil with live telemetry, accessible interaction, annotations and downloaded assets. |
| Web | Chrome, Edge and Firefox on Windows and macOS and Safari on macOS. Verify keyboard use, storage readiness, direct and connector paths, permission denial, reconnect, quotas and eviction. |
| Offline | Test internet unavailable with SimBridge reachable, SimBridge stopped while online, and both unavailable. Reopen the prepared app, switch plates, view the route, and edit notes. Verify only reachable telemetry appears live. |
| Connector | If a browser needs a separate origin, copy the eligible flight once, reopen it later, edit offline and preserve edits on return. Verify missing private assets and retry behavior. |
| Calibration | Run at least 20 varied pages. Include insets, profile views, poor fits, out-of-region positions and replacement editions. Verify suppressed position in unsupported regions and telemetry strip availability. |
| Data integrity | Test interrupted pack update, missing files, independent chart and basemap readiness, equivalent PDF match, annotation edition pinning and deliberate migration. |
| Remote relay | Pair from the normal setup flow, connect from another network, verify expiry, approval, reconnect and revocation. Confirm ciphertext at the relay and no plaintext aircraft state in logs. |
| Sync | Verify email and VATSIM paths as available, unrelated account isolation, competing offline edits, revision history, annotation merge, retries, local sign-out and optional removal. |
| Providers | Verify permissions and source attribution, unavailable feeds, cycle mismatch, stale weather and hidden stale traffic, and permitted exports. |
| Operations | Restore data in staging, exercise deployment rollback and verify the A$15 forecast alert while hosted services keep running. |

The [implementation plan](IMPLEMENTATION_PLAN.md) defines verification outcomes for each work package.
