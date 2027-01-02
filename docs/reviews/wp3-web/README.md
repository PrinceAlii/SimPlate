# Review: laptop web workspace (tasks 3.3, 3.5, 4.5, 3.6, 5.3, 5.4, 4.8 web, 4.10 preview only), third pass

Surface: `apps/web`. Platform: headless Chromium (Playwright 1.55.1, browser build 1193) on macOS, Node 24. No other browser, no Windows, no screen reader.

All plates are synthetic PDFs built by `apps/web/e2e/syntheticPdf.ts`. Each page says "SYNTHETIC FIXTURE - NOT FOR NAVIGATION". Flight files are the synthetic fixtures in `packages/importers/fixtures`. The screenshots are regenerated with `npm run review:screens -w @simplate/web`. No official chart was opened.

## Fourth pass: visual polish and shared components

Layout model, copy, accessible names and behaviour are kept. Styles are split under `apps/web/src/styles/` and repeated markup moved to `apps/web/src/ui/` (see [DESIGN_WEB.md](../../DESIGN_WEB.md)). No user-facing string was added or changed.

Fixed: the plate was unreadable with panes stacked (viewer about 66 px at 800x600, now about 290), header overflow at 390 px, forced-colors CSS that had swallowed the chart slot styles, a light map in dark appearance, small map zoom buttons, four different selected treatments, standalone buttons that read as text, tall reader tool bars, the side-stripe banner, the weak missing-file state and a second "Locate PDF" on a wrong file.

Inspected in headless Chromium on macOS: the screenshots in this folder, regenerated with `npm run review:screens -w @simplate/web`; the map review images in `apps/web/test-results/map-review/` (a sample); and flights, workspace, plate, mark up, calibration, details, storage, library and missing file at 1440x900, 1024x768, 800x600 and 390x844 in light and dark. No horizontal page overflow was measured in the latter set.

Not verified: Firefox, Safari, Edge, Windows, a screen reader, real touch, Windows contrast themes, the dark map over a real OpenFreeMap basemap (external requests are blocked or stubbed here), and zoom or text-size settings. After an independent review: reader actions keep their labels down to a 520 px pane (the row wraps), Pin shows its pinned state, Sets keeps its label, the route refits on pane resize until the map is panned or zoomed, and forced colors keeps the ink swatches, the selected phase outline and the map zoom icons. Forced colors was rendered with Playwright emulation (light and dark at 1440x900, light at 1024x768), not with Windows contrast themes.

At 390 px the mark up row scrolls sideways, and with "Charts missing" the header takes a third row.

## Third pass: offline, storage, calibration, keyboard placement

Scope: requirements R9 and R11, tasks 5.3, 5.4, 4.8 (web) and the calibration-bound preview of 4.10. The second-pass sections below are kept and marked where this pass changes them.

### Offline start and updates (5.4, R11.5)

- `apps/web/sw/sw.js` is a hand-written service worker. `build/serviceWorkerPlugin.ts` copies it to `dist/sw.js` after every other file is built, and fills in the file list with a SHA-256 for each file. The version is a hash of that list, so a rebuild with no change is not an update. No dependency was added.
- A version installs into its own cache, checks each file against its hash, and deletes its partial cache if anything fails or differs. The current version stays ready. It never calls skipWaiting by itself.
- The page offers a waiting version only on the flights screen ("New version ready", "Update"). Inside a flight, the offline dialog says "Installs when you leave this flight." The worker also refuses the request while another SimPlate window is open, so a version cannot change under a second window that holds a flight. On a first install the worker takes over the page. On an update it does not.
- The app shell is cache-first from the current version's cache. A navigation gets `index.html` from that cache.

### Readiness, quota, eviction (5.3, R11.4, R11.6)

- A header readout ("Offline: Ready, Not ready, Preparing, Not available, Charts missing, Flights missing") opens an "Offline storage" dialog on both screens. It shows app files, charts (library-wide and for the open flight), missing files with Locate PDF, space used, whether the browser may clear the data, and a Remove action per PDF.
- Readiness is computed at launch and after each import, failure, removal, flight change and restored connection. It reads the library, the stored bytes (keys only), the flights and the worker's cache. A library entry whose bytes are gone is reported as missing.
- Eviction is detected by comparing storage with a small record kept in localStorage, apart from IndexedDB and Cache Storage. If the database is deleted, or the app cache is cleared, and the record survives, the next launch (or the live database close event) says what is gone, with the domain text "Saved chart data was removed from this device." plus the flights, chart names and app files. The record is not overwritten until the pilot dismisses the report.
- Quota: the import checks the browser's free-space estimate before writing, and any write that fails with QuotaExceededError shows "There is not enough free storage." with "Free up storage", which opens the dialog. The dialog also has "Keep on this device" (requests persistent storage).

### Manual calibration on web (4.8, R9)

- A "Calibration" button opens a side panel that takes the place of the map. It follows the iPad editor: edition, chart class, a plan-view outline with the "Excludes insets and profiles" approval, at least four reference points, check points, the pilot's own limits (no defaults) and a result line. Save stays disabled until `fitManualCalibration` accepts the set.
- The calibration is stored in a new IndexedDB store, keyed by file SHA-256, page and frame. It holds the inputs only, and is fitted again whenever it is loaded. The file is hashed again when the editor opens and before saving.
- Points are stored in the page's own frame before any rotation. Clicks, the cursor and the preview are converted with the page's built-in rotation plus the view rotation. The iPad editor refuses such pages. This one accepts them.
- The reader header states "Not calibrated", "Calibrated, edition X" or "Calibration needs review, edition X" for the page on screen.

### Typed-position preview (4.10, preview only)

- "Preview position" takes a latitude and longitude and draws a marker only if the saved calibration fits again for the hash that was just verified, the page matches, and the position is inside the approved outline. Otherwise it says why. Editing the text removes the marker. There is no telemetry.

### Keyboard placement

- While a markup tool is active or the calibration editor is open, the arrow keys move a crosshair on the plate (Shift for one pixel), Enter places, Shift+Enter ends a pen or highlighter stroke, Escape drops a shape in progress. This covers pin, text, line, arrow, circle, rectangle, pen, highlighter, eraser, calibration points and outline corners. The cursor follows the screen at any rotation. The shortcut list has a new group.

## Third pass: strings

All new text is in `apps/web/src/i18n/strings.ts`. Error text comes from `@simplate/domain` (`storage_quota_exceeded`, `storage_evicted`, `asset_missing`, `asset_hash_mismatch`, remedies "Free up storage" and "Locate PDF"). Calibration failure codes map to authored text in `calibration.error.*`, with a test that every domain code has one. The copy lint runs over every entry. The new e2e test "the new states contain no banned copy" scans the storage dialog, the preview panel and the shortcut list.

Removed from view: the duplicate "Preview position" heading under its own tab, and the "Plan-view outline" row label that repeated its heading (now "Outline").

## Third pass: screenshots inspected

Chromium, macOS, synthetic PDFs only. Regenerated with `npm run review:screens -w @simplate/web`. All earlier screenshots were regenerated too, because the header now has the Offline readout.

| File prefix | State |
| --- | --- |
| `offline-storage` | Dialog with a missing chart, Locate PDF, space, Remove (light, dark) |
| `offline-cleared-light` | Flights screen after the database was deleted: removed flights and charts named |
| `offline-update-light` | Flights screen with "New version ready" and Update |
| `calibration-editor` | Editor ready to save, worst error against the limit (light, dark) |
| `calibration-failed-light` | A check point off by more than the limit |
| `calibration-preview-light`, `calibration-preview-outside-light` | Marker inside the region, refusal outside it |
| `calibration-rotated-light` | A page with built-in rotation, marker in the right place |
| `keyboard-cursor-light` | Crosshair after one point was placed with the keyboard |
| `calibration-800x600-light` | Panel at 800x600 |
| `shortcuts-placement-light` | Shortcut list with the new group |

## Third pass: issues found in review and fixed

- The readout and the rest of the header used one `.readout` class, which broke two older tests that looked for the SimBridge readout. They now target it by element.
- At 800x600 the plate title and its action buttons overlapped. The plate header now wraps. The panel is 280 px wide at that size, which leaves the page about 200 px wide at Fit page. It can be zoomed, and a narrower layout is still open (below).
- Focusing a coordinate field selected its point, so the next click on the chart replaced that point. Selection now changes only when the pilot picks a row or a point is placed.
- The app-files loss check used the cache at page start against the record at the time of the check, so a first visit reported its own install as a loss. The decision is now made once per launch.
- Measurements could write the record out of order. The worker is asked first, the storage is read after, and a stale measurement does not write.
- A page reload after the worker replied could not happen because the controller changed before the reply. The page now allows the reload before it asks.
- The worker's reply waited for activation. It now answers first, and its window count gives up after two seconds and refuses.
- A shape started by keyboard was cleared on every render because the scope object was new each time. The layer now compares the scope key.

## Third pass: checks run

From the repository root and `apps/web`, on the development Mac (Node 24.22.2):

- `npm run lint`, `npm run typecheck`, `npm test` (all workspaces), `npm run fixtures:generate` and `fixtures:check` (no diff).
- `apps/web`: vitest 132 tests (84 before this pass) (new: calibration math through the domain, stored inputs, preview, readiness, footprint, quota, placement, service worker build) and `npm run test:e2e` (Chromium, 97 passed in each of the last four full runs).
- New Playwright files: `offline.spec.ts` (offline start including a relaunched persistent profile with the network off, app files with the server stopped, partial and whole eviction, cleared app cache, quota pre-check, refused write, persistence, removal, update waiting, refusal with a second window, a bad version never installing, axe light and dark), `calibration.spec.ts` (editor, failures, rotated page, preview, keyboard placement, axe light and dark, banned copy).

## Third pass: pending or not verified

- Only Chromium was run. Firefox, Safari, Edge and Windows were not, so VC-WEB-1 to 4 and VC-OFF-4 and 5 per browser stay open. Storage eviction was simulated by deleting stored data from the page. No browser cleared anything on its own.
- The quota refusal of a write is simulated in the page: Chromium accepted small writes under a lowered quota, so the PDF store throws QuotaExceededError itself. The estimate check before an import used a real lowered quota.
- If the browser clears all site data at once, the record and the worker go with it, and nothing inside the page can tell.
- The update flow is tested against a local server that serves a changed `sw.js`. No real deployment, CDN or HTTP cache header (`sw.js` must be served with `no-cache`) was tried. The update test waits before it polls: a message to the current worker while the new one activates was seen to stall the switch in Chromium under load, and the cause is not established.
- Chart and note editing work offline (tested with the network off). The basemap has no web readiness yet, because there is no basemap. Only charts and app files are shown.
- Calibration: no official chart was calibrated, no threshold is set from the 20-page evaluation (VC-CAL-3), and VC-CAL-4 for weak fits is covered only by the domain's failure codes on synthetic points. A projective fit and frames are not offered. No screen reader pass. Touch and pen placement were not tried (a tap places the selected point through the click event).
- The calibration draft is lost when another plate is opened. Closing the panel asks first.
- A keyboard user moves to the side panel with F6. Screen-reader output of the cursor announcements was not heard.
- Layout below 800x600 and the page size next to the panel at 800x600 are cramped.

## Second pass (kept for reference)

## What changed in this pass

- The header no longer shows a simulator state. The web app has no SimBridge pairing, so it shows "SimBridge" with "Not paired". This string is in `apps/web/src/i18n/strings.ts` only. It is not in the domain catalogs, which would need the iOS and Windows catalogs to change too. The e2e test that expected "Disconnected" now checks for "Not paired" and for the absence of any simulator state.
- The map pane gives its space to an open plate. While no map source exists, the pane, its divider and the Show map rail appear only when no plate is open. At 800x600 the plate viewer was about 145 px high in the previous screenshot. It is now taller than 280 px (tested) and the reader pane fills the space between the phase strip and the chart strip.
- The flight model runs on `@simplate/domain`: phases, revisioned choices with history, chart slots, suggest and link, cycle comparison. Routes come from `@simplate/importers`.
- Flight details dialog: route, runway and procedure choices with history and Restore, the three cycles with mismatch statements, flight notes, Export .PLN.
- Chart strip slots: a procedure choice names a slot. An unlinked slot shows its label, "No plate linked", Find and Import. A suggested slot shows the plate name and "Use this plate".
- Private linking: the domain matcher compares an imported file name with the flight's open slots. A result is stored as a suggestion. Find marks the library rows the matcher supports. Only "Use this plate" or choosing a row in Find links a plate.
- Flight files: SimBrief OFP (JSON or XML) and MSFS .PLN import on the flights screen, PLN export. File import only.
- Annotations on the reader: pen, highlighter, line, arrow, circle, rectangle, text, pin marker, eraser, undo and redo, colors, width, named sets, visibility, stored in IndexedDB.

## Strings

Every pilot-visible string is in `apps/web/src/i18n/strings.ts`. Error and remedy text comes from `@simplate/domain`. Importer results carry codes only, and `src/flight/importErrors.ts` maps them to authored text, so file content is never shown as a message. `src/i18n/strings.test.ts` runs the shared `lintCopy` over every entry. The e2e test "the new states contain no banned copy" scans the rendered details dialog and the reader with the markup toolbar open for exclamation marks, task IDs and AI claims. The older "rendered copy" test still covers the main states.

New strings by surface:

- Header: "SimBridge", "Not paired", "Details", "Cycle mismatch".
- Flights screen: "Import flight plan", plus import messages (file too large, empty, no valid departure or destination airport, too many waypoints, markup not read, cannot read as an OFP or PLN, "Skipped waypoints: {0}.").
- Details dialog: section names (Route, Runways and procedures, Cycles, Notes), choice labels, "Set", "Restore", "Export .PLN", runway and cycle validation sentences, "Route cycle is newer than chart cycle.", "Cycles match", and "{0} has no position in this route, so the plan cannot be exported."
- Chart strip: "No plate linked", "Suggested: {0}", "Use this plate", "Find", "Import", with full accessible names that include the slot label.
- Find dialog: "Find plate for {0}", "Suggested match", "Link".
- Markup: "Mark up", tool and color names (every tool and color has a text name for assistive technology and a tooltip), "Undo", "Redo", "Hide annotations", "Show annotations", "Sets", "Annotation sets", "New set", "Draw here", "Notes saved. Locate the original PDF to view them."

Removed: the old "Disconnected" header readout and its "Aircraft" label. The delete-flight sentence now names annotations. The "Imported" row in details is not shown for manual flights.

## Screenshots inspected

Light and dark where both are listed. Sizes 1440x900 unless noted.

| File prefix | State |
| --- | --- |
| `flights-empty` | No saved flights (light, dark) |
| `flights-list` | A manual flight and an imported PLN, with Import flight plan (light, dark) |
| `flights-validation`, `flights-delete` | Invalid airport beside the field, delete confirmation (light) |
| `flights-import-error` | A refused flight file with authored text (light) |
| `workspace-no-plate` | Map pane beside the empty reader (light, dark) |
| `workspace-plate-1440x900`, `workspace-plate-800x600` | Plate open, map pane gone (light, dark) |
| `workspace-plate-1024x768` | Plate open (light) |
| `slot-suggested` | Approach phase: suggested slot, "Use this plate", cycle mismatch in the header (light, dark) |
| `strip-slot-unlinked` | Strip crop: slot with Find and Import (light) |
| `find-plate` | Find dialog with a suggested row first (light) |
| `details` | Choices with history, cycle mismatch, notes, export message, 1440x1200 (light, dark) |
| `markup` | Highlighter, pen, rectangle, arrow, text, pin marker, toolbar open (light, dark) |
| `markup-sets`, `markup-rotated` | Sets dialog; the same marks after rotating right (light) |
| `library`, `shortcuts`, `focus-reading`, `map-hidden` | Unchanged dialogs and layouts (light) |
| `error-not-pdf`, `error-missing-file`, `error-hash-mismatch`, `error-storage-unavailable` | Errors and recovery (light). The missing-file screen now says notes are saved. |

## Issues found in review and fixed

- The details dialog listed a manual flight as "Imported". The row is now shown only for imported routes.
- F6 could not reach the reader while no plate was open, because the lookup only found the viewer. The empty reader pane is now a stop.
- The review script raced with file imports in two places (the flights list and the Find dialog). It now waits for the plate heading before the next step.

## Checks run

- Unit tests (`apps/web`, vitest): choices and history, slot sync, suggest and confirm, cycles, importers and exporter through the engine, file-name matching, annotation geometry and rotation, hit testing, the IndexedDB annotation log (order under overlapping writes, replay equals live state, version 1 to 2 upgrade).
- Playwright (66 tests, Chromium): includes the flows above, a quarter-turn placement check, persistence across reload, missing PDF with notes, deletion of annotations with the flight, pan versus tool, and axe-core (WCAG 2.0 A/AA, 2.1 AA, 2.2 AA tags) on flights, details, slot strip, markup toolbar and sets in light and dark.
- Focus: every tab stop in the workspace shows a 2 px outline (tested). The chart strip includes slot buttons in its arrow-key order with one tab stop.
- Chart colors: a pixel of the red block in the page canvas is identical in dark and light themes (tested). Annotation colors are fixed and do not follow the theme.

## Pending or not verified

- No browser other than Chromium, no Windows or Linux, no Safari or Firefox (VC-PLAT-10). The new CI job (`web-e2e`) has not run on GitHub. It installs Chromium with `--with-deps` on `ubuntu-26.04`, which Playwright 1.55.1 lists as a host platform.
- No screen reader pass. Marks can now be placed from the keyboard (third pass).
- Touch and pen input on a touch laptop were not tried. The drawing layer uses pointer events and sets `touch-action: none` while a tool is active.
- Reduced-motion behavior: the app has no animation.
- The matcher runs on file names only. PDF metadata (title, edition) is not read, so an edition marker in a file name is the only edition evidence, and a file with no marker is compared without one.
- Annotation sync and multi-device behavior are not exercised. Marks are pinned to the file's SHA-256 with the edition label "private".
- Layouts between the tested widths and window heights below 600 px.
- Large-PDF timing (VC-READ-1) was not re-measured in this pass.
- Export works only for routes that carry airport positions (imported routes). A manual route cannot be exported, and the dialog says why.
