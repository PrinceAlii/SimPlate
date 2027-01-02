# Browser LAN spike (task 1.8)

Test page and local WebSocket server for DR-0002 (browser local transport and trust) and DR-0006 (web asset storage). It gathers the evidence behind VC-PLAT-3 to 5 and the storage rows in VC-OFF-4, VC-OFF-5 and VC-WEB-1 to 4. It decides nothing by itself: the decision records stay open until the manual checklist has real-browser results.

| File | Purpose |
| --- | --- |
| `src/server.mjs` | Serves the page and a `/bridge` WebSocket endpoint over http/ws and https/wss. Logs the `Origin` and fetch-metadata headers each request carried. |
| `src/certs.mjs` | Makes the self-signed test certificate with `openssl`. |
| `public/` | Test page: context, permissions, transport matrix, storage probes, quota fill, restart marker. |
| `src/run-engines.mjs` | Runs the page headlessly in Playwright Chromium, Firefox and WebKit. |
| `results/automated-engines.md` | Output of the last engine run. Automated engine results only. |
| `CHECKLIST.md` | Manual test for Chrome, Edge, Firefox and Safari with internet disabled. |

## Safety defaults

- The server binds `127.0.0.1` and `::1`. `--lan` binds all IPv4 interfaces and `--bind-address <ip>` binds one address. Nothing else widens the binding.
- The test certificate is written to `.certs/` (git-ignored), lasts 30 days and is never added to a keychain or trust store. The scripts change no system settings.
- The server accepts any `Origin` on purpose, so it can record what each page sends. Run `--lan` only on a network you trust, and stop it when done.
- `npm run run:engines` uses loopback only. It never binds a LAN address.

## Run

```sh
cd tools/spikes/browser-lan
npm ci --ignore-scripts        # installs ws and playwright
npm test                       # server tests, no browser needed
npm run serve                  # loopback only
npm run serve -- --lan         # LAN, explicit
npm run browsers:install       # once, for the automated run
npm run run:engines            # writes results/automated-engines.{md,json}
```

`npm run serve` prints the page URLs. Default ports: http 5180, https 5143, ws 5181, wss 5144. Use `--http-port`, `--https-port`, `--ws-port` and `--wss-port` to change them.

`npm run browsers:install` downloads the Playwright test engines into this package's `node_modules` (about 1.2 GB with all three), not into the user cache.

## What the automated run covers

Each engine opens the page from these origins, with the bridge on loopback:

| Origin | Purpose |
| --- | --- |
| `http://127.0.0.1`, `http://localhost` | Loopback origin, as served by a connector. |
| `https://localhost` | Loopback https with the test certificate accepted. |
| `https://hosted.test` | Hosted-style origin. Playwright answers the page request, so the origin is https and not loopback. Run with the bridge certificate accepted, with a local network permission granted (Chromium), and with the certificate not accepted. |
| `http://127.0.0.1` marked public | Chromium only. `--ip-address-space-overrides` makes the browser treat the page as public. |
| `http://plain.test` | Non-loopback http: not a secure context. |

For each origin the page tries `ws`, `wss`, and `fetch` to `localhost`, `127.0.0.1` and `[::1]`, then runs the storage probes (quota estimate, persist, IndexedDB blob and buffer, Cache Storage, OPFS on the main thread and in a worker) and a quota fill to a limit.

Limits of these results:

- They come from Playwright builds, headless, with temporary profiles. They say nothing about Chrome, Edge, Firefox or Safari as shipped.
- Headless runs show no permission prompts. The page sees only the outcome.
- Each scenario uses a new temporary profile. Quota and eviction depend on the browser, the profile and free disk space, so do not use these numbers for DR-0006. An ephemeral Playwright context made WebKit fail IndexedDB Blob and OPFS writes that a persistent profile passed, so the runner uses persistent profiles.
- LAN addresses and `.local` names are not exercised. The hosted-style origin is a stand-in that a real hosted site may not match.

## Not covered

Service workers, installed web apps, Windows browsers, and a multi-day idle test for Safari storage. The checklist lists the manual ones.
