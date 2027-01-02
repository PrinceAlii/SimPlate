import { afterEach, describe, expect, it, vi } from "vitest";
import { errorBody } from "../../src/errors";
import type { Env } from "../../src/env";
import { relayRoute } from "../../src/routes/relay";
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
  upgrade,
  worker,
} from "../support/relay";

// Regression tests for the relay findings H2, I1, L1 and L2 of the R3/R4/R13 security review, and for the
// connect/revoke race it could not reproduce.

const bytes = (...values: number[]) => new Uint8Array(values);
const fromIp = (ip: string): Record<string, string> => ({ "cf-connecting-ip": ip });
const uniqueIp = (): string => `198.${[...crypto.getRandomValues(new Uint8Array(3))].join(".")}`;

const clients: Client[] = [];
function track(client: Client): Client {
  clients.push(client);
  return client;
}

afterEach(async () => {
  vi.restoreAllMocks();
  const open = clients.splice(0);
  for (const c of open) {
    try {
      c.ws.close(1000, "");
    } catch {
      // Already closed.
    }
  }
  // The relay logs each close. Let those lines finish before the test file ends.
  if (open.length > 0) await new Promise((resolve) => setTimeout(resolve, 100));
});

const badBridgeDelete = (pairId: string, ip: string) =>
  worker.fetch(`${BASE}/${pairId}`, { method: "DELETE", headers: { ...fromIp(ip), authorization: `Bearer ${newToken()}` } });

describe("H2: failed credentials from one source never lock out the real bridge or devices", () => {
  it("keeps the bridge able to revoke and connect after 5 bad bridge credentials from another source", async () => {
    const pair = await claim();
    const device = await enroll(pair, "phone-0001");
    const attacker = uniqueIp();
    for (let i = 0; i < 5; i++) expect((await badBridgeDelete(pair.pairId, attacker)).status).toBe(401);

    expect((await revoke(pair, "phone-0001")).status).toBe(204);
    const res = await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken, fromIp(uniqueIp()));
    expect(res.status).toBe(101);
    track(new Client(res.webSocket as WebSocket));
    expect(device).toBeDefined();
  });

  it("keeps the bridge able to connect after bad claims for its pair id", async () => {
    const pair = await claim();
    const attacker = uniqueIp();
    for (let i = 0; i < 5; i++) {
      const res = await worker.fetch(`${BASE}/${pair.pairId}`, {
        method: "PUT",
        headers: fromIp(attacker),
        body: JSON.stringify({ bridgeCredentialHash: await sha256Hex(newToken()) }),
      });
      expect(res.status).toBe(403);
    }
    const res = await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken, fromIp(uniqueIp()));
    expect(res.status).toBe(101);
    track(new Client(res.webSocket as WebSocket));
  });

  it("keeps valid devices and the bridge connecting after 35 bad device connects from another source", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const attacker = uniqueIp();
    for (let i = 0; i < 35; i++) {
      await upgrade(`${pair.pairId}/devices/nobody-${String(i).padStart(4, "0")}/channel`, newToken(), fromIp(attacker));
    }
    track(await connectDevice(pair, "phone-0001", token));
    track(await connectBridge(pair));
  });

  it("accepts a valid credential from a source that has already failed many times", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const shared = uniqueIp();
    for (let i = 0; i < 8; i++) await badBridgeDelete(pair.pairId, shared);
    expect((await badBridgeDelete(pair.pairId, shared)).status).toBe(429);

    const bridge = await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken, fromIp(shared));
    expect(bridge.status).toBe(101);
    track(new Client(bridge.webSocket as WebSocket));
    for (let i = 0; i < 8; i++) await upgrade(`${pair.pairId}/devices/phone-0001/channel`, newToken(), fromIp(shared));
    const device = await upgrade(`${pair.pairId}/devices/phone-0001/channel`, token, fromIp(shared));
    expect(device.status).toBe(101);
    track(new Client(device.webSocket as WebSocket));
  });

  it("still throttles the failing source, with Retry-After, and ignores a relay header the client supplies", async () => {
    const pair = await claim();
    const attacker = uniqueIp();
    for (let i = 0; i < 5; i++) {
      const res = await worker.fetch(`${BASE}/${pair.pairId}`, {
        method: "DELETE",
        headers: { ...fromIp(attacker), authorization: `Bearer ${newToken()}`, "x-relay-src": `${i}`.repeat(16) },
      });
      expect(res.status).toBe(401);
    }
    const blocked = await worker.fetch(`${BASE}/${pair.pairId}`, {
      method: "DELETE",
      headers: { ...fromIp(attacker), authorization: `Bearer ${newToken()}`, "x-relay-src": "f".repeat(16) },
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await blocked.json()).toEqual(errorBody("rate_limited", "retry"));
  });
});

describe("I1: a device id does not reveal whether it was revoked", () => {
  it("answers a missing or wrong credential the same for a revoked id and an unknown id", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    await revoke(pair, "phone-0001");

    const answer = async (deviceId: string, credential: string | null) => {
      const res = await upgrade(`${pair.pairId}/devices/${deviceId}/channel`, credential);
      return { status: res.status, body: await res.json() };
    };
    const unknown = await answer("nobody-0001", null);
    expect(unknown.status).toBe(401);
    expect(await answer("phone-0001", null)).toEqual(unknown);
    expect(await answer("phone-0001", newToken())).toEqual(unknown);
    expect(await answer("nobody-0001", newToken())).toEqual(unknown);
    // The device that holds the revoked credential still learns why.
    expect(await answer("phone-0001", token)).toEqual({ status: 403, body: errorBody("device_revoked") });
  });
});

describe("connect/revoke race", () => {
  it("does not leave a socket open when the revoke lands while the credential is being hashed", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");

    const real = crypto.subtle.digest.bind(crypto.subtle);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => (reached = resolve));
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
      // Hold only the hash of the device credential, as a slow digest would.
      if (new TextDecoder().decode(data) === token) {
        reached();
        await gate;
      }
      return real(algorithm, data);
    });

    const connecting = upgrade(`${pair.pairId}/devices/phone-0001/channel`, token);
    await entered;
    expect((await revoke(pair, "phone-0001")).status).toBe(204);
    release();

    const res = await connecting;
    try {
      // The body is not read: this response was produced while the test held the digest, in the object's context.
      expect(res.status).toBe(403);
    } finally {
      try {
        res.webSocket?.close();
      } catch {
        // The socket belongs to the relay's I/O context. The assertion above is the result.
      }
    }
  });
});

describe("L1: relay requests cannot instantiate unlimited pair objects", () => {
  function countingEnv(): { env: Env; reached: () => number } {
    let reached = 0;
    const namespace = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: () => {
          reached += 1;
          return Promise.resolve(new Response(null, { status: 204 }));
        },
      }),
    };
    return { env: { PAIR_RELAY: namespace } as unknown as Env, reached: () => reached };
  }

  it("lets one client claim at most 5 of 300 pairs", async () => {
    const { env, reached } = countingEnv();
    const ip = uniqueIp();
    for (let i = 0; i < 300; i++) {
      await relayRoute(new Request(`${BASE}/${randomId()}`, { method: "PUT", headers: fromIp(ip), body: "{}" }), env);
    }
    expect(reached()).toBe(5);
  });

  it.each([
    ["a bridge connect", "bridge", "GET"],
    ["a device connect", "devices/phone-0001/channel", "GET"],
    ["a pair removal", "", "DELETE"],
    ["a device revoke", "devices/phone-0001", "DELETE"],
  ])("limits %s for random pair ids, which also start a Durable Object", async (_name, suffix, method) => {
    const { env, reached } = countingEnv();
    const ip = uniqueIp();
    let limited = 0;
    for (let i = 0; i < 300; i++) {
      const path = suffix === "" ? randomId() : `${randomId()}/${suffix}`;
      const res = await relayRoute(new Request(`${BASE}/${path}`, { method, headers: { ...fromIp(ip), upgrade: "websocket" } }), env);
      if (res.status === 429) limited += 1;
    }
    expect(reached()).toBeLessThanOrEqual(100);
    expect(limited).toBeGreaterThanOrEqual(200);
  });

  it("does not count one client's requests against another", async () => {
    const { env, reached } = countingEnv();
    const noisy = uniqueIp();
    for (let i = 0; i < 200; i++) await relayRoute(new Request(`${BASE}/${randomId()}/bridge`, { headers: fromIp(noisy) }), env);
    const before = reached();
    const res = await relayRoute(new Request(`${BASE}/${randomId()}/bridge`, { headers: fromIp(uniqueIp()) }), env);
    expect(res.status).toBe(204);
    expect(reached()).toBe(before + 1);
  });
});

describe("L2: reconnecting does not reset the relay budgets", () => {
  async function session() {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const bridge = track(await connectBridge(pair));
    const phone = track(await connectDevice(pair, "phone-0001", token));
    await bridge.until(() => bridge.inbox.length >= 1);
    bridge.inbox.length = 0;
    return { pair, token, bridge, phone };
  }
  const frames = (client: Client) => client.inbox.filter((m) => typeof m !== "string").length;

  it("gives a device that reconnects the rest of its frame budget, not a fresh one", async () => {
    const { pair, token, bridge, phone } = await session();
    for (let i = 0; i < 40; i++) phone.send(bytes(i + 1));
    await bridge.until(() => frames(bridge) >= 40);
    expect(phone.closed).toBeUndefined();

    const again = track(await connectDevice(pair, "phone-0001", token));
    for (let i = 0; i < 40; i++) again.send(bytes(i + 1));
    expect(await again.waitClosed()).toEqual({ code: 4003, reason: "rate_limited" });
    expect(frames(bridge)).toBeLessThan(60);
  });

  it("gives a bridge that reconnects the rest of its frame budget", async () => {
    const { pair, bridge, phone } = await session();
    for (let i = 0; i < 100; i++) bridge.send(bridgeFrame("phone-0001", bytes(i + 1)));
    await phone.until(() => frames(phone) >= 100);

    const again = track(await connectBridge(pair));
    for (let i = 0; i < 100; i++) again.send(bridgeFrame("phone-0001", bytes(i + 1)));
    expect(await again.waitClosed()).toEqual({ code: 4003, reason: "rate_limited" });
  });

  it("limits how often one device can connect, so presence notices cannot be replayed", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const statuses: number[] = [];
    for (let i = 0; i < 15; i++) {
      const res = await upgrade(`${pair.pairId}/devices/phone-0001/channel`, token);
      statuses.push(res.status);
      if (res.webSocket !== null) track(new Client(res.webSocket));
    }
    expect(statuses.slice(0, 10)).toEqual(Array<number>(10).fill(101));
    expect(statuses.slice(10)).toContain(429);
  });

  it("does not let another device's reconnects spend this device's connects", async () => {
    const pair = await claim();
    const a = await enroll(pair, "phone-0001");
    const b = await enroll(pair, "laptop-0001");
    for (let i = 0; i < 15; i++) {
      const res = await upgrade(`${pair.pairId}/devices/phone-0001/channel`, a);
      if (res.webSocket !== null) track(new Client(res.webSocket));
    }
    track(await connectDevice(pair, "laptop-0001", b));
  });
});
