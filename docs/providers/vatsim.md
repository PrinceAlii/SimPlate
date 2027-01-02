# VATSIM

Adapter: `services/providers/src/vatsim.ts`. Live traffic and ATC from the public data feed.

## Terms

- The feed URL `https://data.vatsim.net/v3/vatsim-data.json` is listed in VATSIM's status document. Source: https://status.vatsim.net/status.json. Read: 2027-01-01.
- The feed is described as the live network data, regenerated every 15 seconds. Source: https://vatsim.dev/api/data-api/get-network-data/. Read: 2027-01-01.
- Fields the adapter reads: `general.update_timestamp`; per pilot `callsign`, `latitude`, `longitude`, `altitude` (ft MSL), `groundspeed` (kt), `heading` (degrees magnetic), `last_updated`; per controller `callsign`, `frequency` (MHz, string), `facility`, `last_updated`; the `facilities` list (`id`, `short`). Source: https://vatsim.dev/api/data-api/get-network-data/. Read: 2027-01-01.
- The feed also carries each member's VATSIM ID and full name, and flight plans. The adapter drops names, IDs and flight plans. Source: https://vatsim.dev/api/data-api/get-network-data/. Read: 2027-01-01.
- That observers appear in `controllers` with a facility short name "OBS" is a SimPlate assumption. The page lists facilities but not their values. The adapter skips any controller whose facility short name is "OBS". **Not confirmed**.
- VATSIM terms or a data-use policy for third-party apps displaying this feed: **Not confirmed**. The vatsim.dev introduction pages tried (`/api/data-api/introduction`, `/api/data-api/servers`) returned 404, and no policy page was located.

## Quota

- Only the 15 second regeneration cadence is published on the page read. The adapter's minimum refresh interval is 15 seconds. Source: https://vatsim.dev/api/data-api/get-network-data/. Read: 2027-01-01.
- A request limit, or a rule against polling faster than the cadence: **Not confirmed**.
- SimPlate design: one layer fetches one network, and only while selected. A shared Worker cache would keep the load on VATSIM independent of the number of users. Its need is a release decision.

## Credentials

- The endpoint page lists no authentication. The status document and the feed page were read without credentials. A written rule that no credential is needed: **Not confirmed**. Source: https://vatsim.dev/api/data-api/get-network-data/. Read: 2027-01-01.
- VATSIM Connect (sign-in for sync, R14.2) and production registration belong to task 7.6 and were not read for this record.

## Attribution

- Attribution requirement: **Not confirmed**.
- Decision for SimPlate: show the name "VATSIM" on the map whenever its traffic or ATC is shown (UX_SPEC).

## Offline

- Offline permission: **Not confirmed**. The data is live and has no meaning offline. The layer keeps the last snapshot in memory only, and hides it after 120 seconds. Nothing is stored on disk or in packs.
- Browser calls: cross-origin access from a web page is **Not confirmed**. A Worker proxy is the fallback (adapter option `baseUrl`).

## Enablement

- Blocked for release until a VATSIM terms or data policy page is found or the operator confirms use by a third-party app, and browser access is tested.
- Heading is magnetic in this feed. The adapter passes it through unchanged as `headingDeg`.
- Coverage areas (ATC boundaries) are not in this feed. The adapter returns the staffed positions only.
- ATIS entries (`atis` list) are not read.
