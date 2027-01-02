# Adapter protocol

Local protocol between SimBridge Core and an adapter process (design section 3). The SimConnect adapter and the test adapter both speak it. It is not a cross-network contract, and `contracts/` has no schema for the envelope. The telemetry and error documents inside it are the contract documents and are validated against `contracts/schemas` on both ends.

## Transport

Core creates a named pipe with a random name (`CurrentUserOnly`) and starts the adapter with `--pipe <name>`. The adapter connects as a client. One adapter connection exists at a time.

## Frames

4-byte big-endian payload length, then a UTF-8 JSON object. A length of zero or above 262144 closes the connection.

## Messages

| `type` | Direction | Fields |
| --- | --- | --- |
| `hello` | adapter to Core | `protocolVersion` (1), `adapter` (1 to 64 characters, no control characters), `simulator` (optional, `msfs2020` or `msfs2024`). Must be the first message. |
| `heartbeat` | adapter to Core | none. Send at least once per second. |
| `telemetry` | adapter to Core | `telemetry`: a document valid against `telemetry.schema.json`. |
| `fault` | adapter to Core | `error`: a document valid against `errors.schema.json`. Code and remedy only. |
| `requestFull` | Core to adapter | none. The next telemetry document has `full: true`. |
| `shutdown` | Core to adapter | none. Release the simulator connection and exit. |

## Rules

- A restarted adapter uses a new `sessionId`. Within one `sessionId`, `seq` increases with every document. Core drops a document whose `seq` does not increase.
- The adapter keeps sending telemetry while the simulator is paused, and sends `state: disconnected` when the simulator is gone.
- Any malformed frame, unknown type, wrong direction or contract violation ends the connection and the adapter is restarted with backoff.
- The adapter is read-only toward the simulator. Nothing in this protocol writes to it.
