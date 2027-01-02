# LAN server and relay uplink

Developer note for `BridgeServer` (task 2.5) and `RelayUplink` (bridge side of task 6.2). No pilot-facing text is defined here. Every failure leaves the bridge as a code and a remedy key from `contracts/schemas/errors.schema.json`. Labels and messages belong to the clients and follow `docs/UI_AND_COPY_RULES.md`.

## Listening

- TLS 1.2 and 1.3, HTTP/1.1 only, on one fixed port (default 47651, so a stored address keeps working). No plain HTTP listener.
- Loopback only (`127.0.0.1` and `::1`). A private interface is used only when its address is in `LanServerOptions.LanAddresses` (`--lan-address`). Wildcard, loopback-as-LAN and public addresses are refused at start. Accepted: 10/8, 172.16/12, 192.168/16, 169.254/16, IPv6 fc00::/7 and fe80::/10.
- The certificate is self-signed ECDSA P-256, created once and kept as `bridge-certificate.pfx` in the app data folder (mode 0600 on Unix, inherited ACL on Windows). The PFX has no password, so on Unix a file that group or others can read is made 0600 when it is loaded, and refused if that fails. There is no DPAPI protection and no rotation: a leaked key means every device must pair again after the file is replaced. It is never added to a trust store. An existing file is never replaced: one that cannot be read is an error, because every paired device pinned its fingerprint. The SAN lists `localhost`, `127.0.0.1`, `::1` and the machine name, fixed at creation. Validity is 10 years and expiry is not enforced, because pinned clients compare the fingerprint only.
- The invite carries the SHA-256 fingerprint of that certificate (`PairingService` is built with it, and `BridgeServer` refuses a mismatch).

## Request checks, in order

1. Connections per source address (16) and in all (128), counted before the TLS handshake. Past the total, a new connection takes the place of the oldest connection that has not presented a valid credential, and that one is aborted (`Stats.ConnectionsEvicted`). A connection that has authenticated is never dropped for this, and a new connection is refused only when all of them have. So hosts that hold idle or half-open connections, even from many addresses, cannot keep a paired device out. A source still cannot exceed its own limit.
2. Token bucket per source on every request. The source is the socket peer. `X-Forwarded-For` and `Forwarded` are never read. IPv6 sources are grouped by /64 in the connection and request limiters, with `PrefixLimitMultiplier` (default 4) times the allowance of one IPv4 address, because every device on a home network shares the prefix. The pairing and credential failure counters are not grouped: they count each IPv6 address on its own, so one host cannot lock the others out. Defaults: general burst 120 then 20 a second, redeem burst 5 then one per 10 s, collect burst 20 then 1 a second, socket connects burst 10 then one per 2 s. Over the limit: 429 `rate_limited` with `Retry-After`.
3. `Host` must be `localhost`, an IP address, or a name in `AllowedHostNames` (stops a DNS-rebinding page).
4. `Origin`: absent is a native client. Present must exactly match one entry of `AllowedOrigins`, else 403 `permission_denied`. `null`, several headers, paths and other spellings are refused. The default list is empty.
5. Routing. Unknown path 404, wrong method 405 with `Allow`.

Size limits: headers 16 KiB, request line 4 KiB, body 4 KiB (`413`), control message on the socket 256 bytes. Every response has `nosniff`, `no-store` and a locked-down CSP.

## Endpoints

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/bridge` | none | `{schemaVersion, service, api}`. Reachability only. |
| `POST /v1/pair/redeem` | invite secret | Body `{inviteId, nonce}` or `{manualCode}`, plus `deviceName`, `platform`, `publicKey` and `deviceCommitment` (required for both). 200 `{requestId, claimToken, expiresAt, authenticationSalt}`. |
| `POST /v1/pair/collect` | claim token | Body `{requestId, claimToken, deviceValue?}`. The first call carries `deviceValue`, which reveals the value committed to in redeem. 200 `{deviceId, credential, device}` once, after approval. After the reveal and before approval 403 `device_not_approved` with remedy `retry`. Before the reveal 400 `internal` with remedy `none`. A `deviceValue` that does not match the commitment is 403 `device_not_approved` with remedy `pair_again`. |

Pairing is a commit-reveal exchange, for a QR redeem and a manual-code redeem alike. The device sends a commitment to a random value with its redeem request, the bridge answers with its salt, and the device reveals the value in its first collect request. Only then does the bridge compute the six-digit authentication string, list the request for approval, and accept an approval. The string is derived over the certificate fingerprint, the device's value and the salt, keyed with the pairing secret. `src/SimPlate.Core/Pairing/PAIRING_AUTHENTICATION_STRING.md` has the derivation, the reason for it and test vectors.
| `GET /v1/telemetry` | device credential | WebSocket. See below. |
| `GET /v1/folders` | device credential | `{folders: [{id, name}]}`. |
| `GET /v1/folders/{id}/entries?path=` | device credential | `{entries: [{name, isDirectory, length?, lastModified}]}`. |
| `GET, HEAD /v1/folders/{id}/files/{path}` | device credential | File bytes, `Range` supported, `Content-Disposition: attachment`. |

There is no write, rename or delete. A device credential is `Authorization: Bearer <credential>`, or for a WebSocket the subprotocols `simplate-telemetry.v1, bearer.<credential>`. It is never read from a URL. The server selects `simplate-telemetry.v1` and never echoes the bearer.

## Contracts

Every body below has a schema in `contracts/schemas` and golden files in `contracts/golden` (DR-0010). The TypeScript, Swift and .NET suites run the same files. The host checks each request body and each response it writes against its schema, and `LanContractTests` sends the golden files to a running server.

| Message | Schema |
| --- | --- |
| `POST /v1/pair/redeem` body | `pair-redeem` |
| 200 from redeem | `pair-ticket` |
| `POST /v1/pair/collect` body (poll and reveal) | `pair-collect` |
| 200 from collect | `pair-credential` (its `device` is the `pairing` device) |
| Client text frame on `/v1/telemetry` | `telemetry-control` |
| `GET /v1/folders` | `folder-list` |
| `GET /v1/folders/{id}/entries` | `folder-entries` |

Request schemas describe what the host reads today. Unknown members are ignored and `null` reads as absent. A redeem body with neither an invite nor a manual code is valid here and is answered `invite_expired`. A redeem body without a `deviceCommitment`, or with one that is not the canonical base64url of 32 bytes, is refused as unreadable before the invite is looked at, so it does not spend the invite. `deviceValue` in a collect body may be `null`, which reads as absent. The device name and key rules that the pairing service applies (for example a key of at least 16 characters) are not in the schema, and the service answers them with `internal` and remedy `contact_support`. A body the request check cannot read is `internal` with remedy `none`. A control frame that does not match `telemetry-control` is ignored if it is a JSON object. The host honors `requestFull` whatever `schemaVersion` it carries.

Served types are set in `Program.cs` (`.pdf .png .jpg .jpeg .tif .tiff`). The files themselves are handled by `ChartFileService` (selected folders, link checks, revocation closes open handles, which cuts a transfer in progress).

Error status map: `rate_limited` 429, `invite_expired` 410, `invite_used` 409, `device_not_approved` 401 (credential) or 403 (pairing), `device_revoked` and `permission_denied` 403, `asset_missing` 404, request not readable 400, 413, 415 as `internal` with remedy `none`.

## Telemetry socket

- Text frames, one telemetry contract document each (`TelemetryCodec`). The first is the hub's latest snapshot with `full` set. `{"type":"requestFull"}` queues it again. Every client message, of any type, counts against a burst of 5 then 1 a second, else the socket closes with 4003. Unknown message types are otherwise ignored.
- Delivery is per client, one slot, latest wins (`SnapshotMailbox`). The hub writes into the slot and never waits. A replaced snapshot hands its `event` (slew, teleport, session change, the strongest one) and `full` to its replacement, so a client still resets its trail. Nothing is extrapolated or merged.
- A write that does not finish in `TelemetrySendTimeout` (5 s) aborts the socket. Kernel send buffer is 256 KiB so a stopped client holds little stale data.
- Close codes: 4001 `device_revoked`, 4003 `rate_limited`, 1001 server stopping, 1003 binary frame, 1007 unreadable JSON, 1009 too large. The reason is the error code. Revoking a device closes its sockets at once and clears what was pending.
- At most 16 sockets, 4 per device.

## Developer control

`--developer-control` is for tests. It is off unless given, and the host refuses it together with `--lan-address` (exit code 2). The host has no approval list yet, so this lets a test act as the pilot through standard input, one JSON object per line. Each answer is a line on standard output, like the other diagnostics. The end of standard input stops the host. `src/SimPlate.Host/DeveloperControl.cs` has the commands (`invite`, `pending`, `approve`, `deny`, `revoke`). `approve` takes the string from the caller, so the service checks it as for a pilot. The Swift suite `BridgeHostIntegrationTests` in `apps/ios/SimPlateCore` starts the host this way.

## Relay uplink

Off unless `RelayOptions.Enabled`. It needs an `IRelayPayloadProtector`, and **there is no production implementation** while the end-to-end protocol (DR-0003) is undecided, so the host cannot enable it (`--relay-url` only reports `relay_unavailable`). The uplink hands the protector a snapshot and sends exactly the bytes it returns, so no path puts plaintext aircraft state on the wire. Tests use `InsecureTestOnlyPayloadProtector`, and a test asserts that no type in the host implements the interface.

Protocol (from `services/cloud/README.md`): claim `PUT /relay/v1/pairs/{pairId}` with the hash of the bridge credential, socket `GET .../bridge` with `Authorization: Bearer` and subprotocol `simplate-relay.v1` (the relay answers 400 without it), binary frames `[n][device id][payload]`, presence notices as JSON text. Budget 40 frames and 200 KiB a second, under the relay's 50 and 256 KiB. Reconnect with jittered back-off from 2 s to 60 s, 30 s after 429 or close 4003, and `Retry-After` when given. Claim once per run, again only after a 401. Revocations are forwarded to the relay with retries, and each is recorded in an `IPendingRevocationStore` (`JsonFilePendingRevocationStore`, a file in the app data folder with the same permissions as the certificate) before the relay is asked. It is removed when the relay confirms, or refuses the bridge for good (400, 403). A run starts by sending what an earlier run left, so a restart or an unreachable relay does not leave a revoked device's relay credential valid for up to 30 days. Per answer: 5xx, 429 and no answer are retried with a growing delay and `Retry-After`; 401 makes the bridge claim the pair again and retry; any other answer is retried three times, then the device is set aside for twice the reconnect maximum and tried again, so it does not hold up later revocations. Presence notices from the relay count only for ids the host says it paired (`isKnownDevice`, whether or not remote access is on), and at most 64 are tracked, because the relay is not trusted. The identity (pair id and bridge credential) is a file in the app data folder with the same permissions as the certificate. The pair id and credential must be base64url text of the lengths the relay issues, or the file is refused.

## What a browser client needs (DR-0002, open)

Measured by `tools/spikes/browser-lan/results` (Playwright engines, loopback, not the shipped browsers):

- A page cannot use this server over `wss://` or `https://` until the browser trusts the certificate. Chromium, Firefox and WebKit all fail with an untrusted issuer, and the page cannot accept it. Loopback with a test certificate accepted by the harness worked in all three.
- A page cannot read the certificate, so it cannot pin the fingerprint or compute the pairing authentication string from the certificate it met. For a browser, trust has to come from the certificate chain, not from the QR fingerprint.
- From an `https` origin, `ws://` to loopback is blocked in WebKit (mixed content) and gated by a permission in Chromium (`ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`), and reached the server in Firefox. This server has no plain listener.
- The server side of the browser path is done: exact `Origin` list, preflight for listed origins (with `Access-Control-Allow-Private-Network`), credential in a subprotocol, `Host` check. The hosted origin is not decided, so the list is empty.
- Options for trust, each needing a decision: a certificate from a public CA for a name that resolves to the bridge (needs a name per bridge and a way to keep the key on the machine), a user-installed trust anchor (excluded here), or the loopback connector (DR-0004), which changes what the page talks to.
- The SAN does not contain LAN addresses, which change. A URL by LAN IP would fail the name check in addition to the issuer check.
