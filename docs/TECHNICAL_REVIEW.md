# SimPlate technical review and release criteria

Response to the technical review. The proposed first release covers the full agreed SimPlate product on iPhone, iPad, Windows and laptop web. Implementation can be sequenced by dependency while keeping this release scope.

## Review decisions

1. **Chart supply — amend.** Australia remains the first region. Support private import of files the user can use, suggest airport and type from filenames, and let the pilot confirm tags and pin a PDF to a procedure. Use permitted and synthetic assets for verification. Defer the Airservices acquisition decision. Record source, identifier, edition, effective period and allowed rendering, storage, transformation, transfer and delivery per source. Airservices’ published terms restrict storage and redistribution. FAA d-TPP and CIFP illustrate possible US chart and procedure adapters. Navigraph integration depends on its developer terms and applicable access. Keep chart bytes out of the telemetry relay. [Airservices AIP terms](https://www.airservicesaustralia.com/AIP/AIP.ASP) · [FAA digital products](https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/) · [Navigraph developer terms](https://developers.navigraph.com/docs/developer-terms-of-service)

2. **Calibration — approved with validation.** A calibration belongs to an asset revision and page or frame. Support independently verified provider and manual transforms, with a valid plan-view polygon per transform. Exclude insets, profiles and not-to-scale areas. Start manual evaluation with at least four distributed control points and an independent check point. Measure residuals in ground units and validate thresholds by chart class and intended zoom. Reject unchecked fits and expired editions. Preserve a telemetry strip wherever plotting is unavailable.

3. **Stack — amend.** Use SwiftUI, PDFKit, PencilKit capture and SQLite on iOS, React and TypeScript with PDF.js, IndexedDB and a service worker on laptop, C#/.NET, WPF and NotifyIcon with an isolated SimConnect adapter on Windows, and MapLibre on both clients. Use Cloudflare for hosted services, with D1 as the starting catalog and sync database to validate and R2 for permitted assets. Keep Bedrock for optional PDF matching. A web-only client gives up native reader and Pencil integration. A packaged-only desktop app misses the agreed web surface. A cross-platform UI would still need platform-specific PDF, input and storage work. Share schemas and fixtures. Keep the optional laptop connector for browsers that need help with local telemetry.

4. **Pairing — amend.** Both LAN and remote telemetry ship. Remote pairing works without a SimPlate account through an opt-in outbound relay, with no router port forwarding. Threats to design for include stolen QR codes, replay, a rogue LAN endpoint, untrusted web origins, stolen laptops and relay compromise. Use short-lived single-use invites, Windows approval, per-device credentials, endpoint identity verification with standard TLS, browser origin checks, rate limits, and revocation that closes active sessions. Candidate native pairing can verify bridge identity through the QR fingerprint. Verify the browser trust model independently. End-to-end encryption is required. Choose an established protocol and maintained libraries after compatibility review. Endpoint identity is bound to device pairing. Relay visibility is limited to routing metadata and ciphertext, with no plaintext aircraft state in logs. Document that a hosted page serving compromised code is a separate trust boundary. Test revocation, reconnect and lost-device re-pairing. User-managed VPN adds external setup and account dependencies. Keep the SimConnect surface read-only.

5. **Data ownership — accept with changes.** Each client owns its offline replica. The optional sync service owns the shared revision stream. Keep SimBridge independent of workspace sync. Use stable IDs, per-annotation operations and deletion markers. Preserve conflicts for substantive edits, apply the latest synced runway or procedure edit in server revision order and retain the previous value in flight history. Deduplicate retried edits. Keep viewport and layout per device. Deduplicate replayed operations and include an export/import recovery path for eligible user content.

6. **Navigation data — accept with changes.** Import known route and procedure values from SimBrief or .PLN, and allow manual entry and chart association. Add cycle-aware runway/procedure lookup through a licensed adapter. Show route, chart and simulator cycles separately when known. A route import is not a procedure database. FAA CIFP is a US candidate, not Australian coverage. [SimBrief developer documentation](https://developers.navigraph.com/docs/simbrief/introduction) · [FAA digital products](https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/)

7. **Annotations — accept with changes.** Store versioned vector strokes, text and shapes in normalized page coordinates with stable IDs, document hash, crop and rotation. PencilKit handles input. Retain the canonical vector form across devices. Preserve old notes on their original edition and preview deliberate copy or manual realignment on the new edition.

8. **Telemetry — accept as test defaults.** Start near 5 Hz with sequence, session, bridge and simulator time. Use client monotonic receipt time for freshness. Test live under 2 seconds, stale after 2 seconds and hidden after 10 seconds, with healthy paused and simulator disconnected states kept distinct. Reconnect and request a full snapshot on foregrounding. Reset trails after slew, teleport or session changes, account for time acceleration and avoid extrapolating stale data.

9. **Offline contract — accept.** Verify manifest hashes, sizes, editions, calibration and optional basemap assets, including styles and fonts, before committing a pack. Keep the previous ready version on an interrupted refresh. Confirm state on launch because browser storage may be evicted. With LAN and no internet, show the prepared flight and live position. With no bridge, keep the prepared flight and edits available. Include a user-selected basemap and use OpenFreeMap within published download limits or a permitted regional extract. [OpenFreeMap terms](https://openfreemap.org/tos/)

10. **Bridge separation — accept with changes.** Separate SimConnect, LAN file serving, telemetry, pairing and tray responsibilities. Verify that a simulator fault leaves file access operating. Use a separate process if needed for fault isolation. Restrict selected-folder reads to authorized devices and verified file paths. Plan signed installer and updates, private firewall rules and protocol compatibility feedback.

11. **Name — accept the collision concern.** SimPlate Link is a candidate name for the Windows companion. Keep SimPlate for the product and check the companion name before adopting it.

12. **Scope — decline the reduced release.** Plan and verify all agreed surfaces, local and remote access, offline use, chart tools, sync and integrations. Sequence independent work by dependency and test the riskier cases early.

13. **Arrival layout — accept.** Opening a plate makes it primary on iPad and laptop. Keep the route map visible and let the pilot expand it. Restore the viewport when returning to the plate. Propose preserving the pilot’s pane selection across a phase change.

14. **Technical validation — amend.** Plan connection, large PDF/Pencil, calibration and full offline scenarios. Expand connection and offline coverage to all agreed browsers and both simulators, and verify remote pairing and revocation. Include calibrated and deliberately unsuitable charts in the test set.

15. **Decision records — accept.** Keep rationale, alternatives and change triggers for stack, source access, calibration, sync and pairing. Close open choices in the blueprint after review.

## Components and data flow

**Simulator → Windows SimPlate companion → iOS or laptop over LAN.** For away-from-home connections, the Windows companion opens an outbound session to the relay, which routes live telemetry to authorized browsers. The optional laptop connector supports LAN access where browser policies require it.

**Provider feeds → ingestion → edition catalog and asset store → iOS and laptop.** User files enter through local import or a selected private Windows folder. Each client stores packs, workspace and notes locally. Optional user sync exchanges workspace and annotation revisions.

## Proposed work sequence and acceptance

1. Define shared formats and verify connection paths early. Check both MSFS versions, expired or reused invites, lost device revocation, foreground recovery and restart. Start with a 5-second recovery target after endpoints are reachable.

2. Build out flight import, chart catalog and manual association, PDF/raster reader, calibration and annotations. Benchmark a large PDF with Pencil and live telemetry on the oldest supported iPad. Evaluate at least 20 varied chart pages and confirm unsuitable regions never show the aircraft.

3. Complete offline packs, optional maps and workspace sync. Prepare and reopen a pack with internet disabled in each supported browser. Switch plates, add a note, and verify LAN telemetry. Repeat with the bridge stopped and with an interrupted pack update. Verify concurrent offline edits on two devices and recovery after local pack eviction.

4. Complete weather, winds, frequencies, network layers, provider operations, distribution and diagnostics. Verify source and time labels, offline behavior, provider failure messages, and installed setup from briefing through parking. Exercise remote access from a different network without a SimPlate account.
