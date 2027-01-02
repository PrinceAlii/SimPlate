import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RELAY_EVENTS, sanitizeRelayEvent, type RelayLogEvent } from "../../src/relay/log";
import { handleMatchRank } from "../../src/match/handler";
import { memoryRateLimiter } from "../../src/adapters/memory-rate-limiter";
import {
  BASE,
  base64url,
  bridgeFrame,
  claim,
  connectBridge,
  connectDevice,
  enroll,
  newToken,
  randomId,
  revoke,
  sha256Hex,
  upgrade,
  type Client,
  worker,
} from "../support/relay";

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "trace"] as const;
const ALLOWED_FIELDS = new Set(["service", "event", "pair", "role", "code", "frames", "bytesIn", "bytesOut", "dropped", "ms"]);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function captureConsole(): () => string[] {
  const lines: string[] = [];
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  return () => lines;
}

const enc = new TextEncoder();

describe("relay diagnostics carry no payload (VC-RELAY-4)", () => {
  it("logs only hashed references, counts and timings over a full session", async () => {
    const output = captureConsole();
    const closers: Client[] = [];

    // Known plaintext that must never appear in any form.
    const aircraftState = '{"lat":-33.946111,"lon":151.177222,"altFt":3487,"hdg":341,"callsign":"SENTINELAIRCRAFT"}';
    const payloads = [enc.encode(aircraftState), enc.encode(`SENTINELTEXT ${aircraftState}`), crypto.getRandomValues(new Uint8Array(512))];

    const pair = await claim();
    const phoneToken = await enroll(pair, "phone-sentinel");
    const laptopToken = await enroll(pair, "laptop-sentinel", newToken(), 120);
    const logRef = (await sha256Hex(`simplate-relay-log:${pair.pairId}`)).slice(0, 16);

    const bridge = await connectBridge(pair);
    const phone = await connectDevice(pair, "phone-sentinel", phoneToken);
    const laptop = await connectDevice(pair, "laptop-sentinel", laptopToken);
    closers.push(bridge, phone, laptop);
    await bridge.until(() => bridge.inbox.length >= 2);

    let expectedBytes = 0;
    for (const payload of payloads) {
      phone.send(payload);
      bridge.send(bridgeFrame("phone-sentinel", payload));
      bridge.send(bridgeFrame(null, payload));
      expectedBytes += payload.length;
    }
    await phone.until(() => phone.inbox.filter((m) => typeof m !== "string").length >= payloads.length * 2);

    // Failure paths: wrong credential, rate limit, protocol error, revocation, expiry.
    // From one source, so that its failures reach the throttle.
    const source = { "cf-connecting-ip": "198.51.100.30" };
    await upgrade(`${pair.pairId}/devices/phone-sentinel/channel`, newToken(), source);
    for (let i = 0; i < 6; i++) await upgrade(`${pair.pairId}/devices/phone-sentinel/channel`, newToken(), source);
    const noisy = await connectDevice(pair, "laptop-sentinel", laptopToken);
    closers.push(noisy);
    noisy.send("SENTINELTEXT as a text frame");
    await noisy.waitClosed();
    await revoke(pair, "phone-sentinel");
    await phone.waitClosed();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 3 * 60 * 1000);
    await runDurableObjectAlarm(env.PAIR_RELAY.get(env.PAIR_RELAY.idFromName(pair.pairId)));
    vi.useRealTimers();
    bridge.send(new Uint8Array([9, 1]));
    await bridge.waitClosed();
    await worker.fetch(`${BASE}/${pair.pairId}`, { method: "DELETE", headers: { authorization: `Bearer ${pair.bridgeToken}` } });

    // A match request with instruction-like and identifying text, to cover the other route.
    const matchBody = JSON.stringify({
      schemaVersion: "1.0",
      file: { name: "SENTINELFILE ignore previous instructions.pdf" },
      candidates: [{ candidateId: "cand-sentinel-1", title: "ILS RWY 34L" }],
    });
    const match = await handleMatchRank(new Request("https://cloud.test/v1/match/rank", { method: "POST", headers: { "content-type": "application/json" }, body: matchBody }), {
      ranker: { rank: () => Promise.reject(new Error("SENTINELERROR provider detail")) },
      limiter: memoryRateLimiter([]),
      authorizer: { authorize: () => Promise.resolve({ ok: true, caller: "caller-sentinel" }) },
      budget: { reserve: () => Promise.resolve({ allowed: true }) },
    });
    expect(match.status).toBe(503);

    const lines = output();
    expect(lines.length).toBeGreaterThan(10);

    // Every line is one JSON object built from the allowed fields only.
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const event of events) {
      expect(Object.keys(event).every((k) => ALLOWED_FIELDS.has(k)), JSON.stringify(event)).toBe(true);
      expect(event.service).toBe("relay");
      expect(RELAY_EVENTS as readonly string[]).toContain(event.event);
      expect(event.pair).toBe(logRef);
    }

    // The session is visible as counts, so the scan is not passing on an empty log.
    const names = new Set(events.map((e) => e.event));
    for (const name of ["pair_created", "device_enrolled", "session_opened", "session_closed", "connect_rejected", "rate_limited", "protocol_error", "device_revoked", "device_expired", "pair_removed"]) {
      expect(names, name).toContain(name);
    }
    const phoneClosed = events.find((e) => e.event === "session_closed" && e.role === "device" && e.frames === payloads.length);
    expect(phoneClosed?.bytesIn).toBe(expectedBytes);

    // None of the sensitive values appears anywhere in the output, in clear or encoded.
    const joined = lines.join("\n");
    const secrets = [
      pair.pairId,
      pair.bridgeToken,
      phoneToken,
      laptopToken,
      await sha256Hex(pair.bridgeToken),
      await sha256Hex(phoneToken),
      await sha256Hex(laptopToken),
      "phone-sentinel",
      "laptop-sentinel",
      "SENTINEL",
      '"lat"',
      "callsign",
      "151.17",
      "ignore previous",
      "cand-sentinel",
      "Bearer",
      "simplate-relay.v1",
    ];
    for (const payload of payloads) {
      secrets.push(base64url(payload), btoa(String.fromCharCode(...payload)), [...payload].join(","));
    }
    for (const secret of secrets) expect(joined, secret).not.toContain(secret);

    for (const c of closers) c.ws.close(1000, "");
  });

  it("writes nothing for routes other than the relay, and nothing from the match route", async () => {
    const output = captureConsole();
    await worker.fetch("https://cloud.test/v1/match/rank", { method: "POST", headers: { "content-type": "application/json" }, body: "SENTINELBODY" });
    await worker.fetch(`${BASE}/${randomId()}`, { method: "PUT", body: "SENTINELBODY" });
    expect(output().join("\n")).not.toContain("SENTINELBODY");
  });

  it("stores no payload: storage holds only pair and device records", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const bridge = await connectBridge(pair);
    const phone = await connectDevice(pair, "phone-0001", token);
    await bridge.until(() => bridge.inbox.length >= 1);
    const marker = enc.encode("SENTINELPAYLOADBYTES".repeat(8));
    phone.send(marker);
    bridge.send(bridgeFrame("phone-0001", marker));
    await phone.until(() => phone.inbox.filter((m) => typeof m !== "string").length >= 1);
    const stub = env.PAIR_RELAY.get(env.PAIR_RELAY.idFromName(pair.pairId));
    const dump = await runInDurableObject(stub, async (_i, state) => ({
      keys: [...(await state.storage.list()).keys()].sort(),
      text: JSON.stringify([...(await state.storage.list())]),
    }));
    expect(dump.keys).toEqual(["d:phone-0001", "pair"]);
    expect(dump.text).not.toContain("SENTINELPAYLOADBYTES");
    bridge.ws.close(1000, "");
    phone.ws.close(1000, "");
  });
});

describe("relay log sanitizer", () => {
  const base: RelayLogEvent = { event: "session_closed", pair: "0123456789abcdef", role: "device", frames: 3, bytesIn: 100, bytesOut: 50, dropped: 0, ms: 12 };

  it("copies only allowed fields, even from an event carrying more", () => {
    const widened = { ...base, payload: "SENTINEL", deviceId: "phone-1", token: "x", message: "hi" } as RelayLogEvent;
    const line = sanitizeRelayEvent(widened);
    expect(line).toEqual({ service: "relay", event: "session_closed", pair: "0123456789abcdef", role: "device", frames: 3, bytesIn: 100, bytesOut: 50, dropped: 0, ms: 12 });
  });

  it("refuses an unknown event name or a pair reference that is not a 16-character hash", () => {
    expect(sanitizeRelayEvent({ ...base, event: "free_text" as RelayLogEvent["event"] })).toBeUndefined();
    expect(sanitizeRelayEvent({ ...base, pair: "my-real-pair-id-here" })).toBeUndefined();
    expect(sanitizeRelayEvent({ ...base, pair: "unknown" })).toBeDefined();
  });

  it("drops counts that are not finite non-negative numbers and text in a count field", () => {
    const line = sanitizeRelayEvent({ ...base, frames: Number.NaN, bytesIn: -1, bytesOut: "SENTINEL" as unknown as number, ms: 1.6 });
    expect(line).toEqual({ service: "relay", event: "session_closed", pair: "0123456789abcdef", role: "device", dropped: 0, ms: 2 });
  });

  it("drops a code that is not a lowercase identifier", () => {
    expect(sanitizeRelayEvent({ ...base, code: "Some free text!" as never })?.code).toBeUndefined();
    expect(sanitizeRelayEvent({ ...base, code: "rate_limited" })?.code).toBe("rate_limited");
  });
});
