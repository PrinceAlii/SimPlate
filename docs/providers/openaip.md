# openAIP

Aeronautical context (airports, airspaces, navaids). No adapter yet. The task in this round covered weather, VATSIM and IVAO only.

## Terms

- The home page says openAIP data is free for anyone to use, and that developer tools and an API exist. Source: https://www.openaip.net/. Read: 2027-01-01.
- The page says the data licence lets third parties share and adapt the data in any format, that the data must stay free for everyone, and that third parties may ship it inside paid or commercial apps as long as they do not exclusively sell openAIP data, for example as a paid data update. Source: https://www.openaip.net/. Read: 2027-01-01.
- The licence name was a link whose text did not come through when the page was read. The licence name and version: **Not confirmed**. The page `https://www.openaip.net/data-license` returned 404.
- Terms of use for the API itself: **Not confirmed**. The API documentation site (`https://docs.openaip.net/`) returned no readable content. A GitHub readme points to it. Source: https://raw.githubusercontent.com/openAIP/openaip-api-documentation/master/README.md. Read: 2027-01-01.

## Quota

- Rate limits and daily quotas: **Not confirmed**.

## Credentials

- A search snippet from a 2022 mailing-list post says almost all endpoints need a client ID token, sent in the `x-openaip-client-id` header or an `apiKey` query parameter, requested on the user's profile page on openAIP. Secondary source, snippet only. It implies an openAIP account. No account was created. Source (secondary): https://groups.google.com/g/openaip/c/SKj-ym0dqC0. Read: 2027-01-01.
- The SimPlate key would be a server secret in a Worker. It must not ship in a client bundle.

## Attribution

- Attribution wording: **Not confirmed**. It depends on the licence name.
- Decision for SimPlate: keep openAIP attribution visible whenever its layer is shown (PRODUCT_SPEC).

## Offline

- The licence text above suggests sharing in any format is allowed, but offline caching through the API and bundling in downloadable packs are **Not confirmed**. The home page says data is offered in several download formats and as a real-time stream, without naming terms. Source: https://www.openaip.net/. Read: 2027-01-01.

## Enablement

- Blocked until: the owner creates an account (needs owner), the licence name and API terms are read, and quota and attribution wording are recorded.
