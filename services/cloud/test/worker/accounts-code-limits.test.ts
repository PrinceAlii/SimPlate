/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- response bodies are untyped JSON, and each test asserts an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OTP } from "../../src/accounts/otp-limits";
import { makeHarness, resetDatabase, type Harness } from "../support/accounts";

// Regression tests for the limits on emailed codes: security review findings F-01, F-02 and F-03.
// F-02 and F-03 tests changed when the findings were fixed. Each of those tests says how.

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

const count = async (sql: string, ...params: (string | number)[]): Promise<number> =>
  (await env.DB.prepare(sql).bind(...params).first<{ n: number }>())?.n ?? -1;

/** A start request as seen from one client address. */
const start = (h: Harness, email: string, client: string, purpose = "sign_in") =>
  h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose, email }, undefined, { "cf-connecting-ip": client });

const STRANGER = "198.51.100.1";
const PILOT = "203.0.113.9";

describe("F-01 parallel code requests pass the limits", () => {
  it("issues at most 3 codes to one address from one client in 15 minutes, however the requests are timed", async () => {
    const h = makeHarness();
    const replies = await Promise.all(Array.from({ length: 25 }, () => start(h, "victim@example.com", STRANGER)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(OTP.startsPerEmail);
    expect(replies.filter((r) => r.status === 429)).toHaveLength(25 - OTP.startsPerEmail);
    expect(h.mailer.sent).toHaveLength(OTP.startsPerEmail);
    expect(await count("SELECT COUNT(*) AS n FROM otp_challenges")).toBe(OTP.startsPerEmail);
  });

  it("issues at most 6 codes to one address from all clients together", async () => {
    const h = makeHarness();
    const replies = await Promise.all(Array.from({ length: 25 }, (_, i) => start(h, "victim@example.com", `192.0.2.${i + 1}`)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(OTP.startsPerEmailAllClients);
    expect(h.mailer.sent).toHaveLength(OTP.startsPerEmailAllClients);
  });

  it("issues at most 20 codes a day to one client, across addresses", async () => {
    const h = makeHarness();
    const replies = await Promise.all(Array.from({ length: 40 }, (_, i) => start(h, `stranger${i}@example.net`, STRANGER)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(OTP.startsPerClientPerDay);
    expect(h.mailer.sent).toHaveLength(OTP.startsPerClientPerDay);
  });

  it("issues no more than the daily total for all clients, however the requests are timed", async () => {
    const h = makeHarness();
    const seeded = new Date(h.clock.now() - 1000).toISOString();
    await env.DB.batch(
      Array.from({ length: OTP.startsPerDay - 3 }, (_, i) =>
        env.DB.prepare("INSERT INTO otp_challenges (id, email, code_hash, created_at, expires_at) VALUES (?, ?, 'x', ?, ?)").bind(`seed_${String(i).padStart(6, "0")}`, `seed${i}@example.com`, seeded, seeded),
      ),
    );
    const replies = await Promise.all(Array.from({ length: 12 }, (_, i) => start(h, `pilot${i}@example.com`, `192.0.2.${i + 1}`)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(3);
    expect(await count("SELECT COUNT(*) AS n FROM otp_challenges")).toBe(OTP.startsPerDay);
  });

  it("tells a refused client when to ask again, for each limit", async () => {
    const h = makeHarness();
    for (let i = 0; i < OTP.startsPerEmail; i++) expect((await start(h, "victim@example.com", STRANGER)).status).toBe(200);
    h.clock.advance(60_000);
    const refused = await start(h, "victim@example.com", STRANGER);
    expect(refused.status).toBe(429);
    expect(refused.json).toEqual({ schemaVersion: "1.0", code: "rate_limited", remedy: "retry" });
    // The first code was issued 60 seconds ago, so the allowance is back 14 minutes after this moment.
    expect(Number(refused.headers.get("retry-after"))).toBe(OTP.startWindowMs / 1000 - 60);
    h.clock.advance(OTP.startWindowMs);
    expect((await start(h, "victim@example.com", STRANGER)).status).toBe(200);
  });
});

describe("F-02 a stranger cannot keep a pilot from getting a sign-in code", () => {
  // Changed for the fix. The review's test had one requester ask three times, then asked for a fourth code as
  // "the pilot" and expected 200. The harness sends every request from the same client unless it sets a
  // header, and F-01 requires that one client gets at most 3 codes for an address, so the two tests could not
  // both pass. The fix keys the request limit on the address and the client, so the pilot's request comes from
  // another client and is not counted against the stranger.
  //
  // Not taken: the review's first suggestion, to verify by address and code and count tries per address. A
  // stranger could then use up the pilot's tries with wrong guesses. With tries counted per challenge, a
  // stranger only reaches the challenges they started themselves, because only the requester gets the id.
  it("lets the pilot request a code, and sign in with it, after a stranger has asked for three", async () => {
    const h = makeHarness();
    for (let i = 0; i < OTP.startsPerEmail; i++) expect((await start(h, "pilot@example.com", STRANGER)).status).toBe(200);
    expect((await start(h, "pilot@example.com", STRANGER)).status).toBe(429);

    const pilot = await start(h, "pilot@example.com", PILOT);
    expect(pilot.status).toBe(200);
    const signIn = await h.account("POST", "/v1/auth/sign-in", {
      schemaVersion: "1.0",
      proof: { method: "email_otp", challengeId: pilot.json.challengeId, code: h.mailer.codeFor("pilot@example.com") },
      device: h.device(),
    });
    expect(signIn.status).toBe(200);
  });

  it("stops a stranger from using up the tries of the pilot's code", async () => {
    const h = makeHarness();
    const stranger = await start(h, "pilot@example.com", STRANGER);
    const pilot = await start(h, "pilot@example.com", PILOT);
    const code = h.mailer.codeFor("pilot@example.com");
    const wrong = code === "00000000" ? "11111111" : "00000000";
    // The stranger has only their own challenge id. Guessing on it does not touch the pilot's challenge.
    for (let i = 0; i < OTP.maxAttempts; i++) {
      await h.account("POST", "/v1/auth/sign-in", { schemaVersion: "1.0", proof: { method: "email_otp", challengeId: stranger.json.challengeId, code: wrong }, device: h.device() });
    }
    const signIn = await h.account("POST", "/v1/auth/sign-in", { schemaVersion: "1.0", proof: { method: "email_otp", challengeId: pilot.json.challengeId, code }, device: h.device() });
    expect(signIn.status).toBe(200);
  });

  it("can still be blocked from one inbox by clients working together, but only for the window", async () => {
    const h = makeHarness();
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < OTP.startsPerEmail; j++) expect((await start(h, "pilot@example.com", `192.0.2.${i + 1}`)).status).toBe(200);
    }
    expect(h.mailer.sent).toHaveLength(OTP.startsPerEmailAllClients);
    expect((await start(h, "pilot@example.com", PILOT)).status).toBe(429);
    h.clock.advance(OTP.startWindowMs + 1000);
    expect((await start(h, "pilot@example.com", PILOT)).status).toBe(200);
  });
});

describe("F-03 one requester cannot use up the daily code allowance of every pilot", () => {
  // Changed for the fix. The review's test had one requester ask for 500 codes for 500 addresses and expected
  // all 500 to be issued before checking that a pilot still gets one. That is the defect. One client now gets
  // 20 codes a day, and the test asserts that, and that a pilot from another client is still served.
  //
  // Not taken: a reserved share of the daily total for addresses that already have an account. It would make
  // the answer to a start request depend on whether the address has an account, once the total is high, which
  // lets a caller find out which addresses are registered.
  it("stops a requester at its own daily allowance, and still serves a pilot from another client", async () => {
    const h = makeHarness();
    let issued = 0;
    for (let i = 0; i < OTP.startsPerDay; i++) {
      const res = await start(h, `stranger${i}@example.net`, STRANGER);
      if (res.status === 200) issued++;
      else expect(res.status).toBe(429);
    }
    expect(issued).toBe(OTP.startsPerClientPerDay);
    expect(await count("SELECT COUNT(*) AS n FROM otp_challenges")).toBe(OTP.startsPerClientPerDay);
    expect((await start(h, "pilot@example.com", PILOT)).status).toBe(200);
  });

  it("gives the same requester a fresh allowance the next day", async () => {
    const h = makeHarness();
    for (let i = 0; i < OTP.startsPerClientPerDay; i++) expect((await start(h, `a${i}@example.net`, STRANGER)).status).toBe(200);
    const refused = await start(h, "b@example.net", STRANGER);
    expect(refused.status).toBe(429);
    h.clock.advance(24 * 60 * 60_000 + 1000);
    expect((await start(h, "b@example.net", STRANGER)).status).toBe(200);
  });

  it("stores the requester only as a keyed hash that leaves with the challenge", async () => {
    const h = makeHarness();
    await start(h, "pilot@example.com", PILOT);
    const rows = (await env.DB.prepare("SELECT * FROM otp_challenges").all()).results;
    expect(JSON.stringify(rows)).not.toContain(PILOT);
    expect((rows[0] as { client: string }).client).toMatch(/^[0-9a-f]{32}$/);
    h.clock.advance(OTP.retentionMs + 1000);
    await start(h, "other@example.com", STRANGER);
    expect(await count("SELECT COUNT(*) AS n FROM otp_challenges WHERE email = 'pilot@example.com'")).toBe(0);
  });
});
