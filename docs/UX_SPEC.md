# SimPlate workspace and interface design

All surfaces and strings in this design must follow the [UI and copy rules](UI_AND_COPY_RULES.md).

Design proposal for the same flight workspace across iPad, iPhone, and laptop, with Windows SimBridge handling setup and device access.

## One flight from briefing to parking

1. **Set up.** Resume a flight or start one through SimBrief, an MSFS .PLN, manual airports, or a saved pack. Pair to SimBridge through QR or manual setup. During Windows pairing approval, show an optional remote access control for the laptop, switched off by default. The pilot can change it later from the paired device list. Pairing does not require signing in. Offer optional workspace sync through VATSIM Connect or an emailed one-time code. Keep the traffic layer selection separate from the sign-in method. Keep local flights and notes after sign-out by default. Offer a remove-from-this-device option for shared devices, with clear feedback about unsynced edits.

2. **Brief.** Inspect the route, departure, destination and alternates. Select runway and procedure, then pin relevant charts and notes to flight phases. Show weather, winds, frequencies and optional network layers where useful. Keep a named slot in the chart strip for imported procedures with no linked plate. Offer catalog search or PDF import from that slot and retain the original procedure label until the pilot confirms a match. If a weather feed stops refreshing, retain the last available report with its observation or issue time and a stale indicator. Hide stale network traffic and show the layer as unavailable. The pilot's simulated aircraft follows the separate SimBridge connection state. The pilot can choose VATSIM, IVAO, or Off. Use the selected network for both traffic and ATC coverage, showing its name on the map.

3. **Prepare offline.** Select a pack and show download size, progress, missing assets and chart editions. Show a separate status for charts and the optional flight-area basemap, for example “Charts ready · Basemap downloading.” Show “Ready” for each selection once its required files have been verified. If a download fails or browser storage is cleared, identify the affected selection and let the pilot retry it independently.

4. **Fly.** Choose the active phase manually from the phase strip and use the chart strip to open an airport diagram, SID, STAR, approach or alternate chart. Show the aircraft on calibrated charts. Ordinary PDFs keep the telemetry strip beside the reader. Changing phase updates the chart and note shortcuts while keeping the open plate in view.

5. **Annotate and revisit.** Keep tools near the plate, with undo, redo and an annotation visibility toggle. Restore the previous viewport on return. When a new edition is available, show an update notice with the current plate still open at its saved viewport. Let the pilot review and open the new edition when ready. Keep notes on the original edition and offer explicit copy or realignment. On a synced device missing the private PDF, show a notes indicator and a Locate PDF action in the chart slot. Open the annotations with the plate once the file matches the saved edition.

## Workspace layout proposal

| Surface | Proposed layout |
| --- | --- |
| iPad landscape | Flight header and phase strip above the primary pane. Opening a plate gives the reader the larger pane, with the map beside it. The pilot can expand the map or collapse the secondary pane. Use a persistent chart strip for one-tap changes. |
| iPhone | One main pane at a time with a compact Map or Chart control. Present the chart list and secondary details in sheets, and preserve the map and reader positions independently. When resuming a flight with an open plate, reopen that plate at the previous zoom and position. |
| Laptop | Opening a plate gives the reader the larger pane. Keep both panes resizable, with keyboard navigation, a chart strip, and a focused reading mode. Restore the previous layout with the flight. |
| Windows | Tray menu and status panel with simulator state, paired devices, remote access, firewall help, and selected private chart folders. Show available updates in the tray and let the pilot start the installation. |

## Arrival example

Selecting the approach plate gives the reader the larger pane. The route map stays visible beside it. The pilot can expand the map to inspect the arrival or return to the plate at its previous zoom and position.

## Calibrating an imported chart

Open calibration from chart details. The proposed flow asks the pilot to outline the plan-view area, identify reference points, and check the result on a separate known point. Show which area will support live position before saving. If validation fails or the aircraft leaves that area, keep the plate open and use the telemetry strip. Make calibration status and the selected chart edition visible.

## Visual direction

Use a compact cockpit workspace on iPad and laptop. Keep the flight header and phase strip above the panes, chart shortcuts and mark-up tools close to the reader, and connection state within sight. Preserve readable chart detail, comfortable touch targets on iPad, and visible keyboard focus on laptop. Give chart source and edition a consistent placement. Use the same phase names, chart titles, and connection states across devices. Follow system appearance on first launch, offer light and dark overrides, and preserve source colors in the plate reader.
