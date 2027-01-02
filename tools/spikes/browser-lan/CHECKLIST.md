# Manual checklist: real browsers, internet disabled

Covers VC-PLAT-3 to 5 (LAN access, secure context, permission) and the storage parts of VC-OFF-4, VC-OFF-5 and VC-WEB-1 to 4. Run it once per browser and operating system. Copy the results block at the end for each run.

Results in `results/automated-engines.md` come from Playwright engine builds. Do not copy them into this checklist or into the support matrix as evidence for a real browser.

## Browsers

| Browser | macOS (dev Mac) | Windows |
| --- | --- | --- |
| Chrome | run | pending |
| Edge | not installed on the dev Mac | pending |
| Firefox | not installed on the dev Mac | pending |
| Safari | run | not applicable |

## Setup

1. Record the browser name and version, OS version, date and tester.
2. Start the server. Use one of these.
   - Loopback rows only: `npm run serve` on the test machine.
   - LAN rows: run `npm run serve -- --lan` on a second machine on the same network (a Windows PC is the closest match to SimBridge), or on the test machine itself. Note the printed `.local` name and private IP address.
3. Disable internet without removing the LAN.
   - Loopback rows: turn Wi-Fi off on the test machine.
   - LAN rows: use a router with its uplink unplugged, or a network with no upstream. Do not change other system settings.
4. Confirm there is no internet: load any public site in a browser tab. It must fail. Write down `navigator.onLine` from the page (shown as "Online flag").
5. Use a new browser profile, or a profile with no site data for these origins. Do not use a private window for the main run.
6. Do not add the test certificate to any keychain or trust store. Where a row needs the https origin, use the browser's own per-site exception. Safari's exception may write a trust setting to the login keychain. If so, remove it in Keychain Access when done, or mark the https rows in Safari "not tested".

## Origins

Open each origin in turn. On each one press **Run all**, wait for "Done", then press **Copy results** and save the JSON.

| Id | Origin | Needs LAN binding | Purpose |
| --- | --- | --- | --- |
| O1 | `http://localhost:5180/` | no | Loopback origin, as a connector would serve it |
| O2 | `http://127.0.0.1:5180/` | no | Loopback by address |
| O3 | `https://localhost:5143/` | no | Loopback https with an untrusted certificate |
| O4 | `https://<name>.local:5143/` | yes | Non-loopback https origin |
| O5 | `http://<name>.local:5180/` | yes | Non-loopback http: expect no secure context |
| O6 | `http://<private-ip>:5180/` | yes | Same as O5 by IP address |

O4 stands in for a hosted page. It is not the same: a hosted page has a public address, and browsers apply local network rules by the page's address space. See "Hosted page" below.

For each run, note beside the results:

- Whether a permission prompt appeared, its exact wording, the page state while it was open, and what you chose.
- Whether a certificate warning appeared for wss or fetch targets. The page cannot show this, so read it from developer tools (Console and Network).
- Any console message about mixed content, local network access or CORS. Copy it as written.

## Transport checks (VC-PLAT-3 to 5)

For each origin, record the page's result for every row of the Transport table.

1. Loopback targets (`localhost`, `127.0.0.1`, `[::1]`) over `ws`, `wss` and `fetch`.
2. LAN targets (`<name>.local`, private IP) over `ws`, `wss` and `fetch`, from O4, O5 and O6, with the server on a second machine.
3. For Chrome and Edge, on any prompt, run twice: allow, then deny. After denying, reload and run again. Record whether the choice persisted and where the browser lets you change it.
4. Compare the **Permissions** table before and after the prompt. Record the permission names the browser accepts.
5. In the server terminal or `/api/log` on the server, confirm the `Origin` header for each accepted WebSocket. Record any request that never reached the server.

### Hosted page

The real hosted origin cannot load with internet disabled. Two ways to cover the case:

- **Cached page.** While online, load the hosted workspace so the browser caches its shell. Go offline, reload it, and use its own connection code against the bridge. This needs the app, so it belongs to WP5, not this spike.
- **Emulation (Chrome and Edge only, optional).** Quit the browser. Start it from Terminal with a throwaway profile and the switch that marks O2 as public:

  ```sh
  open -na "Google Chrome" --args --user-data-dir="$(mktemp -d)" \
    --ip-address-space-overrides=127.0.0.1:5180=public
  ```

  Open `http://127.0.0.1:5180/`. The automated Chromium run shows this switch working in a Playwright build. Whether the shipped browser honors it is not known. If the results match O2, the switch was ignored, so record "not emulated". Delete the throwaway profile afterwards.

## Storage checks (VC-OFF-4, VC-OFF-5, DR-0006)

Use O1 (or the origin the app will use). Repeat on the same origin family the app would run on, because storage is per origin.

1. **Run all.** Record every row in the Storage table, including the quota estimate and whether persistent storage was granted.
2. Change **Write size** to 64 and run **Storage** again. Record any row that fails.
3. Press **Fill until error** with the limit at 256. Record, for each store, the amount written and the error name if one occurred. Press **Clear test data** afterwards. Repeat with limit 2048 only if free disk space is above 10 GiB and the first run reached its limit.
4. Press **Write marker**. Quit the browser completely, reopen it, open the same origin and press **Check marker**. Every store must read Intact. Record any Missing or Corrupt row.
5. Repeat step 4 after a restart of the computer.
6. Repeat step 4 with the browser's site data for the origin removed from its settings, to confirm that **Check marker** reports "No marker" and not "Intact".
7. Safari only: WebKit documents a 7-day cap on script-writable storage after no user interaction with a site (IndexedDB, localStorage, service worker registrations and cache). Write a marker, leave the origin unvisited for 8 days, then check it. Record the result. OPFS is not in the documented list, so note it separately.

Record free disk space before the fill test, and the quota estimate against it. The estimate is not a promise of available space.

## Not covered here

Service worker offline start, installed web apps, reading an existing pack after a browser update, and Windows. Track each as its own case.

## Results block

Copy this for each browser run.

```text
Browser and version:
OS and version:
Date, tester:
Network setup (internet disabled how, LAN how):
Server machine and flags:

Origin (O1..O6): secure context; ws / wss / fetch to loopback; ws / wss / fetch to LAN
Prompt wording, choices, persistence:
Certificate warnings seen:
Console messages (as written):
Storage rows: estimate, persist, IndexedDB Blob/ArrayBuffer, Cache Storage, OPFS main/worker
Fill results per store:
Marker after restart / reboot / site data removed:
Not tested, and why:
```
