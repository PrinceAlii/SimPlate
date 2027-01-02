# SimBrief

Flight plan import. No adapter yet. Task 7.1 in this round covered weather, VATSIM and IVAO only.

## Terms

- The fetch endpoint returns a user's latest flight plan as XML: `https://www.simbrief.com/api/xml.fetcher.php?username={username}` or `?userid={pilot_id}`. Invalid users and errors return HTTP 400 with a small XML message. Appending `&json=1` returns JSON. Source: https://developers.navigraph.com/docs/simbrief/fetching-ofp-data. Read: 2027-01-01.
- A forum post from the API maintainers adds a `client={app_name}` parameter to identify the app, says `&json=v2` is recommended over `&json=1` for new code, and says the username is the Navigraph alias. Source: https://forum.navigraph.com/t/fetching-a-users-latest-ofp-data/5297. Read: 2027-01-01.
- Restriction: call the fetch endpoint only in response to a user action, such as pressing an import button. Do not poll it to detect a new plan. Calls are monitored, and excessive calls can lead to a firewall ban. Source: https://forum.navigraph.com/t/fetching-a-users-latest-ofp-data/5297. Read: 2027-01-01.
- Generating a plan through the API needs a key obtained by contacting the maintainers, and the user needs a SimBrief or Navigraph account. SimPlate imports only and does not generate plans. Source: https://forum.navigraph.com/t/the-simbrief-api/5298. Read: 2027-01-01.
- Terms of use for third-party apps (Navigraph and SimBrief): **Not confirmed**. Not read.

## Quota

- No number is published on the pages read. The usage restriction above is the only limit. Request limit: **Not confirmed**.

## Credentials

- The pages read for the fetch endpoint list no API key. A forum search snippet says no key is needed for the XML fetcher. Secondary, snippet only. Source (secondary): https://forum.navigraph.com/t/simbrief-ofp-api/15954. Read: 2027-01-01.
- The user supplies their own alias or pilot ID. SimPlate holds no SimBrief credential. The alias is personal data and is stored with the flight on the user's device only.

## Attribution

- Attribution requirement: **Not confirmed**.

## Offline

- Offline permission: **Not confirmed**. An imported plan is the user's own flight data, saved in their flight on their device (PRODUCT_SPEC). Import needs internet once per import.
- Browser calls: cross-origin access is **Not confirmed**. A Worker proxy would have to forward only user-initiated requests.

## Enablement

- Blocked for release until the terms are read and browser access is tested. Import must stay user-initiated, with `client` set to the SimPlate name and version.
