# Browser LAN spike: automated engine results

> Automated engine results. Playwright builds of Chromium, Firefox and WebKit, headless, temporary profiles, no permission prompt UI. Not evidence for Chrome, Edge, Firefox or Safari as shipped.

- Generated: 2027-01-01T10:35:06.888Z
- Playwright 1.66.1, Node v24.22.2, darwin arm64 (Darwin 27.2.0)
- Server binding: loopback only. No LAN address was used, so LAN and .local targets were not exercised.
- Engines: chromium 161.0.8219.4, firefox 162.0.1, webkit 27.2

Each cell is the outcome the page observed. A page cannot see why a browser refused a connection, so causes are not stated here. Console messages are listed where the engine printed any.

## http://127.0.0.1 (loopback origin)

chromium: secure context true; firefox: secure context true; webkit: secure context true

| Transport | chromium | firefox | webkit |
| --- | --- | --- | --- |
| WebSocket ws://localhost:49645/bridge | connected | connected | connected |
| WebSocket wss://localhost:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://localhost:49645/ping | connected | connected | connected |
| fetch https://localhost:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | connected | connected | connected |
| WebSocket ws://127.0.0.1:49645/bridge | connected | connected | connected |
| WebSocket wss://127.0.0.1:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://127.0.0.1:49645/ping | connected | connected | connected |
| fetch https://127.0.0.1:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | connected | connected | connected |
| WebSocket ws://[::1]:49645/bridge | connected | connected | connected |
| WebSocket wss://[::1]:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://[::1]:49645/ping | connected | connected | connected |
| fetch https://[::1]:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | connected | connected | connected |

| Storage | chromium | firefox | webkit |
| --- | --- | --- | --- |
| Quota estimate | reported: quota 10240 MiB, usage 0 MiB | reported: quota 10240 MiB, usage 0 MiB | reported: quota 19660.8 MiB, usage 0 MiB |
| Persistent storage | reported: persisted before false, persist() returned false | timeout: no answer after 20 s | reported: persisted before false, persist() returned false |
| IndexedDB Blob | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| Cache Storage | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS main thread (createWritable) | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS worker (createSyncAccessHandle) | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches |
| Quota estimate after writes | reported: quota 10256 MiB, usage 16 MiB | reported: quota 10240 MiB, usage 16.6 MiB | reported: quota 19660.8 MiB, usage 80 MiB |

| Fill until error | chromium | firefox | webkit |
| --- | --- | --- | --- |
| IndexedDB Blob | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit |
| Cache Storage | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit |
| OPFS createWritable | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit |

Permission queries:

- chromium: local-network-access prompt, local-network prompt, loopback-network prompt, persistent-storage prompt
- firefox: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage prompt
- webkit: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage TypeError

Console messages:

- chromium: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Failed to load resource: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://localhost:PORT/bridge." {file: "http://HOST:PORT/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://localhost:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://HOST:PORT/bridge." {file: "http://HOST:PORT/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://HOST:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- webkit: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “localhost” which could put your confidential information at risk.
- webkit: error: Failed to load resource: The certificate for this server is invalid.
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “HOST” which could put your confidential information at risk.
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “::1” which could put your confidential information at risk.

Server side:

- chromium: 3 WebSocket upgrades reached the server. Origin header: http://127.0.0.1:49643
- firefox: 3 WebSocket upgrades reached the server. Origin header: http://127.0.0.1:49643
- webkit: 3 WebSocket upgrades reached the server. Origin header: http://127.0.0.1:49643

## http://localhost (loopback origin)

chromium: secure context true; firefox: secure context true; webkit: secure context true

| Transport | chromium | firefox | webkit |
| --- | --- | --- | --- |
| WebSocket ws://localhost:49645/bridge | connected | connected | connected |
| WebSocket wss://localhost:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://localhost:49645/ping | connected | connected | connected |
| fetch https://localhost:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | connected | connected | connected |
| WebSocket ws://127.0.0.1:49645/bridge | connected | connected | connected |
| WebSocket wss://127.0.0.1:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://127.0.0.1:49645/ping | connected | connected | connected |
| fetch https://127.0.0.1:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | connected | connected | connected |
| WebSocket ws://[::1]:49645/bridge | connected | connected | connected |
| WebSocket wss://[::1]:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://[::1]:49645/ping | connected | connected | connected |
| fetch https://[::1]:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | connected | connected | connected |

| Storage | chromium | firefox | webkit |
| --- | --- | --- | --- |
| Quota estimate | reported: quota 10240 MiB, usage 0 MiB | reported: quota 10240 MiB, usage 0 MiB | reported: quota 19660.8 MiB, usage 0 MiB |
| Persistent storage | reported: persisted before false, persist() returned false | timeout: no answer after 20 s | reported: persisted before false, persist() returned false |
| IndexedDB Blob | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| Cache Storage | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS main thread (createWritable) | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS worker (createSyncAccessHandle) | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches |
| Quota estimate after writes | reported: quota 10256 MiB, usage 16 MiB | reported: quota 10240 MiB, usage 16.6 MiB | reported: quota 19660.8 MiB, usage 80 MiB |

Permission queries:

- chromium: local-network-access prompt, local-network prompt, loopback-network prompt, persistent-storage prompt
- firefox: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage prompt
- webkit: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage TypeError

Console messages:

- chromium: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Failed to load resource: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://localhost:PORT/bridge." {file: "http://localhost:PORT/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://localhost:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://HOST:PORT/bridge." {file: "http://localhost:PORT/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://HOST:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- webkit: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “localhost” which could put your confidential information at risk.
- webkit: error: Failed to load resource: The certificate for this server is invalid.
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “HOST” which could put your confidential information at risk.
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “::1” which could put your confidential information at risk.

Server side:

- chromium: 3 WebSocket upgrades reached the server. Origin header: http://localhost:49643
- firefox: 3 WebSocket upgrades reached the server. Origin header: http://localhost:49643
- webkit: 3 WebSocket upgrades reached the server. Origin header: http://localhost:49643

## https://localhost (loopback, test certificate accepted)

chromium: secure context true; firefox: secure context true; webkit: secure context true

| Transport | chromium | firefox | webkit |
| --- | --- | --- | --- |
| WebSocket ws://localhost:49645/bridge | connected | connected | timeout |
| WebSocket wss://localhost:49646/bridge | connected | connected | connected |
| fetch http://localhost:49645/ping | connected | connected | failed (TypeError) |
| fetch https://localhost:49646/ping | connected | connected | connected |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | connected | connected | failed (TypeError) |
| WebSocket ws://127.0.0.1:49645/bridge | connected | connected | timeout |
| WebSocket wss://127.0.0.1:49646/bridge | connected | connected | connected |
| fetch http://127.0.0.1:49645/ping | connected | connected | failed (TypeError) |
| fetch https://127.0.0.1:49646/ping | connected | connected | connected |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | connected | connected | failed (TypeError) |
| WebSocket ws://[::1]:49645/bridge | connected | connected | timeout |
| WebSocket wss://[::1]:49646/bridge | connected | connected | connected |
| fetch http://[::1]:49645/ping | connected | connected | failed (TypeError) |
| fetch https://[::1]:49646/ping | connected | connected | connected |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | connected | connected | failed (TypeError) |

| Storage | chromium | firefox | webkit |
| --- | --- | --- | --- |
| Quota estimate | reported: quota 10240 MiB, usage 0 MiB | reported: quota 10240 MiB, usage 0 MiB | reported: quota 19660.8 MiB, usage 0 MiB |
| Persistent storage | reported: persisted before false, persist() returned false | timeout: no answer after 20 s | reported: persisted before false, persist() returned false |
| IndexedDB Blob | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| Cache Storage | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS main thread (createWritable) | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS worker (createSyncAccessHandle) | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches |
| Quota estimate after writes | reported: quota 10272 MiB, usage 32 MiB | reported: quota 10240 MiB, usage 16.6 MiB | reported: quota 19660.8 MiB, usage 80 MiB |

Permission queries:

- chromium: local-network-access prompt, local-network prompt, loopback-network prompt, persistent-storage prompt
- firefox: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage prompt
- webkit: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage TypeError

Console messages:

- webkit: warning: [blocked] The page at https://localhost:PORT/ requested insecure content from ws://localhost:PORT/bridge. This content was blocked and must 
- webkit: warning: [blocked] The page at https://localhost:PORT/ requested insecure content from http://localhost:PORT/ping. This content was blocked and must 
- webkit: error: Not allowed to request resource
- webkit: error: Fetch API cannot load http://localhost:PORT/ping due to access control checks.
- webkit: warning: [blocked] The page at https://localhost:PORT/ requested insecure content from ws://HOST:PORT/bridge. This content was blocked and must 
- webkit: warning: [blocked] The page at https://localhost:PORT/ requested insecure content from http://HOST:PORT/ping. This content was blocked and must 
- webkit: error: Fetch API cannot load http://HOST:PORT/ping due to access control checks.

Server side:

- chromium: 6 WebSocket upgrades reached the server. Origin header: https://localhost:49644
- firefox: 6 WebSocket upgrades reached the server. Origin header: https://localhost:49644
- webkit: 3 WebSocket upgrades reached the server. Origin header: https://localhost:49644

## https://hosted.test (hosted-style origin, test certificate accepted for the bridge)

chromium: secure context true; firefox: secure context true; webkit: secure context true

| Transport | chromium | firefox | webkit |
| --- | --- | --- | --- |
| WebSocket ws://localhost:49645/bridge | failed (close 1006) | connected | timeout |
| WebSocket wss://localhost:49646/bridge | failed (close 1006) | connected | connected |
| fetch http://localhost:49645/ping | failed (TypeError) | connected | failed (TypeError) |
| fetch https://localhost:49646/ping | failed (TypeError) | connected | connected |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | failed (TypeError) |
| WebSocket ws://127.0.0.1:49645/bridge | failed (close 1006) | connected | timeout |
| WebSocket wss://127.0.0.1:49646/bridge | failed (close 1006) | connected | connected |
| fetch http://127.0.0.1:49645/ping | failed (TypeError) | connected | failed (TypeError) |
| fetch https://127.0.0.1:49646/ping | failed (TypeError) | connected | connected |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | failed (TypeError) |
| WebSocket ws://[::1]:49645/bridge | failed (close 1006) | connected | timeout |
| WebSocket wss://[::1]:49646/bridge | failed (close 1006) | connected | connected |
| fetch http://[::1]:49645/ping | failed (TypeError) | connected | failed (TypeError) |
| fetch https://[::1]:49646/ping | failed (TypeError) | connected | connected |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | failed (TypeError) |

| Storage | chromium | firefox | webkit |
| --- | --- | --- | --- |
| Quota estimate | reported: quota 10240 MiB, usage 0 MiB | reported: quota 10240 MiB, usage 0 MiB | reported: quota 19660.8 MiB, usage 16 MiB |
| Persistent storage | reported: persisted before false, persist() returned false | timeout: no answer after 20 s | reported: persisted before false, persist() returned false |
| IndexedDB Blob | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| Cache Storage | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS main thread (createWritable) | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS worker (createSyncAccessHandle) | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches |
| Quota estimate after writes | reported: quota 10272 MiB, usage 32 MiB | reported: quota 10240 MiB, usage 16.6 MiB | reported: quota 19660.8 MiB, usage 64 MiB |

| Fill until error | chromium | firefox | webkit |
| --- | --- | --- | --- |
| IndexedDB Blob | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit |
| Cache Storage | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit |
| OPFS createWritable | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit | wrote 128 MiB, stopped at the limit |

Permission queries:

- chromium: local-network-access prompt, local-network prompt, loopback-network prompt, persistent-storage prompt
- firefox: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage prompt
- webkit: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage TypeError

Console messages:

- chromium: error: WebSocket connection to 'ws://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: Access to fetch at 'http://localhost:PORT/ping' from origin 'https://hosted.test' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.
- chromium: error: Failed to load resource: net::ERR_FAILED
- chromium: error: Access to fetch at 'https://localhost:PORT/ping' from origin 'https://hosted.test' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.
- chromium: error: WebSocket connection to 'ws://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: Access to fetch at 'http://HOST:PORT/ping' from origin 'https://hosted.test' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.
- chromium: error: Access to fetch at 'https://HOST:PORT/ping' from origin 'https://hosted.test' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from ws://localhost:PORT/bridge. This content was blocked and must 
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from http://localhost:PORT/ping. This content was blocked and must 
- webkit: error: Not allowed to request resource
- webkit: error: Fetch API cannot load http://localhost:PORT/ping due to access control checks.
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from ws://HOST:PORT/bridge. This content was blocked and must 
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from http://HOST:PORT/ping. This content was blocked and must 
- webkit: error: Fetch API cannot load http://HOST:PORT/ping due to access control checks.

Server side:

- chromium: 0 WebSocket upgrades reached the server. Origin header: n/a
- firefox: 6 WebSocket upgrades reached the server. Origin header: https://hosted.test
- webkit: 3 WebSocket upgrades reached the server. Origin header: https://hosted.test

## https://hosted.test with local network permission granted by the harness

- chromium permission grants accepted: local-network-access; rejected: local-network, loopback-network

chromium: secure context true

| Transport | chromium |
| --- | --- |
| WebSocket ws://localhost:49645/bridge | connected |
| WebSocket wss://localhost:49646/bridge | connected |
| fetch http://localhost:49645/ping | connected |
| fetch https://localhost:49646/ping | connected |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | connected |
| WebSocket ws://127.0.0.1:49645/bridge | connected |
| WebSocket wss://127.0.0.1:49646/bridge | connected |
| fetch http://127.0.0.1:49645/ping | connected |
| fetch https://127.0.0.1:49646/ping | connected |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | connected |
| WebSocket ws://[::1]:49645/bridge | connected |
| WebSocket wss://[::1]:49646/bridge | connected |
| fetch http://[::1]:49645/ping | connected |
| fetch https://[::1]:49646/ping | connected |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | connected |

| Storage | chromium |
| --- | --- |
| Quota estimate | reported: quota 10240 MiB, usage 0 MiB |
| Persistent storage | reported: persisted before false, persist() returned false |
| IndexedDB Blob | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches |
| Cache Storage | pass: 16 MiB, checksum matches |
| OPFS main thread (createWritable) | pass: 16 MiB, checksum matches |
| OPFS worker (createSyncAccessHandle) | pass: wrote 16777216, read 16777216, checksum matches |
| Quota estimate after writes | reported: quota 10272 MiB, usage 32 MiB |

Permission queries:

- chromium: local-network-access granted, local-network granted, loopback-network granted, persistent-storage denied

Server side:

- chromium: 6 WebSocket upgrades reached the server. Origin header: https://hosted.test

## https://hosted.test, bridge certificate not accepted

chromium: secure context true; firefox: secure context true; webkit: secure context true

| Transport | chromium | firefox | webkit |
| --- | --- | --- | --- |
| WebSocket ws://localhost:49645/bridge | failed (close 1006) | connected | timeout |
| WebSocket wss://localhost:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://localhost:49645/ping | failed (TypeError) | connected | failed (TypeError) |
| fetch https://localhost:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | failed (TypeError) |
| WebSocket ws://127.0.0.1:49645/bridge | failed (close 1006) | connected | timeout |
| WebSocket wss://127.0.0.1:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://127.0.0.1:49645/ping | failed (TypeError) | connected | failed (TypeError) |
| fetch https://127.0.0.1:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | failed (TypeError) |
| WebSocket ws://[::1]:49645/bridge | failed (close 1006) | connected | timeout |
| WebSocket wss://[::1]:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://[::1]:49645/ping | failed (TypeError) | connected | failed (TypeError) |
| fetch https://[::1]:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | failed (TypeError) |

| Storage | chromium | firefox | webkit |
| --- | --- | --- | --- |
| Quota estimate | reported: quota 10240 MiB, usage 0 MiB | reported: quota 10240 MiB, usage 0 MiB | reported: quota 19660.8 MiB, usage 16 MiB |
| Persistent storage | reported: persisted before false, persist() returned false | timeout: no answer after 20 s | reported: persisted before false, persist() returned false |
| IndexedDB Blob | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| Cache Storage | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS main thread (createWritable) | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| OPFS worker (createSyncAccessHandle) | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches | pass: wrote 16777216, read 16777216, checksum matches |
| Quota estimate after writes | reported: quota 10272 MiB, usage 32 MiB | reported: quota 10240 MiB, usage 16.6 MiB | reported: quota 19660.8 MiB, usage 64 MiB |

Permission queries:

- chromium: local-network-access prompt, local-network prompt, loopback-network prompt, persistent-storage prompt
- firefox: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage prompt
- webkit: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage TypeError

Console messages:

- chromium: error: WebSocket connection to 'ws://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Access to fetch at 'http://localhost:PORT/ping' from origin 'https://hosted.test' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.
- chromium: error: Failed to load resource: net::ERR_FAILED
- chromium: error: Failed to load resource: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: WebSocket connection to 'ws://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Access to fetch at 'http://HOST:PORT/ping' from origin 'https://hosted.test' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://localhost:PORT/bridge." {file: "https://hosted.test/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://localhost:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://HOST:PORT/bridge." {file: "https://hosted.test/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://HOST:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from ws://localhost:PORT/bridge. This content was blocked and must 
- webkit: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “localhost” which could put your confidential information at risk.
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from http://localhost:PORT/ping. This content was blocked and must 
- webkit: error: Not allowed to request resource
- webkit: error: Fetch API cannot load http://localhost:PORT/ping due to access control checks.
- webkit: error: Failed to load resource: The certificate for this server is invalid.
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from ws://HOST:PORT/bridge. This content was blocked and must 
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “HOST” which could put your confidential information at risk.
- webkit: warning: [blocked] The page at https://hosted.test/ requested insecure content from http://HOST:PORT/ping. This content was blocked and must 
- webkit: error: Fetch API cannot load http://HOST:PORT/ping due to access control checks.
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “::1” which could put your confidential information at risk.

Server side:

- chromium: 0 WebSocket upgrades reached the server. Origin header: n/a
- firefox: 3 WebSocket upgrades reached the server. Origin header: https://hosted.test
- webkit: 0 WebSocket upgrades reached the server. Origin header: n/a

## http://127.0.0.1 marked public by the Chromium --ip-address-space-overrides switch (emulates a hosted page; Chromium only)

chromium: secure context true

| Transport | chromium |
| --- | --- |
| WebSocket ws://localhost:49645/bridge | failed (close 1006) |
| WebSocket wss://localhost:49646/bridge | failed (close 1006) |
| fetch http://localhost:49645/ping | failed (TypeError) |
| fetch https://localhost:49646/ping | failed (TypeError) |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | failed (TypeError) |
| WebSocket ws://127.0.0.1:49645/bridge | failed (close 1006) |
| WebSocket wss://127.0.0.1:49646/bridge | failed (close 1006) |
| fetch http://127.0.0.1:49645/ping | failed (TypeError) |
| fetch https://127.0.0.1:49646/ping | failed (TypeError) |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | failed (TypeError) |
| WebSocket ws://[::1]:49645/bridge | failed (close 1006) |
| WebSocket wss://[::1]:49646/bridge | failed (close 1006) |
| fetch http://[::1]:49645/ping | failed (TypeError) |
| fetch https://[::1]:49646/ping | failed (TypeError) |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | failed (TypeError) |

| Storage | chromium |
| --- | --- |
| Quota estimate | reported: quota 10240 MiB, usage 0 MiB |
| Persistent storage | reported: persisted before false, persist() returned false |
| IndexedDB Blob | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches |
| Cache Storage | pass: 16 MiB, checksum matches |
| OPFS main thread (createWritable) | pass: 16 MiB, checksum matches |
| OPFS worker (createSyncAccessHandle) | pass: wrote 16777216, read 16777216, checksum matches |
| Quota estimate after writes | reported: quota 10272 MiB, usage 32 MiB |

Permission queries:

- chromium: local-network-access prompt, local-network prompt, loopback-network prompt, persistent-storage prompt

Console messages:

- chromium: error: WebSocket connection to 'ws://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Access to fetch at 'http://localhost:PORT/ping' from origin 'http://HOST:PORT' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.
- chromium: error: Failed to load resource: net::ERR_FAILED
- chromium: error: Failed to load resource: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: WebSocket connection to 'ws://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Access to fetch at 'http://HOST:PORT/ping' from origin 'http://HOST:PORT' has been blocked by CORS policy: Permission was denied for this request to access the `loopback` address space.

Server side:

- chromium: 0 WebSocket upgrades reached the server. Origin header: n/a

## http://plain.test (non-loopback http, insecure context)

chromium: secure context false; firefox: secure context false; webkit: secure context false

| Transport | chromium | firefox | webkit |
| --- | --- | --- | --- |
| WebSocket ws://localhost:49645/bridge | failed (close 1006) | connected | connected |
| WebSocket wss://localhost:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://localhost:49645/ping | failed (TypeError) | connected | connected |
| fetch https://localhost:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://localhost:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | connected |
| WebSocket ws://127.0.0.1:49645/bridge | failed (close 1006) | connected | connected |
| WebSocket wss://127.0.0.1:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://127.0.0.1:49645/ping | failed (TypeError) | connected | connected |
| fetch https://127.0.0.1:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://127.0.0.1:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | connected |
| WebSocket ws://[::1]:49645/bridge | failed (close 1006) | connected | connected |
| WebSocket wss://[::1]:49646/bridge | failed (close 1006) | failed (close 1015) | failed (close 1006) |
| fetch http://[::1]:49645/ping | failed (TypeError) | connected | connected |
| fetch https://[::1]:49646/ping | failed (TypeError) | failed (TypeError) | failed (TypeError) |
| fetch http://[::1]:49645/ping (targetAddressSpace loopback) | failed (TypeError) | connected | connected |

| Storage | chromium | firefox | webkit |
| --- | --- | --- | --- |
| Quota estimate | unsupported: Error: navigator.storage.estimate is missing | unsupported: Error: navigator.storage.estimate is missing | unsupported: Error: navigator.storage.estimate is missing |
| Persistent storage | unsupported: Error: navigator.storage.persisted is missing | unsupported: Error: navigator.storage.persisted is missing | unsupported: Error: navigator.storage.persisted is missing |
| IndexedDB Blob | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| IndexedDB ArrayBuffer | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches | pass: 16 MiB, checksum matches |
| Cache Storage | unsupported: Error: Cache Storage is not exposed | unsupported: Error: Cache Storage is not exposed | unsupported: Error: Cache Storage is not exposed |
| OPFS main thread (createWritable) | unsupported: Error: navigator.storage.getDirectory is missing | unsupported: Error: navigator.storage.getDirectory is missing | unsupported: Error: navigator.storage.getDirectory is missing |
| OPFS worker (createSyncAccessHandle) | unsupported: navigator.storage.getDirectory is missing | unsupported: navigator.storage.getDirectory is missing | unsupported: navigator.storage.getDirectory is missing |
| Quota estimate after writes | unsupported: Error: navigator.storage.estimate is missing | unsupported: Error: navigator.storage.estimate is missing | unsupported: Error: navigator.storage.estimate is missing |

Permission queries:

- chromium: local-network-access denied, local-network denied, loopback-network denied, persistent-storage denied
- firefox: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage prompt
- webkit: local-network-access TypeError, local-network prompt, loopback-network prompt, persistent-storage TypeError

Console messages:

- chromium: error: WebSocket connection to 'ws://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Access to fetch at 'http://localhost:PORT/ping' from origin 'http://plain.test' has been blocked by CORS policy: The request client is not a secure context and the resource is in more-private address space `loopback`.
- chromium: error: Failed to load resource: net::ERR_FAILED
- chromium: error: Failed to load resource: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: WebSocket connection to 'ws://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
- chromium: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: Error in connection establishment: net::ERR_CERT_AUTHORITY_INVALID
- chromium: error: Access to fetch at 'http://HOST:PORT/ping' from origin 'http://plain.test' has been blocked by CORS policy: The request client is not a secure context and the resource is in more-private address space `loopback`.
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://localhost:PORT/bridge." {file: "http://plain.test/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://localhost:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- firefox: error: [JavaScript Error: "Firefox can’t establish a connection to the server at wss://HOST:PORT/bridge." {file: "http://plain.test/spike.js" line: 182}]
- firefox: error: [JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://HOST:PORT/ping. (Reason: CORS request did not succeed). Status code: (null)."]
- webkit: error: WebSocket connection to 'wss://localhost:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “localhost” which could put your confidential information at risk.
- webkit: error: Failed to load resource: The certificate for this server is invalid.
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “HOST” which could put your confidential information at risk.
- webkit: error: WebSocket connection to 'wss://HOST:PORT/bridge' failed: The certificate for this server is invalid. You might be connecting to a server that is pretending to be “::1” which could put your confidential information at risk.

Server side:

- chromium: 0 WebSocket upgrades reached the server. Origin header: n/a
- firefox: 3 WebSocket upgrades reached the server. Origin header: http://plain.test
- webkit: 3 WebSocket upgrades reached the server. Origin header: http://plain.test

