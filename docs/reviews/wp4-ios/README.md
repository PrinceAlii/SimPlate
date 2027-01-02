# WP4 iOS rendered review

Review under the [UI and copy rules](../../UI_AND_COPY_RULES.md) of iPhone calibration and coordinate preview, intrinsic page rotation, and the iPad surfaces those changes touch. Synthetic fixtures only. Screenshots are in this folder. Large-PDF timing is in [large-pdf-benchmark-simulator.md](large-pdf-benchmark-simulator.md).

## Environments

All on Xcode 27.3, iOS Simulator 27.2, debug build, 2027-01-01. Simulators were created for this review and deleted afterward. No physical device was used.

| Configuration | Device | Appearance | Text size | Orientation |
| --- | --- | --- | --- | --- |
| `iphone-se-light` | iPhone SE (3rd generation), 375 x 667 pt | light | Large (default) | portrait |
| `iphone-se-dark-axl` | iPhone SE (3rd generation) | dark | Accessibility Extra Large | portrait |
| `ipad-landscape-light` | iPad Pro 11-inch (M5) | light | Large (default) | landscape |
| `ipad-portrait-dark-axl` | iPad Pro 11-inch (M5) | dark | Accessibility Large | portrait |

The four configurations do not cross every axis. Not run: iPhone light with large text, iPhone dark with default text, iPad dark with default text, iPad light with large text, iPhone landscape, a larger iPhone.

## Fixtures

`Tests/Shared/ReviewPlate.swift` draws one plate upright and places it on a page with `/Rotate` 0, 90, 180 or 270. Every page carries "SYNTHETIC FIXTURE - NOT FOR NAVIGATION". Coordinates are invented and lie in open ocean. The seeded library has six plates: `Synthetic plate` (uncalibrated), `Synthetic plate calibrated`, `Synthetic plate rot 90`, `rot 180`, `rot 270` (each with a saved calibration) and one with a very long file name.

## What was inspected

**iPhone SE, light, default text.** Reader with the new Page options menu. Calibration editor empty, with points and outline placed (outline confirmed), and reopened with a saved calibration on the 90-degree plate. Plate details sheet from Charts. Coordinate preview: open, marker on the runway strip, outside the outline, invalid latitude. Preview on the 90, 180 and 270 degree plates.
Files: `iphone-se-light-*`.

**iPhone SE, dark, Accessibility Extra Large.** Page options menu, details sheet, preview open and with a marker, editor reopened on the 90-degree plate.
Files: `iphone-se-dark-axl-*`.

**iPad Pro 11-inch, landscape, light.** Reader with the details pane, preview marker, position outside the outline, preview on the 180-degree plate, editor reopened on the 90-degree plate. Calibration through the editor (placing points and outline, typing coordinates, saving) ran to completion in the simulator. Its post-save screenshots are not kept (see Not verified).
Files: `ipad-landscape-light-*`.

**iPad Pro 11-inch, portrait, dark, Accessibility Large.** Details sheet, preview marker, editor reopened on the 90-degree plate.
Files: `ipad-portrait-dark-axl-*`.

**Rotation.** The same upright plate and the same typed position give the same marker spot on 0, 90, 180 and 270 degree pages (`iphone-se-light-preview-rot90`, `rot180`, `rot270`, `ipad-landscape-light-preview-rot180`). The calibration editor shows the saved points on the drawn crosses for the 90-degree page (`*-calibrate-reopened-rot90`).

## Strings

New or changed strings, all read in context on a rendered screen:

| Where | String |
| --- | --- |
| iPhone reader menu | "Page options" (accessible name), "Calibrate page N", "Coordinate preview" |
| Calibration editor, page with an unusable rotation | "This page has a rotation that can’t be shown." (replaces "Pages with built-in rotation can’t be calibrated yet.") |
| Coordinate preview, unusable page | "This page can’t be shown in preview." (replaces "This page has built-in rotation. Preview isn’t supported.") |

The iPhone Charts sheet now shows the existing Calibration row (Not calibrated or the saved status, and "Calibrate page N" or "Recalibrate page N") for the open plate only. Other plates show no Calibration row. The rows, labels and disclosures otherwise come from the iPad work and were not reworded. Required disclosures ("Not aircraft position. Simulation use only." and "Not validated for navigation. Simulation use only.") stayed in place. No prompt, spec or debug text was found on a rendered screen.

## Issues found and fixed

1. **Editor form unusable on iPhone SE with the keyboard up.** The page picker, result bar and keyboard left about 40 points for the form, so the Chart class row was hidden. The picker is now shorter on phones and collapses while the keyboard is up (it stays loaded, so zoom and markers survive).
2. **Tapping a label did not focus its field.** In text rows where the field wraps under the label (Chart class, limits), only the field area focused. The whole row now focuses its field.
3. **Coordinate preview at accessibility sizes.** The fields ran past the left screen edge and the required disclosure was cut off. At accessibility sizes the controls now stack one per line, the heading and disclosure wrap, and the panel scrolls past 300 points so the plate stays visible.
4. **Two regressions from my own fix attempts, caught in the render.** A scrolling container around the editor's result bar left a blank gap at default text size. The same kind of container around the preview panel made the iPad app stop going idle when a field took focus. Both containers now apply only at accessibility text sizes.
5. **Preview open while calibrating.** Saving a calibration would have left the preview with stale calibrations, so opening the editor now closes an open preview.

## Not verified, or left open

- **VoiceOver** was not run. Accessible names were read in source and through the UI test tree only.
- **Physical devices** and Apple Pencil on rotated pages. No device result exists.
- **Calibration through the editor, iPhone SE, light, default text.** It completed end to end in one run (fit "Worst error 13.8 m of 50 m", saved, reopened with the saved values). Those screenshots were lost in cleanup and later reruns hit test-automation problems, not app failures. The kept iPhone editor shots are the empty, points-and-outline and reopened states. The iPad flow also ran to completion, but its post-save screenshots show a layout that fix 4 later corrected, so they are not kept.
- **Unrendered states:** a PDF whose hash no longer matches, an unreadable saved-calibration file, a locked or unverifiable PDF, a save failure.
- **Accessibility text size on iPhone SE, editor.** At Accessibility Extra Large the form shows only about two rows above the result bar (`iphone-se-dark-axl-calibrate-reopened-rot90`). It works by scrolling. A better layout would move the result message into the form and keep only the Save button pinned. Left open.
- **iPad portrait editor.** The page picker is a small image beside a tall form with wide empty bands (`ipad-portrait-dark-axl-calibrate-reopened-rot90`). Not changed in this work.
- **Charts sheet rows** show an info button and a chevron for the same action. Existing, not changed.
- **Ink on rotated pages.** Ink drawn before this change on a page with its own `/Rotate` was stored against the unrotated surface and can sit in the wrong place. No such data exists in the seeded fixtures, so this was not rendered.
- **Official PDFs** were not opened.
- Impeccable or another pattern scanner was not run.

## Reproduce

Seeding replaces the app library in the target simulator, so use a simulator made for the review.

```sh
cd apps/ios/SimPlate
D=<simulator udid>
xcodebuild build-for-testing -project SimPlate.xcodeproj -scheme SimPlate -destination "id=$D" -derivedDataPath /tmp/dd
TEST_RUNNER_SIMPLATE_SEED_REVIEW=1 xcodebuild test-without-building -project SimPlate.xcodeproj -scheme SimPlate \
  -destination "id=$D" -derivedDataPath /tmp/dd -only-testing:SimPlateTests/ReviewFixtureSeeding -parallel-testing-enabled NO
xcrun simctl ui $D appearance dark   # and content_size, as needed
TEST_RUNNER_SIMPLATE_REVIEW_DIR=/tmp/shots TEST_RUNNER_SIMPLATE_REVIEW_CONFIG=name TEST_RUNNER_SIMPLATE_REVIEW_ORIENTATION=landscape \
  xcodebuild test-without-building ... -only-testing:SimPlateReviewUITests -parallel-testing-enabled NO
```

`testCalibrateThroughEditor` changes the saved calibration of `Synthetic plate`, so reseed before running it again.
