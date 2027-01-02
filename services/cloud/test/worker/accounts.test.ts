/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment -- response bodies are untyped JSON, and each test checks them against a contract or an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OTP } from "../../src/accounts/otp-limits";
import { SESSION_TTL_MS } from "../../src/accounts/service";
import { otpMessage } from "../../src/accounts/otp-message";
import { validateContract } from "../../src/contracts/validate";
import type { RandomSource } from "../../src/runtime";
import { makeHarness, resetDatabase, uid } from "../support/accounts";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

const emailProof = (challengeId: string, code: string) => ({ method: "email_otp", challengeId, code });
const signIn = (proof: unknown, deviceId = uid("dev")) => ({ schemaVersion: "1.0", proof, device: { deviceId, name: "Test iPad" } });

describe("VC-SYNC-1 email one-time code sign-in", () => {
  it("issues a code by email and signs in with it, creating the account once", async () => {
    const h = makeHarness();
    const start = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "Pilot@Example.com" });
    expect(start.status).toBe(200);
    expect(validateContract("auth-challenge", start.json)).toEqual({ ok: true });
    expect(h.mailer.sent).toHaveLength(1);
    expect(h.mailer.sent[0]?.to).toBe("pilot@example.com");

    const code = h.mailer.codeFor("pilot@example.com");
    const first = await h.account("POST", "/v1/auth/sign-in", signIn(emailProof(start.json.challengeId, code)));
    expect(first.status).toBe(200);
    expect(validateContract("auth-session", first.json)).toEqual({ ok: true });
    expect(first.json.newAccount).toBe(true);

    // A second sign-in from another device reaches the same account.
    const again = await h.signInEmail("pilot@example.com");
    expect(again.accountId).toBe(first.json.accountId);
    const view = await h.account("GET", "/v1/account", undefined, again.token);
    expect(view.status).toBe(200);
    expect(validateContract("account", view.json)).toEqual({ ok: true });
    expect(view.json.identities.map((i: { method: string; subject: string }) => `${i.method}:${i.subject}`)).toEqual(["email_otp:pilot@example.com"]);
    expect(view.json.devices).toHaveLength(2);
  });

  it("never stores the code or the session token in the clear", async () => {
    const h = makeHarness();
    const session = await h.signInEmail("pilot@example.com");
    const code = h.mailer.codeFor("pilot@example.com");
    const dump = JSON.stringify([
      await env.DB.prepare("SELECT * FROM otp_challenges").all(),
      await env.DB.prepare("SELECT * FROM sessions").all(),
    ]);
    expect(dump).not.toContain(code);
    expect(dump).not.toContain(session.token);
  });

  it("uses a code once", async () => {
    const h = makeHarness();
    const start = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    const proof = emailProof(start.json.challengeId, h.mailer.codeFor("pilot@example.com"));
    expect((await h.account("POST", "/v1/auth/sign-in", signIn(proof))).status).toBe(200);
    const replay = await h.account("POST", "/v1/auth/sign-in", signIn(proof));
    expect(replay.status).toBe(401);
    expect(replay.json).toEqual({ schemaVersion: "1.0", code: "permission_denied", remedy: "sign_in" });
  });

  it("expires a code after 10 minutes", async () => {
    const h = makeHarness();
    const start = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    const proof = emailProof(start.json.challengeId, h.mailer.codeFor("pilot@example.com"));
    h.clock.advance(OTP.ttlMs + 1000);
    expect((await h.account("POST", "/v1/auth/sign-in", signIn(proof))).status).toBe(401);
  });

  it("locks a code after 5 wrong tries, even for the right code", async () => {
    const h = makeHarness();
    const start = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    const right = h.mailer.codeFor("pilot@example.com");
    const wrong = right === "00000000" ? "11111111" : "00000000";
    for (let i = 0; i < OTP.maxAttempts; i++) {
      expect((await h.account("POST", "/v1/auth/sign-in", signIn(emailProof(start.json.challengeId, wrong)))).status).toBe(401);
    }
    expect((await h.account("POST", "/v1/auth/sign-in", signIn(emailProof(start.json.challengeId, right)))).status).toBe(401);
  });

  it("counts parallel guesses against the same limit", async () => {
    const h = makeHarness();
    const start = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    const right = h.mailer.codeFor("pilot@example.com");
    const wrong = right === "00000000" ? "11111111" : "00000000";
    await Promise.all(Array.from({ length: 20 }, () => h.account("POST", "/v1/auth/sign-in", signIn(emailProof(start.json.challengeId, wrong)))));
    const row = await env.DB.prepare("SELECT failed_attempts AS n FROM otp_challenges").first<{ n: number }>();
    expect(row?.n).toBe(OTP.maxAttempts);
  });

  it("limits codes per address and keeps an earlier code valid", async () => {
    const h = makeHarness();
    const first = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    const firstCode = h.mailer.codeFor("pilot@example.com");
    for (let i = 1; i < OTP.startsPerEmail; i++) {
      expect((await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" })).status).toBe(200);
    }
    const blocked = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "PILOT@example.com" });
    expect(blocked.status).toBe(429);
    expect(blocked.json.code).toBe("rate_limited");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(h.mailer.sent).toHaveLength(OTP.startsPerEmail);
    // The first code still works.
    const ok = await h.account("POST", "/v1/auth/sign-in", signIn(emailProof(first.json.challengeId, firstCode)));
    expect(ok.status).toBe(200);
    // After the window another code can be requested.
    h.clock.advance(OTP.startWindowMs + 1000);
    expect((await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" })).status).toBe(200);
  });

  it("answers the same for a known and an unknown address", async () => {
    const h = makeHarness();
    await h.signInEmail("known@example.com");
    const known = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "known@example.com" });
    const unknown = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "unknown@example.com" });
    expect(known.status).toBe(unknown.status);
    expect(Object.keys(known.json).sort()).toEqual(Object.keys(unknown.json).sort());
  });

  it("stops at the daily total", async () => {
    const h = makeHarness();
    const now = new Date(h.clock.now() - 1000).toISOString();
    await env.DB.batch(
      Array.from({ length: OTP.startsPerDay }, (_, i) =>
        env.DB.prepare("INSERT INTO otp_challenges (id, email, code_hash, created_at, expires_at) VALUES (?, ?, 'x', ?, ?)").bind(`seed_${String(i).padStart(6, "0")}`, `seed${i}@example.com`, now, now),
      ),
    );
    expect((await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" })).status).toBe(429);
  });

  it("issues no code when the mail provider fails, and keeps nothing", async () => {
    const h = makeHarness();
    h.mailer.fail = true;
    const res = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    expect(res.status).toBe(503);
    expect(res.json).toEqual({ schemaVersion: "1.0", code: "provider_unavailable", remedy: "retry" });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM otp_challenges").first<{ n: number }>())?.n).toBe(0);
  });

  it("issues no code without a long enough secret", async () => {
    const h = makeHarness();
    const { createEmailOtp } = await import("../../src/accounts/email-otp");
    const weak = createEmailOtp({ sql: h.sql, mailer: h.mailer, clock: h.clock, random: { bytes: (n) => new Uint8Array(n) }, secret: "short" });
    expect(await weak.start("pilot@example.com", "sign_in", "192.0.2.1")).toEqual({ ok: false, reason: "unavailable" });
    await expect(weak.verifier.verify({ method: "email_otp", challengeId: "abcdef", code: "12345678" }, "sign_in")).rejects.toThrow();
  });

  it("draws every digit string without bias toward zero", async () => {
    // Bytes above the largest multiple of 10^8 are redrawn, not wrapped.
    const bytes = [[0xfa, 0x56, 0xea, 0x01], [0x00, 0x00, 0x00, 0x2a]];
    let call = 0;
    const random: RandomSource = { bytes: (n) => Uint8Array.from(n === 4 ? (bytes[call++] ?? [0, 0, 0, 0]) : new Uint8Array(n)) };
    const h = makeHarness({ random });
    await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "pilot@example.com" });
    expect(call).toBe(2);
    expect(h.mailer.codeFor("pilot@example.com")).toBe("00000042");
  });
});

describe("VC-SYNC-1 VATSIM Connect behind the identity interface", () => {
  it("signs in through the verifier and stores only the CID", async () => {
    const h = makeHarness();
    const session = await h.signInVatsim("1234567");
    const view = await h.account("GET", "/v1/account", undefined, session.token);
    expect(view.json.identities).toEqual([{ method: "vatsim_connect", subject: "1234567", linkedAt: expect.any(String) }]);
  });

  it("refuses a proof the verifier does not accept", async () => {
    const h = makeHarness();
    const res = await h.account("POST", "/v1/auth/sign-in", signIn({ method: "vatsim_connect", authorizationCode: "not-a-test-code", redirectUri: "simplate://signin" }));
    expect(res.status).toBe(401);
  });

  it("answers provider_unavailable when the verifier cannot decide", async () => {
    const h = makeHarness();
    const { unconfiguredVerifier } = await import("../../src/accounts/identity");
    const { handleAccounts } = await import("../../src/accounts/handler");
    const res = await handleAccounts(
      h.request("POST", "/v1/auth/sign-in", signIn({ method: "vatsim_connect", authorizationCode: "abc12345", redirectUri: "simplate://signin" })),
      { ...h.accountDeps, verifiers: { ...h.accountDeps.verifiers, vatsim_connect: unconfiguredVerifier } },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ schemaVersion: "1.0", code: "provider_unavailable", remedy: "retry" });
  });
});

describe("sessions and devices", () => {
  it("rejects a missing, malformed, unknown or expired session", async () => {
    const h = makeHarness();
    const session = await h.signInVatsim("1234567");
    expect((await h.account("GET", "/v1/account")).status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, "short")).status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, "A".repeat(43))).status).toBe(401);
    h.clock.advance(SESSION_TTL_MS + 1000);
    const expired = await h.account("GET", "/v1/account", undefined, session.token);
    expect(expired.status).toBe(401);
    expect(expired.json).toEqual({ schemaVersion: "1.0", code: "permission_denied", remedy: "sign_in" });
  });

  it("ends one session on sign-out and keeps the account and its data", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1234567");
    const b = await h.signInVatsim("1234567");
    expect((await h.account("POST", "/v1/auth/sign-out", undefined, a.token)).status).toBe(204);
    expect((await h.account("GET", "/v1/account", undefined, a.token)).status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, b.token)).status).toBe(200);
  });

  it("keeps one live session per device", async () => {
    const h = makeHarness();
    const first = await h.signInVatsim("1234567", "dev_same_device");
    const second = await h.signInVatsim("1234567", "dev_same_device");
    expect((await h.account("GET", "/v1/account", undefined, first.token)).status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, second.token)).status).toBe(200);
  });

  it("revokes another device and its session, and only within the account", async () => {
    const h = makeHarness();
    const mine = await h.signInVatsim("1234567");
    const lost = await h.signInVatsim("1234567");
    const stranger = await h.signInVatsim("7654321");
    expect((await h.account("DELETE", `/v1/account/devices/${lost.deviceId}`, undefined, mine.token)).status).toBe(204);
    expect((await h.account("GET", "/v1/account", undefined, lost.token)).status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, mine.token)).status).toBe(200);
    // Another account's device is not found, exactly like a device that never existed.
    const other = await h.account("DELETE", `/v1/account/devices/${stranger.deviceId}`, undefined, mine.token);
    const none = await h.account("DELETE", `/v1/account/devices/${uid("dev")}`, undefined, mine.token);
    expect(other.status).toBe(404);
    expect(other.json).toEqual(none.json);
    expect((await h.account("GET", "/v1/account", undefined, stranger.token)).status).toBe(200);
  });

  it("allows 10 devices per account", async () => {
    const h = makeHarness();
    for (let i = 0; i < 10; i++) await h.signInVatsim("1234567");
    const res = await h.account("POST", "/v1/auth/sign-in", signIn({ method: "vatsim_connect", authorizationCode: "test-vatsim-1234567", redirectUri: "simplate://signin" }));
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ schemaVersion: "1.0", code: "permission_denied", remedy: "contact_support" });
  });
});

describe("VC-SYNC-1 linking and recovery", () => {
  const link = (h: ReturnType<typeof makeHarness>, token: string, existingProof: unknown, proof: unknown) =>
    h.account("POST", "/v1/account/identities", { schemaVersion: "1.0", existingProof, proof }, token);

  it("links a second method so either signs in to the same account", async () => {
    const h = makeHarness();
    const byVatsim = await h.signInVatsim("1234567");
    const res = await link(h, byVatsim.token, h.vatsimProof("1234567"), await h.emailProof("pilot@example.com", "link", byVatsim.token));
    expect(res.status).toBe(200);
    expect(validateContract("account", res.json)).toEqual({ ok: true });
    expect(res.json.identities).toHaveLength(2);
    // Recovery: the email identity reaches the account without the VATSIM sign-in.
    const byEmail = await h.signInEmail("pilot@example.com");
    expect(byEmail.accountId).toBe(byVatsim.accountId);
  });

  it("links a VATSIM identity to an account that signs in by email, with a code as the existing proof", async () => {
    const h = makeHarness();
    const byEmail = await h.signInEmail("pilot@example.com");
    const res = await link(h, byEmail.token, await h.emailProof("pilot@example.com", "link", byEmail.token), h.vatsimProof("1234567"));
    expect(res.status).toBe(200);
    expect((await h.signInVatsim("1234567")).accountId).toBe(byEmail.accountId);
  });

  it("does not link an identity that another account uses, and does not merge accounts", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1234567");
    await h.signInEmail("taken@example.com");
    const res = await link(h, a.token, h.vatsimProof("1234567"), await h.emailProof("taken@example.com", "link", a.token));
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ schemaVersion: "1.0", code: "sync_account_mismatch", remedy: "contact_support" });
  });

  it("allows one identity per method", async () => {
    const h = makeHarness();
    const a = await h.signInEmail("first@example.com");
    const res = await link(h, a.token, await h.emailProof("first@example.com", "link", a.token), await h.emailProof("second@example.com", "link", a.token));
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ schemaVersion: "1.0", code: "sync_account_mismatch", remedy: "none" });
  });

  it("answers method_taken, not in_use, when the method is taken and the identity is free (N-7)", async () => {
    // The identity is free when the account's own method check is bypassed by a race. The service maps the
    // PRIMARY KEY violation and the UNIQUE (account_id, method) violation to different answers.
    const h = makeHarness();
    const a = await h.signInEmail("first@example.com");
    const { createAccountService } = await import("../../src/accounts/service");
    const session = { accountId: a.accountId, deviceId: a.deviceId, tokenHash: "x" };
    const racing = createAccountService({
      sql: {
        ...h.sql,
        // The method check sees no identity of the method, as if a parallel request had not committed yet.
        all: <T,>(sql: string, params?: readonly (string | number | null)[]) =>
          sql.startsWith("SELECT method FROM identities WHERE account_id") ? Promise.resolve([] as T[]) : h.sql.all<T>(sql, params),
      },
      clock: h.clock,
      random: { bytes: (n) => new Uint8Array(n) },
    });
    expect(await racing.link(session, { method: "email_otp", subject: "second@example.com" })).toBe("method_taken");
  });

  it("links the same identity twice without error", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1234567");
    const res = await link(h, a.token, h.vatsimProof("1234567"), h.vatsimProof("1234567"));
    expect(res.status).toBe(200);
    expect(res.json.identities).toHaveLength(1);
  });

  it("needs a session and two valid proofs to link", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1234567");
    const bad = { method: "email_otp", challengeId: "chl_nothing", code: "12345678" };
    expect((await h.account("POST", "/v1/account/identities", { schemaVersion: "1.0", existingProof: h.vatsimProof("1234567"), proof: bad })).status).toBe(401);
    expect((await link(h, a.token, h.vatsimProof("1234567"), bad)).status).toBe(401);
    expect((await link(h, a.token, bad, h.vatsimProof("1234567"))).status).toBe(401);
  });

  it("keeps the new code valid when the existing proof is refused", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1234567");
    await h.signInVatsim("7654321");
    const proof = await h.emailProof("pilot@example.com", "link", a.token);
    // The existing proof is another account's identity.
    expect((await link(h, a.token, h.vatsimProof("7654321"), proof)).status).toBe(403);
    expect((await link(h, a.token, h.vatsimProof("1234567"), proof)).status).toBe(200);
  });
});

describe("VC-SYNC-1 unlinking", () => {
  const unlink = (h: ReturnType<typeof makeHarness>, token: string, method: string, proof: unknown) =>
    h.account("POST", "/v1/account/identities/unlink", { schemaVersion: "1.0", method, proof }, token);

  async function twoMethods() {
    const h = makeHarness();
    const session = await h.signInVatsim("1234567");
    const res = await h.account(
      "POST", "/v1/account/identities",
      { schemaVersion: "1.0", existingProof: h.vatsimProof("1234567"), proof: await h.emailProof("pilot@example.com", "link", session.token) },
      session.token,
    );
    expect(res.status).toBe(200);
    return { h, session };
  }

  it("removes a method with a fresh proof of an identity of the account, and the method can no longer sign in", async () => {
    const { h, session } = await twoMethods();
    const res = await unlink(h, session.token, "email_otp", h.vatsimProof("1234567"));
    expect(res.status).toBe(200);
    expect(validateContract("account", res.json)).toEqual({ ok: true });
    expect(res.json.identities.map((i: { method: string }) => i.method)).toEqual(["vatsim_connect"]);
    // The address now starts a new account.
    expect((await h.signInEmail("pilot@example.com")).accountId).not.toBe(session.accountId);
  });

  it("accepts an emailed code of the purpose unlink as the proof, and refuses a code of another purpose", async () => {
    const { h, session } = await twoMethods();
    const wrongPurpose = await h.emailProof("pilot@example.com", "link", session.token);
    expect((await unlink(h, session.token, "vatsim_connect", wrongPurpose)).status).toBe(401);
    const right = await h.emailProof("pilot@example.com", "unlink", session.token);
    expect((await unlink(h, session.token, "vatsim_connect", right)).status).toBe(200);
  });

  it("does not unlink on the strength of a session token alone, or with a proof for another account", async () => {
    const { h, session } = await twoMethods();
    await h.signInVatsim("7654321");
    expect((await h.account("POST", "/v1/account/identities/unlink", { schemaVersion: "1.0", method: "email_otp" }, session.token)).status).toBe(400);
    expect((await unlink(h, session.token, "email_otp", h.vatsimProof("7654321"))).status).toBe(403);
    expect((await unlink(h, session.token, "email_otp", { method: "email_otp", challengeId: "chl_nothing", code: "12345678" })).status).toBe(401);
    expect((await h.account("POST", "/v1/account/identities/unlink", { schemaVersion: "1.0", method: "email_otp", proof: h.vatsimProof("1234567") })).status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, session.token)).json.identities).toHaveLength(2);
  });

  it("keeps the last identity, and answers 404 for a method the account does not have", async () => {
    const h = makeHarness();
    const only = await h.signInVatsim("1234567");
    const last = await unlink(h, only.token, "vatsim_connect", h.vatsimProof("1234567"));
    expect(last.status).toBe(403);
    expect(last.json).toEqual({ schemaVersion: "1.0", code: "permission_denied", remedy: "none" });
    expect((await unlink(h, only.token, "email_otp", h.vatsimProof("1234567"))).status).toBe(404);
    expect((await h.account("GET", "/v1/account", undefined, only.token)).json.identities).toHaveLength(1);
  });

  it("never leaves an account without an identity when both methods are unlinked at once", async () => {
    const { h, session } = await twoMethods();
    const proof = h.vatsimProof("1234567");
    const results = await Promise.all([unlink(h, session.token, "email_otp", proof), unlink(h, session.token, "vatsim_connect", proof)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM identities WHERE account_id = ?").bind(session.accountId).first<{ n: number }>())?.n).toBe(1);
  });
});

describe("code purposes", () => {
  it("accepts a code only for the purpose it was requested for, and counts the refused try", async () => {
    const h = makeHarness();
    const session = await h.signInEmail("pilot@example.com");
    for (const issued of ["link", "unlink", "delete"] as const) {
      const proof = await h.emailProof("pilot@example.com", issued, session.token);
      expect((await h.account("POST", "/v1/auth/sign-in", signIn(proof))).status, issued).toBe(401);
      expect((await env.DB.prepare("SELECT failed_attempts AS n FROM otp_challenges WHERE id = ?").bind(proof.challengeId).first<{ n: number }>())?.n, issued).toBe(1);
    }
  });

  it("does not let a sign-in code delete the account, or a delete code sign in", async () => {
    const h = makeHarness();
    const session = await h.signInEmail("pilot@example.com");
    const signInCode = await h.emailProof("pilot@example.com", "sign_in");
    const del = await h.account("POST", "/v1/account/delete", { schemaVersion: "1.0", confirm: "delete_account", proof: signInCode }, session.token);
    expect(del.status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, session.token)).status).toBe(200);
    const deleteCode = await h.emailProof("pilot@example.com", "delete", session.token);
    expect((await h.account("POST", "/v1/auth/sign-in", signIn(deleteCode))).status).toBe(401);
  });

  it("names the purpose in the email, and what deleting deletes", () => {
    const text = (purpose: "sign_in" | "link" | "unlink" | "delete") => otpMessage("pilot@example.com", "12345678", purpose);
    expect(text("sign_in")).toEqual({
      to: "pilot@example.com",
      subject: "SimPlate sign-in code",
      text: "Your SimPlate sign-in code is 12345678.\nIt expires in 10 minutes.\nIf you did not ask for it, ignore this email. Do not share it.",
    });
    expect(text("link").subject).toBe("SimPlate code to add a sign-in method");
    expect(text("link").text.split("\n")[0]).toBe("Your SimPlate code to add a sign-in method is 12345678.");
    expect(text("unlink").text.split("\n")[0]).toBe("Your SimPlate code to remove a sign-in method is 12345678.");
    expect(text("delete").text).toBe(
      "Your SimPlate code to delete your account is 12345678.\nEntering it deletes your account and all synced data. It expires in 10 minutes.\nIf you did not ask for it, ignore this email. Do not share it.",
    );
    // Each email holds the code once, and no other digits.
    for (const purpose of ["sign_in", "link", "unlink", "delete"] as const) {
      expect(text(purpose).text.match(/\d+/g)).toEqual(["12345678", "10"]);
    }
  });

  it("asks a session for any code that changes the account, and an address of the account for unlink and delete", async () => {
    const h = makeHarness();
    const session = await h.signInEmail("pilot@example.com");
    const start = (purpose: string, email: string, token?: string) => h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose, email }, token);
    for (const purpose of ["link", "unlink", "delete"]) expect((await start(purpose, "pilot@example.com")).status, purpose).toBe(401);
    expect((await start("link", "new@example.com", session.token)).status).toBe(200);
    expect((await start("unlink", "pilot@example.com", session.token)).status).toBe(200);
    expect((await start("delete", "PILOT@example.com", session.token)).status).toBe(200);
    // Not an address of the account: no mail is sent.
    const sent = h.mailer.sent.length;
    for (const purpose of ["unlink", "delete"]) expect((await start(purpose, "stranger@example.com", session.token)).status, purpose).toBe(403);
    expect(h.mailer.sent).toHaveLength(sent);
  });
});

describe("VC-SYNC-1 account deletion", () => {
  it("needs a fresh proof of an identity of the account, and the right confirmation", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1234567");
    const other = await h.signInVatsim("7654321");
    const proof = { method: "vatsim_connect", authorizationCode: "test-vatsim-7654321", redirectUri: "simplate://signin" };
    // A proof for someone else's identity.
    const notOwner = await h.account("POST", "/v1/account/delete", { schemaVersion: "1.0", confirm: "delete_account", proof }, a.token);
    expect(notOwner.status).toBe(403);
    // A session alone, and a wrong confirmation, are refused before anything is checked.
    expect((await h.account("POST", "/v1/account/delete", { schemaVersion: "1.0", confirm: "yes", proof }, a.token)).status).toBe(400);
    expect((await h.account("POST", "/v1/account/delete", { schemaVersion: "1.0", confirm: "delete_account", proof }, undefined)).status).toBe(401);
    expect((await h.account("GET", "/v1/account", undefined, a.token)).status).toBe(200);
    expect((await h.account("GET", "/v1/account", undefined, other.token)).status).toBe(200);
  });

  it("removes every row of the account and nothing of another", async () => {
    const h = makeHarness();
    const a = await h.signInEmail("pilot@example.com");
    const b = await h.signInVatsim("7654321");
    const { createFlight, ink, choose } = await import("../support/accounts");
    const flight = uid("flt");
    expect((await h.push(a, [createFlight(flight), choose(flight, "arrivalRunway", "34L"), ink(a, flight)])).status).toBe(200);
    const otherFlight = uid("flt");
    expect((await h.push(b, [createFlight(otherFlight)])).status).toBe(200);
    await env.DB.prepare("INSERT INTO otp_challenges (id, email, code_hash, created_at, expires_at) VALUES ('leftover_1', 'pilot@example.com', 'x', ?, ?)").bind(new Date(h.clock.now()).toISOString(), new Date(h.clock.now() + 1000).toISOString()).run();

    const res = await h.account(
      "POST", "/v1/account/delete",
      { schemaVersion: "1.0", confirm: "delete_account", proof: await h.emailProof("pilot@example.com", "delete", a.token) },
      a.token,
    );
    expect(res.status).toBe(204);

    // Every table that has an account_id column holds nothing of the account.
    const tables = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").all<{ name: string }>();
    let checked = 0;
    for (const { name } of tables.results) {
      const columns = await env.DB.prepare(`SELECT name FROM pragma_table_info('${name}')`).all<{ name: string }>();
      if (!columns.results.some((c) => c.name === "account_id")) continue;
      const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${name} WHERE account_id = ?`).bind(a.accountId).first<{ n: number }>();
      expect(rows?.n, name).toBe(0);
      checked++;
    }
    expect(checked).toBe(7);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE id = ?").bind(a.accountId).first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM otp_challenges WHERE email = 'pilot@example.com'").first<{ n: number }>())?.n).toBe(0);
    // The session is gone, the same email can start a new account, and the other account is untouched.
    expect((await h.account("GET", "/v1/account", undefined, a.token)).status).toBe(401);
    expect((await h.signInEmail("pilot@example.com")).accountId).not.toBe(a.accountId);
    expect((await h.sync("GET", `/v1/sync/flights/${otherFlight}`, undefined, b.token)).status).toBe(200);
  });

  it("lists every table, so a new table must be added to the deletion check", async () => {
    const tables = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' ORDER BY name").all<{ name: string }>();
    const withAccount: string[] = [];
    const without: string[] = [];
    for (const { name } of tables.results) {
      const columns = await env.DB.prepare(`SELECT name FROM pragma_table_info('${name}')`).all<{ name: string }>();
      (columns.results.some((c) => c.name === "account_id") ? withAccount : without).push(name);
    }
    // Tables without account_id hold no user data: schema metadata, a guard, codes that expire, and catalog rights.
    // The accounts table is keyed by id. Deleting its row cascades to every table that has account_id.
    expect(without).toEqual(["accounts", "asset_rights", "otp_challenges", "schema_meta", "sync_guard"]);
    expect(withAccount).toEqual(["annotation_elements", "devices", "flight_versions", "flights", "identities", "sessions", "sync_log"]);
  });
});

describe("request handling", () => {
  it("rejects a wrong method, content type, size and shape without detail", async () => {
    const h = makeHarness();
    expect((await h.account("GET", "/v1/auth/sign-in")).status).toBe(405);
    const text = await h.accountDeps.limiter.check([]);
    expect(text.allowed).toBe(true);
    const wrongType = await import("../../src/accounts/handler").then((m) =>
      m.handleAccounts(new Request("https://cloud.test/v1/auth/email/start", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), h.accountDeps),
    );
    expect(wrongType.status).toBe(415);
    const big = await h.account("POST", "/v1/auth/email/start", `{"schemaVersion":"1.0","email":"a@b.co","pad":"${"x".repeat(20_000)}"}`);
    expect(big.status).toBe(413);
    const shape = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "not an address" });
    expect(shape.status).toBe(400);
    expect(shape.json).toEqual({ schemaVersion: "1.0", code: "internal", remedy: "none" });
    const major = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "2.0", email: "pilot@example.com" });
    expect(major.status).toBe(400);
    expect(major.json.code).toBe("unsupported_schema_version");
    const garbage = await h.account("POST", "/v1/auth/email/start", "{not json");
    expect(garbage.status).toBe(400);
  });

  it("limits requests per client before they reach the database", async () => {
    let allowed = 2;
    const h = makeHarness({ limiter: { check: () => Promise.resolve(allowed-- > 0 ? { allowed: true } : { allowed: false, retryAfterSeconds: 7 }) } });
    await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "a@example.com" });
    await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "b@example.com" });
    const res = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "sign_in", email: "c@example.com" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(h.mailer.sent).toHaveLength(2);
  });

  it("never writes to the console", async () => {
    const seen: string[] = [];
    const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const key of Object.keys(originals) as (keyof typeof originals)[]) console[key] = (...args: unknown[]) => void seen.push(args.join(" "));
    try {
      const h = makeHarness();
      const session = await h.signInEmail("pilot@example.com");
      await h.account("GET", "/v1/account", undefined, session.token);
      await h.account("POST", "/v1/auth/sign-in", signIn(emailProof("chl_nothing", "12345678")));
    } finally {
      Object.assign(console, originals);
    }
    expect(seen).toEqual([]);
  });
});
