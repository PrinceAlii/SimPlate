# WP3 iOS rendered review

Review under the [UI and copy rules](../../UI_AND_COPY_RULES.md) of the iOS flight workspace: flight list and resume, manual airports, header and phase strip, chart strip with the missing-plate slot, procedure and runway choices with history, notes, appearance override, and the vector markup that replaced PencilKit capture. Tasks 3.4, 3.5 and the iOS part of 4.11. The web equivalent is [wp3-web](../wp3-web/README.md). Synthetic fixtures only. No official chart was opened.

## Environments

Xcode 27.3, iOS Simulator runtime 27.2 (24B8117), debug build, 2027-01-02. Two simulators were created for this review and deleted afterward. No physical device was used.

| Configuration | Device | Appearance | Text size | Orientation |
| --- | --- | --- | --- | --- |
| `ipad-landscape-light`, `ipad-landscape-dark` | iPad Pro 11-inch (M5) | light, dark override | default | landscape |
| `iphone-light`, `iphone-dark` | iPhone 17 | light, dark override | default | portrait |

Not run: iPad portrait, iPhone landscape, Dynamic Type above default, a small iPhone (SE), a real Apple Pencil.

## Fixtures

`ReviewFixtureSeeding` (with `TEST_RUNNER_SIMPLATE_SEED_REVIEW=1`) fills the review simulator with the synthetic plates from `ReviewPlate` and three flights. The routes come from `packages/importers/fixtures`, through the Swift importers.

- `YSSY to YMML`: SimBrief OFP, arrival phase, route cycle 2613 and chart cycle 2612 (a mismatch), a SID slot with a suggested plate, a STAR slot linked to a plate, an approach slot with no plate, departure runway edited twice, notes.
- `YPAD to YPPH`: manual route. Its open plate is not in the library, and notes are saved for it.
- `YMML to YSCB`: MSFS flight plan.

`WP3ReviewUITests` drives the states and saves the screenshots. Markup was drawn by synthetic touches.

## What was inspected

| File prefix | State |
| --- | --- |
| `ipad-landscape-light-10-list`, `iphone-light-10-list` | Saved flights: source, phase, last change |
| `ipad-landscape-light-12-list-empty` | No saved flights, with New flight and Import flight plan |
| `ipad-landscape-light-11-new-flight-invalid` | Airport entry with the error beside the field |
| `ipad-landscape-light-20-approach-strip`, `iphone-light-20-approach-strip` | Header, phase strip, open plate, strip with the unlinked approach slot. Dark: `*-dark-20-approach-strip` |
| `iphone-light-20b-slot-actions` | iPhone slot actions (Find, Import) |
| `ipad-landscape-light-21-find`, `iphone-light-21-find` | Find, with the suggested match first |
| `ipad-landscape-light-30-details-top`, `iphone-light-31-details-choices`, `ipad-landscape-light-32-details-cycles-notes` | Route, choices with earlier values and Restore, cycles with the mismatch sentence, notes |
| `ipad-landscape-light-41-markup-marks`, `iphone-light-41-markup-marks` | Pen, highlighter, rectangle, arrow and pin on the plate. Dark: `*-dark-41-markup-marks` |
| `ipad-landscape-light-43-sets` | Annotation sets |
| `ipad-landscape-light-50-missing-plate`, `iphone-light-50-missing-plate` | Open plate not on the device, with saved notes and Locate PDF |

The run also changed the phase with a plate open and pressed Undo after drawing, and the test passed. Those screenshots were not kept or read.

## Strings

All authored flight strings are in `apps/ios/SimPlate/Flights/FlightText.swift` and use the wording of the web workspace (phase names, slot states, details labels, markup names). `FlightTextTests` runs the copy lint over every fixed string and over sentences built from data. An importer code maps to authored text only, and a test checks that a file's own words never reach the screen. Error and remedy text for a missing file comes from `AuthoredMessages` ("A chart file is missing.", "Locate PDF", "A chart file does not match what SimPlate expected."). "Notes saved. Locate the original PDF to view them." appears only when notes exist for the file.

New strings by surface: flight list and entry ("Flights", "New flight", "Import flight plan", "No saved flights", "Create flight", ICAO errors, the delete confirmation that names annotations and notes), header ("SimBridge" with "Not paired", "Details", "Cycle mismatch", "Appearance" with System, Light and Dark), strip ("No plate linked", "Suggested: {name}", "Use this plate", "Find", "Import", "Not on this device", "Nothing pinned for {phase}", "Library"), Find ("Find plate", "Search library", "Suggested match"), details ("Flight details", "Route", "Runways and procedures", "Cycles", "Notes", "Set", "Restore"), markup (tool and color names, "Undo", "Redo", "Sets", "Annotation sets", "Draw here").

## Issues found in review and fixed

1. **iPad header overflowed the screen.** Button labels wrapped one letter per line and the page ran past the right edge, clipping Library and Import PDF. Labels and the SimBridge readout now keep their width, and the title truncates.
2. **Markup tools unreachable on iPhone.** The color, width, undo, redo and Sets controls sat off screen to the right of a scrolling row, and a UI test could not reach Undo. The toolbar now takes two rows when one does not fit.
3. **Cycle mismatch hidden on iPhone.** The compact header dropped it. The flag now sits under the title.
4. **Find title cut off.** "Find plate for IL..." on iPhone. The title is "Find plate" and the slot label is the list heading.
5. **Repeated prompts.** Empty fields repeated their own label. Choice fields have no prompt, and cycle fields show an example (2613).
6. **Test drew outside the plate.** The first markup run tapped the wrong element and drew nothing. The test now targets the page.

## PencilKit ink

Kept. Ink drawn with PencilKit before the shared annotation format is shown as it was drawn, under the new marks, and hidden by the annotation switch. Its `.ink` files are not changed or deleted (a test compares the bytes after new marks are added). It cannot be erased, undone or synced, and it is not exported. It was not converted, because ink saved before the rotation fix sits on the unrotated surface on some pages, so converting it could place marks wrongly. New marks are vectors in the shared format and go to the flight's annotation log. The decision for the pilot: convert, or leave as read-only history.

## Checks run

- `swift test --package-path apps/ios/SimPlateCore`: 212 tests. Swift ports of the SimBrief OFP, PLN and manual importers are tested against the synthetic fixtures. A temporary comparison of 30,421 generated inputs (mutated fixtures and manual entries) against the TypeScript importers found no difference. That script is not kept.
- `swift format lint --strict --recursive apps/ios`: clean.
- `xcodebuild test -only-testing:SimPlateTests` on iPad Pro 11-inch (M5), iPadOS 27.2: 34 tests.
- `WP3ReviewUITests` on both devices, light and dark as listed above.

## Not verified

- VoiceOver was not run. Accessible names were set in source and read through the UI test tree only.
- The Files picker (flight import, PDF import, Locate PDF) was not driven by a UI test. Import of the fixtures is tested on the model with the file text, and an unreadable file and a file of the wrong hash are tested too.
- Apple Pencil pressure, palm rejection and hover were not tried. Markup was drawn with synthetic single touches. Text (label) entry was not driven.
- Layout with Dynamic Type above default, iPad portrait, iPhone landscape and the smallest iPhone.
- Markup alignment across devices (VC-ANN-2) and the sync of annotations. The log uses the web shape, but no device exchanged one.
- The Swift matcher uses the file name only, as the web does. PDF title metadata is not passed.
- PLN export and the SimBrief fetch are not on iOS. A fetch needs networking code, which another worker owns.
- Physical devices (VC-FLIGHT-4 and VC-FLIGHT-5).
