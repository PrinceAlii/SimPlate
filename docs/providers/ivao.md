# IVAO

Adapter: `services/providers/src/ivao.ts`. Live traffic and ATC from the Whazzup v2 tracker feed.

## Terms

- IVAO provides a public API (Whazzup) for third-party developers to fetch connected stations, with callsign, ATIS, pilot altitude and speed, and position. Source: https://virtualsky.ivao.aero/ivao-introduces-a-refreshed-whazzup-api/. Read: 2027-01-01.
- The v2 document URL is `https://api.ivao.aero/v2/tracker/whazzup`. A request on 2027-01-01 returned JSON with `updatedAt`, `servers`, `voiceServers`, `connections` and `clients` (`pilots`, `atcs`, `followMe`, `observers`). Source: https://api.ivao.aero/v2/tracker/whazzup. Read: 2027-01-01.
- Fields the adapter reads: `updatedAt`; per pilot `callsign` and `lastTrack` (`latitude`, `longitude`, `altitude`, `groundSpeed`, `heading`, `timestamp`); per ATC `callsign`, `atcSession` (`frequency`, `position`) and `lastTrack.timestamp`. The adapter drops user IDs, flight plans and ATIS text. `observers` is not read. Source: https://api.ivao.aero/v2/tracker/whazzup. Read: 2027-01-01.
- The field meanings (for example units of altitude, the reference of heading, and what the ATC `lastTrack.timestamp` measures) come from names in one response. The documentation page was not readable. **Not confirmed**. Source attempted: https://wiki.ivao.aero/en/home/devops/api/documentation-v2. Read: 2027-01-01 (page returned no readable content).
- Terms for a third-party app using this feed: **Not confirmed**. IVAO division pages on rules and privacy appeared in a search and were not read.
- The 2021 announcement says the previous Whazzup version ended on August 1, 2021, and that IVAO planned to review API key requests from well-known third-party developers for data offered only to them. Source: https://virtualsky.ivao.aero/ivao-introduces-a-refreshed-whazzup-api/. Read: 2027-01-01.
- A third-party library README says the old Whazzup text files needed clearance from IVAO's development department and an application name as User-Agent. That is the legacy format and a secondary source, seen as a search snippet only. Whether it applies to v2: **Not confirmed**. Source (secondary): https://github.com/chrishaensel/ivao-data. Read: 2027-01-01.

## Quota

- The announcement says the v2 feed refreshes every 15 seconds. The adapter's minimum refresh interval is 15 seconds. Source: https://virtualsky.ivao.aero/ivao-introduces-a-refreshed-whazzup-api/. Read: 2027-01-01.
- A request limit: **Not confirmed**.
- IVAO states that its api.ivao.aero endpoints (over 200) require an API key or bearer token. Whazzup answered without one (see Credentials). Source: https://dev.to/ivao/why-we-moved-api-authentication-from-the-gateway-to-our-microservices-d4n. Read: 2027-01-01.

## Credentials

- The Whazzup request above needed none. That is an observation, not a written rule. Whether IVAO requires a key or registration for an app is **Not confirmed**.
- IVAO offers API keys and OAuth2 credentials on its developer site, created with an IVAO account. Not created for this record. Source: https://dev.to/ivao/why-we-moved-api-authentication-from-the-gateway-to-our-microservices-d4n. Read: 2027-01-01.

## Attribution

- Attribution requirement: **Not confirmed**.
- Decision for SimPlate: show the name "IVAO" on the map whenever its traffic or ATC is shown.

## Offline

- Offline permission: **Not confirmed**. The layer keeps the last snapshot in memory only and hides it after 120 seconds.
- Browser calls: cross-origin access to the Whazzup URL is **Not confirmed**. A Worker proxy is the fallback (adapter option `baseUrl`). The article above shows a permissive cross-origin setting in a shared IVAO code template, which says nothing about this endpoint. Source: https://dev.to/ivao/why-we-moved-api-authentication-from-the-gateway-to-our-microservices-d4n. Read: 2027-01-01.

## Enablement

- Blocked for release until the v2 documentation and any terms for third-party apps are read, and it is clear whether an API key or User-Agent is required. The adapter accepts extra headers through `headers`.
- Sensitive content: the feed holds member user IDs and flight plans. The adapter drops them.
