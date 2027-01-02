import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorBody } from "../../src/errors";
import { errorContractViolations } from "../support/contract";
import {
  BASE,
  Client,
  bridgeFrame,
  claim,
  connectBridge,
  connectDevice,
  enroll,
  newToken,
  randomId,
  revoke,
  sha256Hex,
  splitFromRelay,
  upgrade,
  type Pair,
  worker,
} from "../support/relay";

const DAY_MS = 24 * 60 * 60 * 1000;
const bytes = (...values: number[]) => new Uint8Array(values);
/** Not valid UTF-8 and not JSON, like a ciphertext frame. */
const CIPHERTEXT = bytes(0xff, 0xfe, 0x00, 0x01, 0x9c, 0x7b, 0x22, 0x80, 0xc3, 0x28);

const clients: Client[] = [];
function track(client: Client): Client {
  clients.push(client);
  return client;
}

afterEach(() => {
  vi.useRealTimers();
  for (const c of clients.splice(0)) {
    try {
      c.ws.close(1000, "");
    } catch {
      // Already closed.
    }
  }
});

function stubFor(pair: Pair) {
  return env.PAIR_RELAY.get(env.PAIR_RELAY.idFromName(pair.pairId));
}

async function expectError(res: Response, status: number, code: Parameters<typeof errorBody>[0]) {
  expect(res.status).toBe(status);
  const body = await res.json();
  expect(body).toEqual(errorBody(code));
  expect(errorContractViolations(body)).toEqual([]);
}

/** A pair with a connected bridge and two enrolled, connected devices. */
async function session() {
  const pair = await claim();
  const tokens = { "phone-0001": await enroll(pair, "phone-0001"), "laptop-0001": await enroll(pair, "laptop-0001") };
  const bridge = track(await connectBridge(pair));
  const phone = track(await connectDevice(pair, "phone-0001", tokens["phone-0001"]));
  const laptop = track(await connectDevice(pair, "laptop-0001", tokens["laptop-0001"]));
  await bridge.until(() => bridge.inbox.length >= 2);
  await phone.until(() => phone.inbox.length >= 1);
  await laptop.until(() => laptop.inbox.length >= 1);
  bridge.inbox.length = 0;
  phone.inbox.length = 0;
  laptop.inbox.length = 0;
  return { pair, tokens, bridge, phone, laptop };
}

describe("PairRelay claim", () => {
  it("creates a pair once, accepts a repeat with the same credential and refuses another", async () => {
    const bridgeToken = newToken();
    const pairId = randomId();
    const body = JSON.stringify({ bridgeCredentialHash: await sha256Hex(bridgeToken) });
    const first = await worker.fetch(`${BASE}/${pairId}`, { method: "PUT", body });
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ created: true });
    const again = await worker.fetch(`${BASE}/${pairId}`, { method: "PUT", body });
    expect(again.status).toBe(200);
    const other = await worker.fetch(`${BASE}/${pairId}`, {
      method: "PUT",
      body: JSON.stringify({ bridgeCredentialHash: await sha256Hex(newToken()) }),
    });
    await expectError(other, 403, "permission_denied");
  });

  it("rejects malformed claims with an error body from the contract", async () => {
    for (const body of ["", "not json", "[]", "{}", '{"bridgeCredentialHash":"abc"}', `{"bridgeCredentialHash":"${"a".repeat(64)}","extra":1}`]) {
      await expectError(await worker.fetch(`${BASE}/${randomId()}`, { method: "PUT", body }), 400, "internal");
    }
    const big = JSON.stringify({ bridgeCredentialHash: "a".repeat(64), pad: "x".repeat(2000) });
    await expectError(await worker.fetch(`${BASE}/${randomId()}`, { method: "PUT", body: big }), 400, "internal");
  });

  it("stores credential hashes only", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const dump = await runInDurableObject(stubFor(pair), async (_i, state) => JSON.stringify([...(await state.storage.list())]));
    expect(dump).toContain(await sha256Hex(pair.bridgeToken));
    expect(dump).toContain(await sha256Hex(token));
    expect(dump).not.toContain(pair.bridgeToken);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(pair.pairId);
  });

  it("answers unknown paths and wrong methods without creating an object", async () => {
    expect((await worker.fetch(`${BASE}/short`, { method: "PUT", body: "{}" })).status).toBe(404);
    expect((await worker.fetch(`${BASE}/${randomId()}/nothing`)).status).toBe(404);
    const wrong = await worker.fetch(`${BASE}/${randomId()}`, { method: "GET" });
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("PUT, DELETE");
  });
});

describe("PairRelay authentication", () => {
  it("requires the bridge credential to enroll and revoke", async () => {
    const pair = await claim();
    const url = `${BASE}/${pair.pairId}/devices/phone-0001`;
    const body = JSON.stringify({ credentialHash: await sha256Hex(newToken()) });
    await expectError(await worker.fetch(url, { method: "PUT", body }), 401, "permission_denied");
    await expectError(await worker.fetch(url, { method: "PUT", body, headers: { authorization: `Bearer ${newToken()}` } }), 401, "permission_denied");
    await expectError(await worker.fetch(url, { method: "DELETE" }), 401, "permission_denied");
    const ok = await worker.fetch(url, { method: "PUT", body, headers: { authorization: `Bearer ${pair.bridgeToken}` } });
    expect(ok.status).toBe(201);
    expect(errorContractViolations({ schemaVersion: "1.0", code: "internal", remedy: "none" })).toEqual([]);
  });

  it("refuses a bridge socket with a wrong or missing credential", async () => {
    const pair = await claim();
    await expectError(await upgrade(`${pair.pairId}/bridge`, newToken()), 401, "permission_denied");
    await expectError(await upgrade(`${pair.pairId}/bridge`, null), 401, "permission_denied");
    await expectError(await upgrade(`${pair.pairId}/bridge`, "short"), 401, "permission_denied");
  });

  it("requires the relay subprotocol and a WebSocket upgrade", async () => {
    const pair = await claim();
    const noProtocol = await worker.fetch(`${BASE}/${pair.pairId}/bridge`, {
      headers: { upgrade: "websocket", authorization: `Bearer ${pair.bridgeToken}` },
    });
    await expectError(noProtocol, 400, "internal");
    expect((await worker.fetch(`${BASE}/${pair.pairId}/bridge`)).status).toBe(426);
  });

  it("accepts the credential in an Authorization header for non-browser clients", async () => {
    const pair = await claim();
    const res = await worker.fetch(`${BASE}/${pair.pairId}/bridge`, {
      headers: { upgrade: "websocket", "sec-websocket-protocol": "simplate-relay.v1", authorization: `Bearer ${pair.bridgeToken}` },
    });
    expect(res.status).toBe(101);
    expect(res.headers.get("sec-websocket-protocol")).toBe("simplate-relay.v1");
    track(new Client(res.webSocket as WebSocket));
  });

  it("refuses devices that are unknown, use the wrong credential or belong to another pair", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    await expectError(await upgrade(`${pair.pairId}/devices/phone-0001/channel`, newToken()), 401, "device_not_approved");
    await expectError(await upgrade(`${pair.pairId}/devices/nobody-0001/channel`, token), 401, "device_not_approved");
    const other = await claim();
    await expectError(await upgrade(`${other.pairId}/devices/phone-0001/channel`, token), 401, "device_not_approved");
    // The pair's own device still connects.
    track(await connectDevice(pair, "phone-0001", token));
  });

  it("refuses a device on the bridge endpoint and the bridge credential on a device endpoint", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    await expectError(await upgrade(`${pair.pairId}/bridge`, token), 401, "permission_denied");
    await expectError(await upgrade(`${pair.pairId}/devices/phone-0001/channel`, pair.bridgeToken), 401, "device_not_approved");
  });
});

describe("PairRelay routing", () => {
  it("forwards a device frame to the bridge with the device id, byte for byte", async () => {
    const { bridge, phone, laptop } = await session();
    phone.send(CIPHERTEXT);
    const { deviceId, payload } = splitFromRelay(await bridge.nextBytes());
    expect(deviceId).toBe("phone-0001");
    expect([...payload]).toEqual([...CIPHERTEXT]);
    expect(await laptop.quiet()).toEqual([]);
  });

  it("forwards a bridge frame to the addressed device only", async () => {
    const { bridge, phone, laptop } = await session();
    bridge.send(bridgeFrame("laptop-0001", CIPHERTEXT));
    expect([...(await laptop.nextBytes())]).toEqual([...CIPHERTEXT]);
    expect(await phone.quiet()).toEqual([]);
  });

  it("broadcasts a frame with an empty address to every connected device", async () => {
    const { bridge, phone, laptop } = await session();
    bridge.send(bridgeFrame(null, CIPHERTEXT));
    expect([...(await phone.nextBytes())]).toEqual([...CIPHERTEXT]);
    expect([...(await laptop.nextBytes())]).toEqual([...CIPHERTEXT]);
  });

  it("passes any bytes, including text that looks like aircraft state, without reading them", async () => {
    const { bridge, phone } = await session();
    const lookalike = new TextEncoder().encode('{"lat":-33.94,"lon":151.17,"altFt":3500}');
    for (const payload of [lookalike, bytes(0), new Uint8Array(60 * 1024).fill(0xab)]) {
      bridge.send(bridgeFrame("phone-0001", payload));
      expect([...(await phone.nextBytes())]).toEqual([...payload]);
    }
  });

  it("drops frames for an offline device and from a device when the bridge is offline", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const bridge = track(await connectBridge(pair));
    bridge.send(bridgeFrame("phone-0001", CIPHERTEXT));
    expect(await bridge.quiet()).toEqual([]);
    bridge.ws.close(1000, "");
    await bridge.waitClosed();
    const phone = track(await connectDevice(pair, "phone-0001", token));
    expect(await phone.nextJson()).toEqual({ type: "bridge", online: false });
    phone.send(CIPHERTEXT);
    expect(await phone.quiet()).toEqual([]);
    expect(phone.closed).toBeUndefined();
  });

  it("reports presence to both sides as control notices", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const phone = track(await connectDevice(pair, "phone-0001", token));
    expect(await phone.nextJson()).toEqual({ type: "bridge", online: false });

    const bridge = track(await connectBridge(pair));
    expect(await bridge.nextJson()).toEqual({ type: "device", deviceId: "phone-0001", online: true });
    expect(await phone.nextJson()).toEqual({ type: "bridge", online: true });

    phone.ws.close(1000, "");
    expect(await bridge.nextJson()).toEqual({ type: "device", deviceId: "phone-0001", online: false });
  });

  it("answers the keepalive without involving the handler", async () => {
    const { phone } = await session();
    phone.send("ping");
    expect(await phone.next()).toBe("pong");
  });

  it("replaces an older bridge socket and an older socket of the same device", async () => {
    const { pair, tokens, bridge, phone } = await session();
    const newer = track(await connectBridge(pair));
    expect((await bridge.waitClosed()).code).toBe(1000);
    const phoneAgain = track(await connectDevice(pair, "phone-0001", tokens["phone-0001"]));
    expect((await phone.waitClosed()).code).toBe(1000);
    phoneAgain.send(CIPHERTEXT);
    await newer.until(() => newer.inbox.some((m) => typeof m !== "string"));
  });

  it("closes a socket that sends text, an oversized frame or a malformed bridge frame", async () => {
    const text = await session();
    text.phone.send("hello");
    expect((await text.phone.waitClosed()).code).toBe(1003);

    const big = await session();
    big.phone.send(new Uint8Array(64 * 1024 + 1));
    expect((await big.phone.waitClosed()).code).toBe(1009);

    // Empty frame, no payload, id longer than the frame, id longer than 64 bytes, id with bad characters.
    for (const bad of [bytes(), bytes(0), bytes(5, 1, 2), bytes(65, ...new Array<number>(66).fill(0x61)), bytes(2, 0x20, 0x21, 1)]) {
      const s = await session();
      s.bridge.send(bad);
      expect((await s.bridge.waitClosed()).code, `frame ${[...bad].join(",")}`).toBe(1002);
    }
  });

  it("removes the pair: closes every socket and deletes all stored data", async () => {
    const { pair, bridge, phone, laptop } = await session();
    const res = await worker.fetch(`${BASE}/${pair.pairId}`, { method: "DELETE", headers: { authorization: `Bearer ${pair.bridgeToken}` } });
    expect(res.status).toBe(204);
    expect((await phone.waitClosed()).reason).toBe("device_not_approved");
    expect((await laptop.waitClosed()).code).toBe(4002);
    expect((await bridge.waitClosed()).code).toBe(1000);
    const keys = await runInDurableObject(stubFor(pair), async (_i, state) => [...(await state.storage.list()).keys()]);
    expect(keys).toEqual([]);
    await expectError(await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken), 401, "permission_denied");
  });
});

describe("PairRelay revocation", () => {
  it("closes the device's socket, deletes its credential and refuses later connections", async () => {
    const { pair, tokens, bridge, phone, laptop } = await session();
    const res = await revoke(pair, "phone-0001");
    expect(res.status).toBe(204);

    expect(await phone.waitClosed()).toEqual({ code: 4001, reason: "device_revoked" });
    expect(await bridge.nextJson()).toEqual({ type: "device", deviceId: "phone-0001", online: false });
    expect(laptop.closed).toBeUndefined();

    await expectError(await upgrade(`${pair.pairId}/devices/phone-0001/channel`, tokens["phone-0001"]), 403, "device_revoked");

    // The record stays as a revoked one. It keeps the hash (never the credential) so that only the holder of the
    // revoked credential is told why it was refused.
    const records = await runInDurableObject(stubFor(pair), async (_i, state) => Object.fromEntries(await state.storage.list({ prefix: "d:" })));
    expect(records["d:phone-0001"]).toMatchObject({ state: "revoked", hash: await sha256Hex(tokens["phone-0001"]) });
    expect(records["d:laptop-0001"]).toMatchObject({ state: "active" });
    expect(JSON.stringify(records)).not.toContain(tokens["phone-0001"]);
  });

  it("does not deliver later bridge frames to a revoked device", async () => {
    const { pair, bridge, phone, laptop } = await session();
    await revoke(pair, "phone-0001");
    await phone.waitClosed();
    bridge.inbox.length = 0;
    bridge.send(bridgeFrame(null, CIPHERTEXT));
    expect([...(await laptop.nextBytes())]).toEqual([...CIPHERTEXT]);
    expect(phone.inbox.filter((m) => typeof m !== "string")).toEqual([]);
  });

  it("lets the bridge enroll the same device again with a new credential", async () => {
    const { pair } = await session();
    await revoke(pair, "phone-0001");
    const token = await enroll(pair, "phone-0001");
    track(await connectDevice(pair, "phone-0001", token));
  });

  it("closes a live device when the bridge replaces its credential", async () => {
    const { pair, phone } = await session();
    await enroll(pair, "phone-0001");
    expect(await phone.waitClosed()).toEqual({ code: 4002, reason: "device_not_approved" });
  });

  it("treats revoking an unknown device as done", async () => {
    const pair = await claim();
    expect((await revoke(pair, "nobody-0001")).status).toBe(204);
  });
});

describe("PairRelay expiry", () => {
  it("refuses a device whose credential has expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pair = await claim();
    const token = await enroll(pair, "phone-0001", newToken(), 120);
    expect((await connectDevice(pair, "phone-0001", token)).ws).toBeDefined();
    vi.setSystemTime(Date.now() + 121 * 1000);
    await expectError(await upgrade(`${pair.pairId}/devices/phone-0001/channel`, token), 401, "device_not_approved");
  });

  it("closes a live device socket and deletes the record when the credential expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pair = await claim();
    const token = await enroll(pair, "phone-0001", newToken(), 120);
    track(await connectBridge(pair));
    const phone = track(await connectDevice(pair, "phone-0001", token));
    vi.setSystemTime(Date.now() + 121 * 1000);
    expect(await runDurableObjectAlarm(stubFor(pair))).toBe(true);
    expect(await phone.waitClosed()).toEqual({ code: 4002, reason: "device_not_approved" });
    const keys = await runInDurableObject(stubFor(pair), async (_i, state) => [...(await state.storage.list()).keys()]);
    expect(keys).toEqual(["pair"]);
  });

  it("checks credential expiry on each frame when the alarm is late", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pair = await claim();
    const token = await enroll(pair, "phone-0001", newToken(), 120);
    const phone = track(await connectDevice(pair, "phone-0001", token));
    vi.setSystemTime(Date.now() + 121 * 1000);
    phone.send(CIPHERTEXT);
    expect((await phone.waitClosed()).code).toBe(4002);
  });

  it("deletes a pair whose bridge never connected", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pair = await claim();
    await enroll(pair, "phone-0001");
    vi.setSystemTime(Date.now() + 60 * 60 * 1000 + 1);
    expect(await runDurableObjectAlarm(stubFor(pair))).toBe(true);
    const keys = await runInDurableObject(stubFor(pair), async (_i, state) => [...(await state.storage.list()).keys()]);
    expect(keys).toEqual([]);
    await expectError(await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken), 401, "permission_denied");
  });

  it("keeps a pair whose bridge is connected and deletes it after 30 idle days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pair = await claim();
    const token = await enroll(pair, "phone-0001", newToken(), 90 * 24 * 3600);
    const bridge = track(await connectBridge(pair));
    vi.setSystemTime(Date.now() + 31 * DAY_MS);
    expect(await runDurableObjectAlarm(stubFor(pair))).toBe(true);
    expect(bridge.closed).toBeUndefined();
    await connectDevice(pair, "phone-0001", token).then(track);

    bridge.ws.close(1000, "");
    await bridge.waitClosed();
    await new Promise((r) => setTimeout(r, 50));
    vi.setSystemTime(Date.now() + 29 * DAY_MS);
    await runDurableObjectAlarm(stubFor(pair));
    expect(await runInDurableObject(stubFor(pair), async (_i, state) => (await state.storage.get("pair")) !== undefined)).toBe(true);
    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    await runDurableObjectAlarm(stubFor(pair));
    expect(await runInDurableObject(stubFor(pair), async (_i, state) => (await state.storage.get("pair")) !== undefined)).toBe(false);
  });

  it("keeps the record of a revoked device for 30 days, then deletes it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pair = await claim();
    await enroll(pair, "phone-0001");
    track(await connectBridge(pair));
    await revoke(pair, "phone-0001");
    vi.setSystemTime(Date.now() + 29 * DAY_MS);
    await runDurableObjectAlarm(stubFor(pair));
    const keys = () => runInDurableObject(stubFor(pair), async (_i, state) => [...(await state.storage.list()).keys()].sort());
    expect(await keys()).toEqual(["d:phone-0001", "pair"]);
    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    await runDurableObjectAlarm(stubFor(pair));
    expect(await keys()).toEqual(["pair"]);
  });

  it("rejects out-of-range credential lifetimes", async () => {
    const pair = await claim();
    for (const ttlSeconds of [0, 59, 90 * 24 * 3600 + 1, 1.5, "60"]) {
      const res = await worker.fetch(`${BASE}/${pair.pairId}/devices/phone-0001`, {
        method: "PUT",
        headers: { authorization: `Bearer ${pair.bridgeToken}` },
        body: JSON.stringify({ credentialHash: await sha256Hex(newToken()), ttlSeconds }),
      });
      await expectError(res, 400, "internal");
    }
  });
});

describe("PairRelay limits", () => {
  const ip = (address: string) => ({ "cf-connecting-ip": address });

  it("blocks a source after repeated failed device credentials, then reports how long to wait", async () => {
    const pair = await claim();
    await enroll(pair, "phone-0001");
    const headers = ip("198.51.100.20");
    for (let i = 0; i < 5; i++) {
      await expectError(await upgrade(`${pair.pairId}/devices/phone-0001/channel`, newToken(), headers), 401, "device_not_approved");
    }
    const blocked = await upgrade(`${pair.pairId}/devices/phone-0001/channel`, newToken(), headers);
    await expectError(blocked, 429, "rate_limited");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("does not let a blocked source block the bridge or another device, even from the same address", async () => {
    const pair = await claim();
    await enroll(pair, "phone-0001");
    const laptopToken = await enroll(pair, "laptop-0001");
    const headers = ip("198.51.100.21");
    for (let i = 0; i < 6; i++) await upgrade(`${pair.pairId}/devices/phone-0001/channel`, newToken(), headers);
    const bridge = await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken, headers);
    expect(bridge.status).toBe(101);
    track(new Client(bridge.webSocket as WebSocket));
    const laptop = await upgrade(`${pair.pairId}/devices/laptop-0001/channel`, laptopToken, headers);
    expect(laptop.status).toBe(101);
    track(new Client(laptop.webSocket as WebSocket));
  });

  it("blocks bridge credential guessing from a source, but still accepts the correct credential from it", async () => {
    const pair = await claim();
    const headers = ip("198.51.100.22");
    for (let i = 0; i < 5; i++) await expectError(await upgrade(`${pair.pairId}/bridge`, newToken(), headers), 401, "permission_denied");
    await expectError(await upgrade(`${pair.pairId}/bridge`, newToken(), headers), 429, "rate_limited");
    const res = await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken, headers);
    expect(res.status).toBe(101);
    track(new Client(res.webSocket as WebSocket));
  });

  it("closes a device that sends faster than its allowance", async () => {
    const { phone } = await session();
    for (let i = 0; i < 60; i++) phone.send(bytes(1));
    expect(await phone.waitClosed()).toEqual({ code: 4003, reason: "rate_limited" });
  });

  it("allows a burst within the allowance", async () => {
    const { bridge, phone } = await session();
    for (let i = 0; i < 30; i++) phone.send(bytes(i + 1));
    await bridge.until(() => bridge.inbox.length >= 30);
    expect(phone.closed).toBeUndefined();
  });

  it("closes a socket that exceeds its byte allowance", async () => {
    const { phone } = await session();
    for (let i = 0; i < 6; i++) phone.send(new Uint8Array(60 * 1024));
    expect((await phone.waitClosed()).code).toBe(4003);
  });

  it("limits enroll and revoke operations", async () => {
    const pair = await claim();
    let last = 201;
    for (let i = 0; i < 30 && last !== 429; i++) {
      last = (await revoke(pair, `dev-${String(i).padStart(4, "0")}`)).status;
    }
    expect(last).toBe(429);
  });

  it("caps the number of enrolled devices", async () => {
    const pair = await claim();
    for (let i = 0; i < 16; i++) await enroll(pair, `device-${String(i).padStart(3, "0")}`);
    const res = await worker.fetch(`${BASE}/${pair.pairId}/devices/device-extra`, {
      method: "PUT",
      headers: { authorization: `Bearer ${pair.bridgeToken}` },
      body: JSON.stringify({ credentialHash: await sha256Hex(newToken()) }),
    });
    await expectError(res, 409, "internal");
    // Renewing an enrolled device is still allowed.
    expect(await enroll(pair, "device-000")).toBeDefined();
  });
});
