# OpenFreeMap

Basemap tiles and styles. Public instance at `https://tiles.openfreemap.org`. Operated by Hyperknot Software Kft. (Hungary).

## Terms

- The terms of service say they took effect on use of openfreemap.org or the public tile service, and were last updated December 19, 2026. Source: https://openfreemap.org/tos/. Read: 2027-01-01.
- The service is free and provided as-is, with no warranty. It may be discontinued at any time without notice. Changes are announced on the blog when possible. Source: https://openfreemap.org/tos/. Read: 2027-01-01.
- The person integrating the service must be at least 18 and able to enter the agreement. End users of an app have no age requirement. Source: https://openfreemap.org/tos/. Read: 2027-01-01.
- Automated data collection from the service is not allowed, except for the offline downloads described under Offline. Source: https://openfreemap.org/tos/. Read: 2027-01-01.
- Commercial use is allowed. The public instance has no SLA or personal support. Source: https://openfreemap.org/. Read: 2027-01-01.
- The project licence is MIT. Map data comes from OpenStreetMap. Source: https://openfreemap.org/. Read: 2027-01-01.
- A custom style must be hosted by the integrator, who then uses that style URL. Source: https://openfreemap.org/quick_start/. Read: 2027-01-01.
- Self-hosting is possible from published planet images. Source: https://openfreemap.org/quick_start/. Read: 2027-01-01.

## Quota

- No limit on map views or requests on the public instance. Source: https://openfreemap.org/. Read: 2027-01-01.
- Offline downloads carry their own limits. See Offline. Source: https://openfreemap.org/tos/. Read: 2027-01-01.

## Credentials

- No registration, user database, API key or cookies. Source: https://openfreemap.org/. Read: 2027-01-01.
- Style URL used in the provider's examples: `https://tiles.openfreemap.org/styles/liberty`. Source: https://openfreemap.org/quick_start/. Read: 2027-01-01.

## Attribution

- Attribution is required. MapLibre adds it automatically. Other clients and printed or video use must show "OpenFreeMap © OpenMapTiles Data from OpenStreetMap". The OpenMapTiles and OpenStreetMap parts are required by their licences. The OpenFreeMap part is optional. Source: https://openfreemap.org/. Read: 2027-01-01.
- Decision for SimPlate: show the full string in every map mode that uses this basemap (VC-PROV-6).

## Offline

- An app may let users download areas for offline use when each download is at most 3,000 tiles and 50 MB, uses at most 4 parallel requests (or MapLibre Native's built-in offline download at default settings), and sends a unique User-Agent identifying the app. Web apps need no User-Agent because the browser sends a Referer. Source: https://openfreemap.org/tos/. Read: 2027-01-01.
- Larger areas or long routes can be saved as several separate downloads, each started by the user and each within the limits. Anything else needs contact with the operator. Source: https://openfreemap.org/tos/. Read: 2027-01-01.
- Consequence for SimPlate: every basemap pack download runs on the user's device and starts from the user's action. A server-side prefetch, a shared cache, or a re-host of these tiles is outside what the terms describe. Whether re-hosting is allowed is **Not confirmed**. The regional extract or self-hosted option in docs/ARCHITECTURE.md covers larger packs.
- Whether the downloaded tiles may be kept for long periods and shared between the same user's devices is **Not confirmed**.

## Enablement

- Online display: allowed by the terms as read. Needs the attribution string.
- Offline basemap packs: allowed only within the limits above. Pack manifests must record the tile count and size so the limits can be checked before a download starts.
- Open: pick the unique User-Agent string for native clients. Ask the operator (info@openfreemap.org is the contact on the terms page) only if packs must exceed the limits. No message has been sent.
