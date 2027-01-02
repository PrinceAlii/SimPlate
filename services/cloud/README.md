# SimPlate cloud service

Cloudflare Worker and Durable Objects. Environments, bindings and local test setup: DR-0014. Run `npm test` in this directory (Vitest on Miniflare and workerd, once per Wrangler environment).

## Relay (PairRelay, WP6.2)

One Durable Object per pair. The Worker forwards `/relay/v1/...` to it. The relay authenticates the bridge and each device, then moves binary frames between them. It never reads a payload and depends on no end-to-end protocol (DR-0003 is open).

| Method and path | Caller | Purpose |
| --- | --- | --- |
| `PUT /relay/v1/pairs/{pairId}` | bridge | Claim a pair with `{ "bridgeCredentialHash": "<sha256 hex>" }`. 201 when created, 200 when repeated with the same hash. |
| `DELETE /relay/v1/pairs/{pairId}` | bridge | Close every socket and delete everything the pair stored. |
| `PUT /relay/v1/pairs/{pairId}/devices/{deviceId}` | bridge | Enroll or renew a device with `{ "credentialHash": "<sha256 hex>", "ttlSeconds"?: 60..7776000 }`. Default lifetime 30 days. |
| `DELETE /relay/v1/pairs/{pairId}/devices/{deviceId}` | bridge | Revoke. Closes the device's sockets with 4001 `device_revoked` and keeps a 30-day record so the device learns why. The record keeps the credential hash, so only a caller that presents the revoked credential gets 403 `device_revoked`. Any other caller gets the same 401 as for an unknown device. |
| `GET /relay/v1/pairs/{pairId}/bridge` | bridge | WebSocket uplink. |
| `GET /relay/v1/pairs/{pairId}/devices/{deviceId}/channel` | device | WebSocket channel. |

- **Identifiers.** `pairId` is at least 22 base64url characters (128 bits). A device id is 6 to 64 of `A-Za-z0-9_-`. Credentials are 32 random bytes as base64url. Only SHA-256 hashes are stored. The bridge generates every credential and sends the relay the hash, so the relay never sees a device credential before that device connects.
- **Credential on the socket.** Offer `Sec-WebSocket-Protocol: simplate-relay.v1, bearer.<credential>` (browsers cannot set headers on a WebSocket), or send `Authorization: Bearer <credential>`. Never put it in the URL. The bridge's HTTP calls use `Authorization: Bearer`.
- **Frames.** Binary messages up to 64 KiB. Device sockets carry the payload as is. On the bridge socket each frame starts with one length byte n (0 to 64) and n bytes of ASCII device id, then at least one payload byte. Bridge to relay: n = 0 broadcasts to every connected device, n > 0 addresses one device. Relay to bridge: n > 0 and names the sending device. Frames for an offline peer are dropped. A text message closes the socket with 1003, a malformed bridge frame with 1002, an oversized frame with 1009. The text `ping` gets `pong` from the runtime.
- **Presence.** The relay sends JSON text notices: `{"type":"bridge","online":bool}` to devices and `{"type":"device","deviceId":"...","online":bool}` to the bridge.
- **Close codes.** 4001 `device_revoked`, 4002 `device_not_approved` (credential replaced, expired, or pair removed), 4003 `rate_limited`. The close reason is the error code from `contracts/schemas/errors.schema.json`. Clients map it to authored text.
- **HTTP errors.** Every failure body is `{ schemaVersion, code, remedy }` from the errors contract. 401 `permission_denied` (bridge) or `device_not_approved` (device, including a revoked device id without its credential), 403 `device_revoked` (revoked credential presented), 429 `rate_limited` with `Retry-After`, 400 or 409 `internal` for a rejected request.
- **Expiry.** A credential expires at its `expiresAt`: new connections are refused, open sockets close at the next frame or alarm. A pair whose bridge never connected is deleted after 1 hour. A pair with no bridge for 30 days is deleted.
- **Limits.**
  - **Failed credentials.** The Worker tells the object which source sent each request, as a hash of the pair id and the client address in `x-relay-src` (replacing any value the client sent). The object counts failures per source: 5 per subject (the bridge, or one device id) and 30 in all, in 60 seconds. After that, a failing request from that source gets 429 `rate_limited` with `Retry-After` until the window passes. The credential is checked first, and a valid one is never refused because of earlier failures, from any source. Failures from one source cannot block another source, so knowing a pair id does not let anyone lock the bridge out of revoking a device. The object never stores or logs the source hash. It tracks at most 1,024 sources and drops the oldest past that.
  - **Frames.** Device sockets: 10 frames and 32 KiB per second, with a burst of 40 frames and 256 KiB. Bridge socket: 50 frames and 256 KiB per second, burst 100 frames and 1 MiB. The budget belongs to the bridge or to the device id, not to the socket, so reconnecting does not refill it. Exceeding it closes the socket with 4003.
  - **Connects.** A successful connect costs the bridge or the device id one token: a burst of 10, then one every 6 seconds. Over that, 429 `rate_limited` with `Retry-After`. This bounds the presence notices a reconnecting peer can cause.
  - **Control calls.** Enroll, revoke and remove: 20 burst, one every 2 seconds, for a valid bridge credential.
  - **Before the object.** The Worker limits each client before the request reaches a Durable Object. Claiming a pair needs no credential, so it has its own limit: a burst of 5, then one a minute. A repeated claim of an existing pair counts too. Every other relay request starts a Durable Object for any well-formed pair id, so they share a second limit: a burst of 60, then one a second, sized for a bridge and 16 devices behind one address reconnecting together. Both answer 429 `rate_limited` with `Retry-After`. The client is the address in `cf-connecting-ip`, with an IPv6 address reduced to its /64 prefix. These counters are in Worker memory only and are never logged. A flood from one address can delay that address's own requests, and no other address.
  - At most 16 enrolled devices. Counters in the object are in memory and restart when it is evicted.
- **One socket per role.** A new bridge socket replaces the old one. A new socket for a device replaces that device's old one.

### Diagnostics

`src/relay/log.ts` is the only code that writes to the console. An event holds an event name, the first 16 hex characters of SHA-256 of the pair id, a role, an error code, frame and byte counts, and durations. The sink copies only those fields. `test/worker/relay-logs.test.ts` runs a full session with known plaintext and checks the output for it, for credentials, ids and hashes.

## Match ranking (WP4.4)

`POST /v1/match/rank`, JSON only, 16 KiB at most. Request: `{ schemaVersion: "1.0", file: { name, title?, edition? }, flightAirports?: [ICAO], candidates: [{ candidateId, title, airport?, edition?, procedure?: { type, identifier?, runway?, variant? } }] }` with 1 to 20 candidates, unique ids, no other fields. Response: `{ schemaVersion: "1.0", ranked: [{ candidateId, rank }] }`, ordered and numbered from 1. A `candidateId` must name one chart edition.

The model sits behind `MatchRanker` (`src/match/ports.ts`). Its output is untrusted. The response is built only from entries whose id is in the request. Anything else in the output is dropped, and an unknown or repeated id, or a bad rank, rejects the whole result. Errors: 401 `permission_denied`, 400 `internal` for a rejected request, 400 `unsupported_schema_version`, 413, 415, 429 `rate_limited`, 502 `match_result_invalid`, 503 `match_service_unavailable`. Failure bodies carry `link_manually` where manual linking applies. The Worker binds `unconfiguredRanker` until a Bedrock adapter and credentials exist, so it answers 503 and makes no AWS call. The test mock is in `test/support/mock-ranker.ts` and is not wired into the Worker.

**Who may call, and the spending cap.** No accounts. Each request carries the credential of a device enrolled in a relay pair:

| Header | Value |
| --- | --- |
| `Authorization` | `Bearer <device credential>` |
| `X-SimPlate-Pair` | the pair id |
| `X-SimPlate-Device` | the device id |

The Worker asks the pair's Durable Object (`verifyDevice`, over RPC) whether that credential is the current, unexpired credential of that device. A missing, malformed, wrong, revoked, replaced or expired credential gets 401 `permission_denied` with remedy `link_manually`, before the body is read. An error while checking gets 503 `match_service_unavailable`.

- **Order.** Method, then the per-client limit (counts every request, so guessing is limited), then the caller, then content type, body and validation, then the shared budget, then the model. A request that fails validation spends nothing.
- **Per-client limit.** A burst of 5, then one every 6 seconds, per client, in isolate memory. An IPv6 address counts as its /64. There is no shared in-memory bucket, so anonymous requests cannot use up what authorized callers share.
- **Hard cap.** `MatchBudget`, one Durable Object (binding `MATCH_BUDGET`, name `daily`) shared by every isolate, counts model calls per UTC day: at most 100 in all and 20 per pair. At about US$0.00225 a match (`docs/HOSTING_AND_OPERATIONS.md`, placeholder rates), 100 a day is at most about US$7 in a 31-day month. Both numbers are constants in `src/match/budget.ts`, so no request or variable changes them. A call is spent just before the model is called and is not refunded when the model fails or times out, because it may still be billed. Over the cap, the answer is 429 `rate_limited` with remedy `link_manually` and `Retry-After` set to the seconds until midnight UTC. If the counter cannot be read, the answer is 503 and no model is called. Storage holds the day, the total and a count per hashed pair, and no address. A stored day ahead of the clock keeps counting, and unreadable state counts as a spent day.
- **What the credential proves.** Anyone can create a pair and enroll a device in it, so this keeps out anonymous traffic and gives the cap a caller to count. It does not bound spending. The cap does.

## Provider proxy

Read-only routes that let the web client read weather and network data. `aviationweather.gov` does not permit cross-origin browser requests, and a proxy is the only place to set a user agent and to share one request budget across all users (`docs/providers/weather.md`). Each route calls an adapter in `services/providers` (`@simplate/providers`) and returns the adapter's parsed result, not the provider's document. The VATSIM and IVAO member ids, names and flight plans never leave the adapter.

| Method and path | Purpose |
| --- | --- |
| `GET /v1/providers/weather/metar?ids=YSSY,YMML` | Latest METAR per station. |
| `GET /v1/providers/network/vatsim` | Pilots and staffed ATC positions on VATSIM. |
| `GET /v1/providers/network/ivao` | The same for IVAO. |

- **Input.** Weather takes `ids` only, once: 1 to 20 comma-separated four-character identifiers of letters and digits. Case is normalized to upper case, repeats are removed, and the list is sorted. Any other parameter, an empty entry, a space, or more than 20 entries is a 400 `internal` with remedy `none`. Network routes take no query. Other paths under `/v1/providers/` are 404, other methods 405. `OPTIONS` answers the preflight. Every answer, including errors, carries `access-control-allow-origin: *`, because the data is public and the routes use no cookies or credentials.
- **Upstream.** The Worker never takes a host, URL or header from the client. Fixed hosts: `aviationweather.gov`, `data.vatsim.net`, `api.ivao.aero`, each reachable only by its own adapter over https on port 443. A refused URL or a redirect is a provider failure. The request carries `Accept: application/json` and `User-Agent: SimPlate`, with no cookie, address, origin, version, contact or project value. Responses declared above 32 MiB are refused.
- **Success body.** `{ schemaVersion: "1.0", provider: { id, name, attribution }, stations: [{ icao, fetchedAt, report }] }` for weather, where `report` is the adapter's `MetarReport` or `null` when the provider has none. `{ schemaVersion: "1.0", provider, snapshot }` for a network, where `snapshot` is the adapter's `NetworkSnapshot`. `fetchedAt` is when SimPlate received the data. Clients measure age from `report.observedAt` or `snapshot.feedUpdatedAt`. `rawText` and callsigns are untrusted text: render them as text. The response has `Cache-Control: private, max-age=<seconds of cache left>`. The success bodies have schemas in `contracts/schemas`: `provider-weather.schema.json` for the weather route and `provider-network.schema.json` for both network routes, each with golden files in `contracts/golden`. `test/config/provider-contract.test.ts` checks the Worker's answers against them. Error bodies use `errors.schema.json`.
- **Cache and shared budget.** One Durable Object per provider (`ProviderGate`, binding `PROVIDER_GATE`) holds the cache and the request counter for every client, so all isolates share them. Requests to one provider run one at a time, so concurrent callers cause one upstream request.
  - Weather caches each station for 60 seconds (the descriptor's minimum refresh interval), including "no report". A request asks upstream only for stations that are not cached. The provider allows 100 requests a minute. The budget is a burst of 5, then 30 a minute.
  - VATSIM and IVAO cache the whole feed for 15 seconds and allow one upstream request per 15 seconds, whatever the number of clients and whether the last one succeeded.
  - After an outage (no answer, timeout, 5xx) or a 429, the provider is paused for its minimum interval, or for `Retry-After` up to an hour. A 4xx or an unreadable body about one request pauses nobody.
  - Cache and counter are stored in the object's storage, so they survive eviction. The object holds provider data and counters only. It receives no client address, header or URL.
- **Per-client limit.** 20 requests in a burst, then one every 5 seconds, per client (same client key as the pair claim). Cache hits count, because the Worker cannot tell them apart.
- **Errors.** Only `{ schemaVersion, code, remedy }`. 429 `rate_limited` (client limit or spent shared budget, with `Retry-After`), 503 `provider_unavailable` (provider paused, with `Retry-After`), 502 `provider_unavailable` (the provider failed on this request, `Retry-After` when paused), 500 `internal` (remedy `retry`). No provider text, status or header crosses the Worker.
- **Privacy.** No provider code writes to the console. The client key lives in Worker memory for rate limiting and is not stored, logged or sent upstream. The object stores no client data. A test runs success and failure requests with known sentinels and checks the console, the upstream request and the bodies for them.
- **Tests.** No test calls a live provider. Gate tests inject a scripted fetcher and a clock. Worker tests replace the platform `fetch` and fail on any unscripted call.

## Accounts and sync (WP6.6 to 6.9)

Optional. Pairing, relay and local charts never call these routes. Contracts: `contracts/schemas/auth-*.schema.json`, `account*.schema.json` and `sync-*.schema.json`, with golden files in `contracts/golden` and shared vectors in `contracts/testdata/sync`. The Worker checks every request and every test checks every answer against those files with the interpreter in `src/contracts/validate.ts` (Ajv cannot build code in workerd). `test/config/contract-validator.test.ts` compares it with Ajv on every golden file and on every one-step damage to them. Errors are the shared `{ schemaVersion, code, remedy }` body. Reasons in push results are protocol keys for clients to map to their own text, never text.

| Method and path | Purpose |
| --- | --- |
| `POST /v1/auth/email/start` | Email a one-time code for one `purpose`: `sign_in`, `link`, `unlink` or `delete`. Sign-in needs no session and answers the same for a known and an unknown address. The others need a session, and `unlink` and `delete` need an address of the account. |
| `POST /v1/auth/sign-in` | Prove one identity (emailed code, or VATSIM Connect) and get a session for one device. Creates the account on first use. |
| `POST /v1/auth/sign-out` | End this session. The account and its synced data stay. |
| `GET /v1/account` | Identities and devices. |
| `POST /v1/account/identities` | Link a second method. Needs a fresh `existingProof` of an identity the account has and a proof of the new one. |
| `POST /v1/account/identities/unlink` | Remove a method with a fresh proof of an identity of the account. The last one cannot be removed. |
| `POST /v1/account/delete` | Delete the account. Needs a fresh proof of an identity of the account and `confirm: "delete_account"`. |
| `DELETE /v1/account/devices/{deviceId}` | Revoke a device and its session. |
| `POST /v1/sync/push` | Up to 50 changes from one device. |
| `GET /v1/sync/changes?since=N&limit=N&replica=ID` | Stored changes in server revision order. |
| `GET /v1/sync/flights`, `GET /v1/sync/flights/{flightId}` | Flights as the service holds them, with choice history and unresolved conflicts. |
| `GET /v1/sync/plates` | Flights, document hashes and editions that have live notes. |
| `GET /v1/sync/export` | The account's own content as changes that rebuild it. |

**Identity.** `IdentityVerifier` (`src/accounts/identity.ts`) turns a proof into `{ method, subject }` or null, or rejects with `IdentityUnavailableError`. There is no password. The Worker composes verifiers in `src/routes/accounts.ts`: the email code service (`src/accounts/email-otp.ts`) with `unconfiguredMailer`, and `unconfiguredVerifier` for VATSIM Connect. Both answer 503 `provider_unavailable`, so a deployed Worker issues no code and accepts no proof until mail, VATSIM credentials and the `AUTH_SECRET` Wrangler secret exist. The test implementation (`testVatsimVerifier` in `test/support/accounts.ts`, and a recording mailer) is not importable from `src`. `test/config/deployed-identity.test.ts` walks the import graph from `src/index.ts`, scans `src` for the test marker and checks that no environment has a variable that could switch a test mode on. `test/worker/deployed-accounts.test.ts` sends a test-shaped proof to the real Worker and gets 503.

- **Email codes.** 8 digits, drawn without bias. Valid 10 minutes, once. 5 tries per code, and a try is counted before the comparison so parallel guesses share the limit. A code counts only for the purpose it was issued for, and the email names that purpose. In 15 minutes: 3 codes per address and client, 6 per address from all clients. Per day: 20 per client and 500 in all. The client key is stored as a keyed hash with the challenge, for at most a day. Only an HMAC-SHA-256 of the code is stored, keyed by `AUTH_SECRET` (at least 32 characters). Earlier codes stay valid when a new one is requested, so a stranger cannot cancel the pilot's code. Addresses are ASCII and compared in lower case.
- **Sessions.** A random 256-bit bearer token for one device. Only its SHA-256 is stored. 30 days, no renewal. Signing in again on a device replaces that device's session. At most 10 devices per account. At the limit, devices whose sessions have all expired are removed.
- **Accounts.** Stable random 128-bit ids. At most one identity per method, so at most two. Linking and unlinking need a fresh proof of an existing identity, as deletion does. An identity used by another account is refused (409 `sync_account_mismatch`), and accounts are never merged. **Recovery** is signing in with the other linked method and revoking a lost device from another device. Nothing else recovers an account.
- **Deletion.** Immediate. One batch deletes the account row, which cascades to identities, devices, sessions, flights, versions, annotation elements and the log. A test lists every table and fails when a table with user data is not reached.

**Sync.** The service keeps one ordered log per account. A change gets the next `serverRev` when it is stored, and the order of arrival is the only order. A device's clock (`at`) is data and never decides a winner. The decision and the write are one atomic D1 batch that starts with a guard statement, so a change is never decided on state that another change has since replaced. It is then decided again. A change is stored once for each device and `clientOpId`.

| Change | Rule |
| --- | --- |
| `flight_field` (`title`, `route`, `pins`, `notes`) | Carries the revision it was based on. A different current revision stores it as a `conflict` and applies nothing, so neither text is lost. It stays open until an applied write to the same field names it in `resolves`. A `route` with base 0 creates the flight. |
| `flight_choice`, `flight_choice_restore` | Latest server revision wins. The replaced value stays in `history`. A restore is a new revision that records `restoredFromRev`. Same rules as `applyChoiceEdit` in `packages/domain-ts`, and a test applies the pulled log with that function and compares. A choice cannot be cleared, only changed or restored. |
| `annotation` | Element id is the `opId` of the `add`. An update or removal must name the element's own flight, and an update its page, edition, set and document. Independent ops merge. `remove` is final: later updates are stored and ignored, an add of the same id is refused. An update replaces the element and keeps the scope it was created with. |
| `flight_delete` | Leaves a marker. Versions, elements and the stored bodies of the flight's changes are deleted. Later changes to it are stored as `ignored`. The id is not reused. |

Removing an element deletes the stored bodies of the changes that drew it. An ignored change keeps no body but still counts toward the account's storage. Pulls leave out entries with no body, so clients follow `nextSince` and not contiguous revisions.

**Left for deployment.** The per-client request limits are per isolate and reset when it restarts. A stranger using two or more clients can still use up one address's 6 codes in 15 minutes, and a distributed sender can use up the 500 a day, which stops sign-in for everyone. A shared rate limit (Durable Object or Workers rate limiting binding), a bot check on `/v1/auth/email/start` and an edge rate rule on `/v1/auth/*` are needed before public use.

**Wrong account.** A push carries `replicaAccountId` (the account the local data was last synced with) and optionally `adoption: "approved"`. Unless the id equals the session's account or the request is approved, nothing is stored and the answer is 409 `sync_account_mismatch`. A replica that was never synced needs the approval too. A pull with a `replica` of another account is refused.

**Ownership.** The account id comes from the session only. Every query is scoped by it, and keys are `(account_id, id)`, so two accounts can use the same flight id. Another account's flight answers 404 exactly as a missing one. A change is stored only as the session's device.

**Chart files.** No route takes a file. Bodies are JSON, at most 256 KiB, and no schema has a member that carries bytes (the golden files include refused `pdf` members). A plate is a document hash and an edition. `GET /v1/sync/plates` lets a device without the PDF show that notes exist. The client restores them only when the located file has the same SHA-256 (`locatePdf` in `packages/contracts-ts`, vectors in `contracts/testdata/sync/locate-pdf-vectors.synthetic.json`). The service never holds the PDF.

**Export and import.** Export holds flights (route, title, pins, notes, every kept choice revision), live annotations and unresolved conflicts. It holds no removed annotation, no deleted flight and no file. Annotations on an asset with a row in `asset_rights` where `export = 'deny'` are left out and counted in `withheld`. An asset with no row is a private import and is exported. `changesFromExport` (`packages/contracts-ts`) re-stamps annotations with the importing device and splits into pushes of 50. Import is those pushes with `adoption: "approved"`. Repeating an import stores nothing twice.

**Limits.** 50 changes and 256 KiB per push. 20 MiB per account, counted as 256 bytes for each log row plus kept bodies and stored copies in UTF-8. Deleting a flight or an element may use 1 MiB above that, so a full account can still free space. 200 active flights and 50,000 live elements. Markers of deleted content count only as log bytes. The flight and plate lists page with `after` (`hasMore`, `nextAfter`). A note is at most 20,000 characters, a title 200, a route 500 waypoints and 8 alternates, pins 100, a stroke 2,000 points. Per client and per account request limits are in `src/routes` (per isolate, see Open questions). A push of 50 changes issues up to about 300 D1 queries. Whether that fits the Workers plan's per-request query limit is unchecked, and nothing has run against a real D1.

**Diagnostics.** Nothing in `accounts` or `sync` writes to the console. Tests run full sessions with known sentinels and check that nothing is logged or left behind.

**The email.** The only pilot-visible text this service authors is the sign-in email (`src/accounts/otp-message.ts`): subject "SimPlate sign-in code", then the code, the lifetime and an instruction to ignore it if unasked. Everything else is a code and remedy from the errors contract. The email has not been rendered in a mail client, because no mail provider exists.

**Error codes used.** 401 `permission_denied` / `sign_in` (no, expired or wrong session, wrong code). 403 `permission_denied` / `contact_support` (device limit) or `none` (deletion proof belongs to another account). 409 `sync_account_mismatch` / `sign_in` (replica), `contact_support` (identity used by another account) or `none` (method already linked). 429 `rate_limited`. 503 `provider_unavailable` (no mail, VATSIM or secret), 503 `internal` / `retry` (write contention). 400, 404, 413 and 415 are `internal` / `none`. Clients map the `reason` keys (`base_rev_mismatch`, `flight_deleted`, `limit_reached` and the rest in `sync-push-result.schema.json`) to authored text. No such text exists yet.

### Open questions (accounts and sync)

- **VATSIM Connect is not built.** No verifier exists beyond the interface. Production registration, the redirect URI allow-list, whether PKCE is supported and whether the CID is returned with no optional scope are unchecked. The schema carries `redirectUri` and an optional `codeVerifier` on that assumption. A real verifier must check `redirectUri` against a fixed list and store nothing but the CID.
- **No mail provider.** The email flow is tested with a recording mailer. Sender domain, delivery and the rendered email are open.
- **No dedicated error codes.** Existing codes are reused. A client cannot tell a wrong code from a stale session (both `permission_denied` / `sign_in`), or a device limit from other refusals. New codes would need entries in all three string catalogs.
- **Deletion has no grace period.** Confirm against App Store Guideline 5.1.1(v) and the privacy text. Nothing tells a pilot about deletion until a client does.
- **Accounts with no linked method left cannot be recovered**, and identities cannot be unlinked.
- **Rights lookup is empty.** `asset_rights` is filled by catalog ingestion (task 7.5). Until then every asset counts as a private import, and annotation vectors on catalog charts are exported.
- **Counters are per isolate.** Request limits for sign-in, sync and export count in Worker memory, like the relay and match limits. Code limits are in D1 and are shared.
- **CORS.** Authenticated routes send no CORS headers. A web app on another origin than the API needs an allow-list, not `*`.
- **Size.** Export is one response of up to about 20 MiB. Export and pull speed, D1 write cost and load are unmeasured (VC-OPS-3, DR-0008). Quotas count UTF-16 units of the JSON, not bytes.
- **Migration number.** `0002_accounts_sync.sql` may collide with a parallel migration. Renumber at merge.

## Open questions

- **Match callers can self-enroll.** The credential check above accepts any pair. Creating one costs a claim, limited to 5 per client burst and one a minute, so an attacker can still buy callers slowly, and the daily cap then bounds the spend. Real authentication would need something the service can verify that a client cannot mint, such as an operator-issued signed token or platform attestation. Pilots who use only the LAN have no relay pair, so they get 401 and the manual link flow until the client decides how to enroll them.
- **The daily cap numbers are placeholders.** 100 a day and 20 per pair come from the placeholder Bedrock rates. Revisit them with the real model price and the cost monitor (task 8.6).

- **Counters are per isolate.** The relay limits before the object (claims and other requests), the provider per-client limit and the match per-client limit count in Worker memory. The match spending cap does not: it is shared. Cloudflare can run several isolates for one client, so each counts alone and the real limit is higher under load. A shared counter needs a Durable Object per client or the Workers rate limiting binding, and a `wrangler.jsonc` change for each. The `RateLimiter` port is where it would plug in.
- **No cap on all pair claims together.** The limit is per client. A distributed source, or many clients behind one address, is not bounded as a whole. Unclaimed pairs expire after 1 hour.
- **One client can use a third of the weather budget.** A client can request many different stations within its own limit and spend about 12 of the 30 provider requests a minute. Three such clients exhaust it, and other users then get 429 until it refills.
- **Outbound addresses are shared.** Cloudflare Workers send from addresses shared with other accounts. If `aviationweather.gov` counts per address, its 100 a minute may already be partly used. This cannot be checked from tests.
- **Provider terms are unconfirmed.** `docs/providers/weather.md`, `vatsim.md` and `ivao.md` list open items (terms, attribution, and for IVAO whether a key or user agent is required). Deploying this proxy makes live requests to those providers.
