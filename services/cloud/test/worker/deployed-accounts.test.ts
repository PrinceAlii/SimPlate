import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

// The Worker as deployed: the real composition from src/routes, with no test verifier. With no VATSIM credentials,
// mail provider or secret, nobody can sign in, so no session exists and no sync data can be read or written.

const worker = exports.default;
const BASE = "https://cloud.test";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  worker.fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("deployed composition", () => {
  it("accepts no VATSIM proof, including one shaped like a test proof", async () => {
    for (const authorizationCode of ["test-vatsim-1234567", "abc12345"]) {
      const res = await post("/v1/auth/sign-in", {
        schemaVersion: "1.0",
        proof: { method: "vatsim_connect", authorizationCode, redirectUri: "simplate://signin" },
        device: { deviceId: "dev_000001" },
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ schemaVersion: "1.0", code: "provider_unavailable", remedy: "retry" });
    }
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts").first<{ n: number }>())?.n).toBe(0);
  });

  it("issues no email code and accepts no email proof without a mail provider and secret", async () => {
    const start = await post("/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    expect(start.status).toBe(503);
    const proof = await post("/v1/auth/sign-in", {
      schemaVersion: "1.0",
      proof: { method: "email_otp", challengeId: "chl_000001", code: "12345678" },
      device: { deviceId: "dev_000001" },
    });
    expect(proof.status).toBe(503);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM otp_challenges").first<{ n: number }>())?.n).toBe(0);
  });

  it("answers every account and sync route without a session with 401, and never with data", async () => {
    for (const [method, path] of [
      ["GET", "/v1/account"], ["POST", "/v1/auth/sign-out"], ["POST", "/v1/account/identities"], ["POST", "/v1/account/identities/unlink"], ["POST", "/v1/account/delete"],
      ["DELETE", "/v1/account/devices/dev_000001"], ["POST", "/v1/sync/push"], ["GET", "/v1/sync/changes"], ["GET", "/v1/sync/flights"],
      ["GET", "/v1/sync/flights/flt_000001"], ["GET", "/v1/sync/plates"], ["GET", "/v1/sync/export"],
    ] as const) {
      const res = await worker.fetch(`${BASE}${path}`, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(await res.json()).toEqual({ schemaVersion: "1.0", code: "permission_denied", remedy: "sign_in" });
    }
  });

  it("answers an unknown path under the new prefixes with 404 and no body", async () => {
    for (const path of ["/v1/sync/nothing", "/v1/auth/nothing", "/v1/account/nothing"]) {
      const res = await worker.fetch(`${BASE}${path}`);
      expect(res.status, path).toBe(404);
      expect(await res.text()).toBe("");
    }
  });

  it("limits a client that sends too many sign-in attempts", async () => {
    let limited = 0;
    for (let i = 0; i < 30; i++) {
      const res = await post(
        "/v1/auth/sign-in",
        { schemaVersion: "1.0", proof: { method: "email_otp", challengeId: "chl_000001", code: "12345678" }, device: { deviceId: "dev_000001" } },
        { "cf-connecting-ip": "203.0.113.77" },
      );
      if (res.status === 429) {
        limited++;
        expect(res.headers.get("retry-after")).toMatch(/^[0-9]+$/);
      }
    }
    expect(limited).toBeGreaterThan(10);
  });
});
