import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { memoryRateLimiter } from "../../src/adapters/memory-rate-limiter";
import { errorBody } from "../../src/errors";
import { relayRoute } from "../../src/routes/relay";
import { errorContractViolations } from "../support/contract";
import { BASE, newToken, randomId, sha256Hex } from "../support/relay";

// These tests set the client address themselves, so they use the Worker directly.
const platform = exports.default;

const claimBody = async (token = newToken()) => JSON.stringify({ bridgeCredentialHash: await sha256Hex(token) });
const claimFrom = async (ip: string, pairId = randomId(), token = newToken()) =>
  platform.fetch(`${BASE}/${pairId}`, { method: "PUT", body: await claimBody(token), headers: { "cf-connecting-ip": ip } });
const uniqueIp = (): string => `192.${[...crypto.getRandomValues(new Uint8Array(3))].join(".")}`;
const hextet = (): string => (crypto.getRandomValues(new Uint16Array(1))[0] ?? 0).toString(16);

describe("pair creation limit", () => {
  it("lets one client claim 5 pairs in a burst, then answers rate_limited with Retry-After", async () => {
    const ip = uniqueIp();
    for (let i = 0; i < 5; i += 1) expect((await claimFrom(ip)).status, `claim ${i + 1}`).toBe(201);
    const blocked = await claimFrom(ip);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("cache-control")).toBe("no-store");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(Number(blocked.headers.get("retry-after"))).toBeLessThanOrEqual(60);
    const body = await blocked.json();
    expect(body).toEqual(errorBody("rate_limited", "retry"));
    expect(errorContractViolations(body)).toEqual([]);
  });

  it("does not create the pair when the claim is refused", async () => {
    const ip = uniqueIp();
    for (let i = 0; i < 5; i += 1) await claimFrom(ip);
    const pairId = randomId();
    const token = newToken();
    expect((await claimFrom(ip, pairId, token)).status).toBe(429);
    // Another client claims the same id as a new pair: 201, not a repeat (200) and not a conflict (403).
    expect((await claimFrom(uniqueIp(), pairId, token)).status).toBe(201);
  });

  it("counts a repeated claim of an existing pair, because the Worker cannot tell it from a new one", async () => {
    const ip = uniqueIp();
    const pairId = randomId();
    const token = newToken();
    expect((await claimFrom(ip, pairId, token)).status).toBe(201);
    for (let i = 0; i < 4; i += 1) expect((await claimFrom(ip, pairId, token)).status).toBe(200);
    expect((await claimFrom(ip, pairId, token)).status).toBe(429);
  });

  it("keeps clients apart and groups one IPv6 /64", async () => {
    const a = uniqueIp();
    for (let i = 0; i < 5; i += 1) await claimFrom(a);
    expect((await claimFrom(a)).status).toBe(429);
    expect((await claimFrom(uniqueIp())).status).toBe(201);

    const prefix = `2001:db8:${hextet()}:${hextet()}`;
    for (let i = 0; i < 5; i += 1) expect((await claimFrom(`${prefix}::${i + 1}`)).status).toBe(201);
    expect((await claimFrom(`${prefix}:aaaa:bbbb:cccc:dddd`)).status).toBe(429);
  });

  it("limits only the unauthenticated claim, not calls the bridge makes with its credential", async () => {
    const ip = uniqueIp();
    const pairId = randomId();
    const bridgeToken = newToken();
    expect((await claimFrom(ip, pairId, bridgeToken)).status).toBe(201);
    for (let i = 0; i < 4; i += 1) await claimFrom(ip);
    expect((await claimFrom(ip)).status).toBe(429);

    const headers = { "cf-connecting-ip": ip };
    const enrolled = await platform.fetch(`${BASE}/${pairId}/devices/tablet-1`, {
      method: "PUT",
      headers: { ...headers, authorization: `Bearer ${bridgeToken}` },
      body: JSON.stringify({ credentialHash: await sha256Hex(newToken()) }),
    });
    expect(enrolled.status).toBe(201);
    expect((await platform.fetch(`${BASE}/${pairId}/devices/tablet-1`, { method: "DELETE", headers: { ...headers, authorization: `Bearer ${bridgeToken}` } })).status).toBe(204);
    expect((await platform.fetch(`${BASE}/${pairId}`, { method: "DELETE", headers: { ...headers, authorization: `Bearer ${bridgeToken}` } })).status).toBe(204);
  });

  it("refills one claim a minute", async () => {
    let now = 0;
    const limiter = memoryRateLimiter([{ keyPrefix: "pair-create:client:", bucket: { capacity: 5, refillPerSecond: 1 / 60 } }], () => now);
    const request = async (ip: string) =>
      relayRoute(new Request(`${BASE}/${randomId()}`, { method: "PUT", body: await claimBody(), headers: { "cf-connecting-ip": ip } }), env, limiter);
    for (let i = 0; i < 5; i += 1) expect((await request("203.0.113.40")).status).toBe(201);
    const blocked = await request("203.0.113.40");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    now += 59_000;
    expect((await request("203.0.113.40")).status).toBe(429);
    now += 1_000;
    expect((await request("203.0.113.40")).status).toBe(201);
  });
});
