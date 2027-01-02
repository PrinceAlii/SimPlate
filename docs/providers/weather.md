# Weather (METAR)

Adapter: `services/providers/src/weather.ts`. Source: the Aviation Weather Center Data API at `aviationweather.gov`.

## Terms

- The API page describes machine-to-machine access to aviation weather, including METARs worldwide, with up to 30 days of history. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.
- The page holds no terms of use, licence or data-use text for third-party apps. Terms of use: **Not confirmed**. Other site pages (disclaimer, policies) were not read.
- Endpoint path: the API page says REST endpoints sit under `/api/site`. A request to `https://aviationweather.gov/api/data/metar?ids=YSSY&format=json` answered with a JSON array. The adapter uses `/api/data/metar`. The OpenAPI file addresses tried (`/data/api/openapi.yaml`, `/api/openapi.yaml`) returned 404, so the documented path is **Not confirmed**. Source: https://aviationweather.gov/data/api/ and https://aviationweather.gov/api/data/metar?ids=YSSY&format=json. Read: 2027-01-01.
- Fields read from that one response: `icaoId`, `obsTime` (epoch seconds), `reportTime`, `receiptTime`, `temp`, `dewp`, `wdir`, `wspd`, `visib`, `altim`, `rawOb`, `metarType`, `name`, `fltCat`. Neither a gust field (`wgst`) nor variable wind (`wdir` as "VRB") appeared in that response. The adapter parses both defensively, and their exact form in the provider's schema is **Not confirmed**. Source: https://aviationweather.gov/api/data/metar?ids=YSSY&format=json. Read: 2027-01-01.
- METAR wind direction is referenced to true north, unlike ATIS and tower reports. This comes from secondary sources. The ICAO Annex 3 clause was not read. Source (secondary): https://aviation.stackexchange.com/questions/29643/why-do-metars-report-wind-relative-to-true-north-rather-than-magnetic and https://www.pprune.org/spectators-balcony-spotters-corner/300546-atis-wind-information-true-magnetic.html. Read: 2027-01-01 (search snippets only).
- Consequence: runway wind components convert a magnetic runway heading with a magnetic variation before computing, and return nothing when no variation is given.

## Quota

- All requests are limited to 100 per minute. Exceeding limits leads to blocking, and HTTP 429 is returned when limits apply. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.
- Most endpoints return at most 400 entries. Larger needs should use the cache files, which update once a minute. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.
- Guidelines: set a custom user agent, consider update frequency (most METARs update once an hour), wait between requests. Undocumented query parameters are restricted. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.
- Status 204 means a valid request with no data. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.
- SimPlate choices: the adapter asks for at most 50 stations per request. The descriptor's minimum refresh interval is 60 seconds.

## Credentials

- The API page mentions no key, registration or token. The example request above succeeded without any. A written rule that no credential is needed is **Not confirmed**. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.

## Attribution

- The page states no attribution requirement. Attribution requirement: **Not confirmed**. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.
- Decision for SimPlate: show "Aviation Weather Center", the station, the observation time and the measured age with every report.

## Offline

- The page says nothing on caching, storage or redistribution. Offline permission: **Not confirmed**.
- SimPlate keeps the last timestamped report per station on the user's own device so it can show it when the feed fails (R15.3). It does not redistribute weather from a server or bundle it in packs.
- Cross-origin resource sharing is not permitted, so a browser cannot call the API directly. The web client needs a SimPlate Worker proxy (adapter option `baseUrl`), and the proxy must respect the 100 per minute limit across all users. Native clients can call it directly. Source: https://aviationweather.gov/data/api/. Read: 2027-01-01.
- Browsers ignore a custom User-Agent header, so the user-agent guideline can be met only by native clients or the proxy.

## Enablement

- Blocked for release until: the terms and attribution wording are found or the operator confirms them; the documented endpoint path is confirmed; a proxy with shared rate limiting exists for the web client.
- Stale limit: a report older than 90 minutes is marked stale. This is a SimPlate choice. The basis is that most METARs update hourly (source above). Change it in `DEFAULT_WEATHER_STALE_AFTER_SECONDS`.
