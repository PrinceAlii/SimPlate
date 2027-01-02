/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- response bodies are untyped JSON, and each test asserts an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFlight, makeHarness, resetDatabase, uid } from "../support/accounts";

// Regression tests for security review finding F-04: a stolen session token must not be enough to link a sign-in
// method, remove one, or delete the account. The tests changed when the finding was fixed. Each test says how.

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

const count = async (sql: string, ...params: (string | number)[]): Promise<number> =>
  (await env.DB.prepare(sql).bind(...params).first<{ n: number }>())?.n ?? -1;

/** A VATSIM-only account with a flight, and a thief who holds its session token and controls thief@example.com. */
async function setup() {
  const h = makeHarness();
  const victim = await h.signInVatsim("1234567");
  expect((await h.push(victim, [createFlight(uid("flt"))])).status).toBe(200);
  return { h, victim };
}

describe("F-04 a stolen session cannot take over an account by linking its own email", () => {
  // Changed for the fix. The review's test requested the thief's code with the old request body, which no longer
  // validates, so it would have passed without testing anything. Every request here is well formed, and each
  // assertion names the status that shows the refusal came from the step-up and not from the request shape.
  it("does not link a new sign-in method on the strength of a session token alone", async () => {
    const { h, victim } = await setup();
    const thief = await h.emailProof("thief@example.com", "link", victim.token);

    // The body of the old contract, with no proof of an existing identity.
    const old = await h.account("POST", "/v1/account/identities", { schemaVersion: "1.0", proof: thief }, victim.token);
    expect(old.status).toBe(400);
    // A step-up that is not valid.
    const forged = await h.account("POST", "/v1/account/identities", { schemaVersion: "1.0", existingProof: { method: "email_otp", challengeId: "chl_nothing", code: "12345678" }, proof: thief }, victim.token);
    expect(forged.status).toBe(401);
    // The thief's own mailbox as the step-up: it is not an identity of the account.
    const second = await h.emailProof("thief@example.com", "link", victim.token);
    const own = await h.account("POST", "/v1/account/identities", { schemaVersion: "1.0", existingProof: second, proof: thief }, victim.token);
    expect(own.status).toBe(403);
    // Another account's VATSIM identity as the step-up.
    await h.signInVatsim("7654321");
    const other = await h.account("POST", "/v1/account/identities", { schemaVersion: "1.0", existingProof: h.vatsimProof("7654321"), proof: await h.emailProof("thief@example.com", "link", victim.token) }, victim.token);
    expect(other.status).toBe(403);

    expect(await count("SELECT COUNT(*) AS n FROM identities WHERE account_id = ?", victim.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM identities WHERE subject = 'thief@example.com'")).toBe(0);
  });

  it("does not let a code for another purpose link a method", async () => {
    const { h, victim } = await setup();
    const signInCode = await h.emailProof("thief@example.com", "sign_in");
    const res = await h.account("POST", "/v1/account/identities", { schemaVersion: "1.0", existingProof: h.vatsimProof("1234567"), proof: signInCode }, victim.token);
    expect(res.status).toBe(401);
    expect(await count("SELECT COUNT(*) AS n FROM identities WHERE account_id = ?", victim.accountId)).toBe(1);
  });

  // Changed for the fix. The review's test linked the thief's mailbox first, and then deleted the account with
  // a code sent to it. The link step is refused now, so the test makes the strongest attempt that is left: the
  // thief signs in on a separate account of their own and offers that mailbox, and every kind of code for it,
  // to delete the victim's account.
  it("does not let a stolen session token and the thief's own mailbox delete the account", async () => {
    const { h, victim } = await setup();
    await h.signInEmail("thief@example.com"); // the thief's own account, with the thief's mailbox as its identity
    const del = (proof: unknown) => h.account("POST", "/v1/account/delete", { schemaVersion: "1.0", confirm: "delete_account", proof }, victim.token);

    // A delete code for the mailbox cannot even be requested for another account's address.
    const refused = await h.account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose: "delete", email: "thief@example.com" }, victim.token);
    expect(refused.status).toBe(403);
    // A code of another purpose, for the thief's own mailbox, is refused.
    expect((await del(await h.emailProof("thief@example.com", "sign_in"))).status).toBe(401);
    expect((await del(await h.emailProof("thief@example.com", "link", victim.token))).status).toBe(401);
    // A delete code for the mailbox of the thief's own account, requested from the thief's own session, is
    // for an identity that is not the victim's.
    const thiefSession = await h.signInEmail("thief@example.com");
    const theirs = await del(await h.emailProof("thief@example.com", "delete", thiefSession.token));
    expect(theirs.status).toBe(403);

    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", victim.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM flights WHERE account_id = ?", victim.accountId)).toBe(1);
  });

  it("does not let a stolen session token remove the pilot's own method", async () => {
    const { h, victim } = await setup();
    const res = await h.account(
      "POST", "/v1/account/identities",
      { schemaVersion: "1.0", existingProof: h.vatsimProof("1234567"), proof: await h.emailProof("pilot@example.com", "link", victim.token) },
      victim.token,
    );
    expect(res.status).toBe(200);
    const thiefSession = await h.signInEmail("thief@example.com");
    const unlink = await h.account(
      "POST", "/v1/account/identities/unlink",
      { schemaVersion: "1.0", method: "email_otp", proof: await h.emailProof("thief@example.com", "unlink", thiefSession.token) },
      victim.token,
    );
    expect(unlink.status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM identities WHERE account_id = ?", victim.accountId)).toBe(2);
  });

  it("lets the pilot remove a method that was linked by someone else", async () => {
    // The recovery path: the pilot proves the identity they keep and removes the other one.
    const { h, victim } = await setup();
    await h.account(
      "POST", "/v1/account/identities",
      { schemaVersion: "1.0", existingProof: h.vatsimProof("1234567"), proof: await h.emailProof("thief@example.com", "link", victim.token) },
      victim.token,
    );
    const res = await h.account(
      "POST", "/v1/account/identities/unlink",
      { schemaVersion: "1.0", method: "email_otp", proof: h.vatsimProof("1234567") },
      victim.token,
    );
    expect(res.status).toBe(200);
    expect(res.json.identities.map((i: { method: string }) => i.method)).toEqual(["vatsim_connect"]);
  });
});
