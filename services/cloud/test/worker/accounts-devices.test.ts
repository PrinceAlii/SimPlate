/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- response bodies are untyped JSON, and each test asserts an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_DEVICES, SESSION_TTL_MS } from "../../src/accounts/service";
import { validateContract } from "../../src/contracts/validate";
import { makeHarness, resetDatabase } from "../support/accounts";

// Regression tests for the device limit: security review findings F-08 and F-11, and N-2 (device names).

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

const count = async (sql: string, ...params: (string | number)[]): Promise<number> =>
  (await env.DB.prepare(sql).bind(...params).first<{ n: number }>())?.n ?? -1;

const vatsim = (cid = "1234567") => ({ method: "vatsim_connect", authorizationCode: `test-vatsim-${cid}`, redirectUri: "simplate://signin" });
const signIn = (deviceId: string, name?: string) => ({ schemaVersion: "1.0", proof: vatsim(), device: { deviceId, ...(name === undefined ? {} : { name }) } });

describe("F-08 a pilot whose ten device slots are stale can sign in again", () => {
  it("signs in on a new device with a valid proof after every session has expired", async () => {
    const h = makeHarness();
    for (let i = 0; i < MAX_DEVICES; i++) await h.signInVatsim("1234567", `old_device_${i}`);
    h.clock.advance(SESSION_TTL_MS + 60_000); // every session has expired, so no device can revoke another
    const res = await h.account("POST", "/v1/auth/sign-in", signIn("new_device_1"));
    expect(res.status).toBe(200);
    // The stale devices are gone and the new one is there.
    const view = await h.account("GET", "/v1/account", undefined, res.json.sessionToken);
    expect(view.json.devices.map((d: { deviceId: string }) => d.deviceId)).toEqual(["new_device_1"]);
  });

  it("keeps a device that still has a live session, and refuses the new device when all ten are live", async () => {
    const h = makeHarness();
    for (let i = 0; i < MAX_DEVICES; i++) await h.signInVatsim("1234567", `live_device_${i}`);
    const res = await h.account("POST", "/v1/auth/sign-in", signIn("new_device_1"));
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ schemaVersion: "1.0", code: "permission_denied", remedy: "contact_support" });
    expect(await count("SELECT COUNT(*) AS n FROM devices")).toBe(MAX_DEVICES);
    expect(await count("SELECT COUNT(*) AS n FROM sessions")).toBe(MAX_DEVICES);
  });

  it("frees only the stale slots when some devices are live", async () => {
    const h = makeHarness();
    for (let i = 0; i < 6; i++) await h.signInVatsim("1234567", `stale_device_${i}`);
    h.clock.advance(SESSION_TTL_MS - 60_000); // the first six expire in a minute, the rest are signed in later
    for (let i = 0; i < 4; i++) await h.signInVatsim("1234567", `live_device_${i}`);
    h.clock.advance(120_000);
    const res = await h.account("POST", "/v1/auth/sign-in", signIn("new_device_1"));
    expect(res.status).toBe(200);
    const view = await h.account("GET", "/v1/account", undefined, res.json.sessionToken);
    expect(view.json.devices.map((d: { deviceId: string }) => d.deviceId).sort()).toEqual(["live_device_0", "live_device_1", "live_device_2", "live_device_3", "new_device_1"]);
  });

  it("does not free a slot of another account", async () => {
    const h = makeHarness();
    for (let i = 0; i < MAX_DEVICES; i++) await h.signInVatsim("7654321", `other_device_${i}`);
    h.clock.advance(SESSION_TTL_MS + 60_000);
    await h.account("POST", "/v1/auth/sign-in", signIn("new_device_1"));
    expect(await count("SELECT COUNT(*) AS n FROM devices WHERE device_id LIKE 'other_device_%'")).toBe(MAX_DEVICES);
  });
});

describe("F-11 the device limit is checked in the step that adds the device", () => {
  it("never holds more than 10 devices, whatever the timing of sign-ins", async () => {
    const h = makeHarness();
    const replies = await Promise.all(Array.from({ length: 25 }, (_, i) => h.account("POST", "/v1/auth/sign-in", signIn(`race_device_${i}`))));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(MAX_DEVICES);
    expect(replies.filter((r) => r.status === 403)).toHaveLength(25 - MAX_DEVICES);
    expect(await count("SELECT COUNT(*) AS n FROM devices")).toBe(MAX_DEVICES);
    expect(await count("SELECT COUNT(*) AS n FROM sessions")).toBe(MAX_DEVICES);
    const winner = replies.find((r) => r.status === 200);
    const view = await h.account("GET", "/v1/account", undefined, winner?.json.sessionToken);
    expect(validateContract("account", view.json)).toEqual({ ok: true });
  });

  it("lets a known device sign in again at the limit, also in parallel", async () => {
    const h = makeHarness();
    for (let i = 0; i < MAX_DEVICES; i++) await h.signInVatsim("1234567", `known_device_${i}`);
    const replies = await Promise.all(Array.from({ length: 10 }, (_, i) => h.account("POST", "/v1/auth/sign-in", signIn(`known_device_${i}`))));
    expect(replies.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 200));
    expect(await count("SELECT COUNT(*) AS n FROM devices")).toBe(MAX_DEVICES);
  });
});

describe("N-2 device names cannot spoof another name", () => {
  it("refuses bidirectional controls and C1 controls in a device name", async () => {
    const h = makeHarness();
    for (const name of ["iPad \u202eFAS Tolip\u202c", "\u2066iPad\u2069", "iPad\u200f", "iPad\u061c", "iPad\u0085Pro", "iPad\u009fPro"]) {
      const res = await h.account("POST", "/v1/auth/sign-in", signIn("name_device_1", name));
      expect(res.status, JSON.stringify(name)).toBe(400);
    }
    expect(await count("SELECT COUNT(*) AS n FROM devices")).toBe(0);
  });

  it("keeps accepting ordinary names, including other scripts and emoji", async () => {
    const h = makeHarness();
    for (const name of ["Pilot iPad", "パイロットのiPad", "Ali's iPhone 📱", "مكتب"]) {
      const res = await h.account("POST", "/v1/auth/sign-in", signIn("name_device_1", name));
      expect(res.status, name).toBe(200);
    }
  });
});
