# SimPlate for iOS

Open `SimPlate.xcodeproj` in Xcode or build the `SimPlate` scheme with `xcodebuild`.
The app is a native SwiftUI target for iPhone and iPad. Imported PDFs are copied to
app-managed storage, excluded from OS backup, and remain local to the device.

## Current scope

- Private PDF import from Files, reader with saved page and zoom, and local PencilKit ink.
- iPad plate-first workspace with collapsible details and chart shortcuts. iPhone library and reader.
- Chart-to-procedure links entered by the pilot.
- Manual calibration of one page on iPad with an affine fit. Aircraft plotting is not built.
- Manual-coordinate preview on iPad, opened from Page options. It checks the exact verified PDF snapshot, the page and the approved polygon before it shows a typed position, and removes the marker with authored feedback outside the region. It uses no live telemetry. Known limitation: per-page undo and redo history resets when the reader switches documents for the preview. Saved ink remains.
- Domain logic lives in the local package `../SimPlateCore` (contract validator, local matcher, calibration math).

No flight, phase, map or telemetry workspace exists yet. The iOS 17.0 deployment target is provisional.
Every check so far ran in the Xcode iOS simulator with synthetic fixtures (49 Swift tests and the iPad Pro M5, iPadOS 27.2 landscape preview check, verified by the parent). No physical iPhone or iPad
has been tested. Current status and handoffs are in [docs/STATUS.md](../../../docs/STATUS.md).

## Official chart test files

Airservices granted SimPlate written permission to use official DAP PDFs for local testing. Five are staged in the simulator's Files app and are not in Git, the app bundle or any catalog. The permission covers local testing only, not distribution, hosting, bundling, redistribution, an acquisition adapter or commercial use. The parent imported `SSYAD01-187_26NOV2026.pdf` through Files in the iPad Pro 11-inch (M5) simulator, iPadOS 27.2. The reader showed page 1 of 1, and the stored bytes matched the source SHA-256. The other four are staged and not imported. Official matching, calibration and the 20-page evaluation have not run. Provenance and scope are in [DR-0009](../../../docs/decisions/DR-0009-australian-chart-acquisition.md).
