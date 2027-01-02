/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- response bodies are untyped JSON, and each test asserts an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { validateContract } from "../../src/contracts/validate";
import { exportAccount, getFlight, LIST_PAGE } from "../../src/sync/read";
import { createFlight, field, ink, makeHarness, resetDatabase, SHA, uid } from "../support/accounts";

// Regression tests for the cost of reading: security review finding F-07, and N-4 (lists that cut off silently).

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

/** Inserts revisions of one field directly. A client can reach the same state with 600 pushes of 50 edits. */
async function seedRevisions(accountId: string, deviceId: string, flight: string, rows: number): Promise<void> {
  await env.DB.prepare(
    `WITH RECURSIVE c(n) AS (SELECT 2 UNION ALL SELECT n + 1 FROM c WHERE n < ?)
     INSERT INTO flight_versions (account_id, flight_id, field, rev, value, device_id, at, server_rev, restored_from_rev)
     SELECT ?, ?, 'title', n, '"t' || n || '"', ?, '2026-12-30T00:20:00Z', 1, NULL FROM c`,
  ).bind(rows + 1, accountId, flight, deviceId).run();
}

describe("F-07 reading a flight or an export is linear in the revisions of one field", () => {
  it("reads a flight with 100,000 title revisions in under 1 second", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), field(flight, "title", "first", 0)]);
    await seedRevisions(s.accountId, s.deviceId, flight, 100_000);
    const t0 = Date.now();
    const view = await getFlight(h.sql, s.accountId, flight);
    const elapsed = Date.now() - t0;
    expect(elapsed, "100000 revisions").toBeLessThan(1000);
    expect(view?.["title"]).toMatchObject({ value: "t100001", rev: 100_001 });
  });

  it("exports an account with 100,000 title revisions in under 1 second, with the current title", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), field(flight, "title", "first", 0)]);
    await seedRevisions(s.accountId, s.deviceId, flight, 100_000);
    const t0 = Date.now();
    const exported = await exportAccount(h.sql, s.accountId, "2027-01-01T00:00:00Z");
    expect(Date.now() - t0, "100000 revisions").toBeLessThan(1000);
    expect(JSON.stringify(exported)).toContain("t100001");
    expect(JSON.stringify(exported)).not.toContain("t100000");
  });

  it("still reads every revision of a choice, because its history is shown", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), ...["16R", "34L", "16L"].map((value, i) => ({ kind: "flight_choice" as const, clientOpId: uid("cop"), flightId: flight, at: `2027-01-01T0${i}:00:00Z`, field: "arrivalRunway" as const, value }))]);
    const view = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, s.token)).json;
    expect(view.choices.arrivalRunway.history.map((e: { rev: number }) => e.rev)).toEqual([1, 2]);
    expect(view.choices.arrivalRunway).toMatchObject({ value: "16L", rev: 3 });
    const exported = (await h.sync("GET", "/v1/sync/export", undefined, s.token)).json;
    expect(exported.changes.filter((c: { kind: string }) => c.kind === "flight_choice").map((c: { value: string }) => c.value)).toEqual(["16R", "34L", "16L"]);
  });
});

describe("N-4 the flight list and the plate list say when they are cut off", () => {
  it("pages the flight list in creation order, and marks the last page", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const rows = LIST_PAGE + 250;
    await env.DB.prepare(
      `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ?)
       INSERT INTO flights (account_id, flight_id, created_rev, updated_rev, deleted_rev) SELECT ?, 'flight_' || printf('%05d', n), n, n, CASE WHEN n % 2 = 0 THEN n ELSE NULL END FROM c`,
    ).bind(rows, s.accountId).run();
    const first = await h.sync("GET", "/v1/sync/flights", undefined, s.token);
    expect(validateContract("sync-flight-list", first.json)).toEqual({ ok: true });
    expect(first.json.flights).toHaveLength(LIST_PAGE);
    expect(first.json).toMatchObject({ hasMore: true, nextAfter: LIST_PAGE });
    const second = await h.sync("GET", `/v1/sync/flights?after=${first.json.nextAfter}`, undefined, s.token);
    expect(validateContract("sync-flight-list", second.json)).toEqual({ ok: true });
    expect(second.json.hasMore).toBe(false);
    expect(second.json).not.toHaveProperty("nextAfter");
    expect([...first.json.flights, ...second.json.flights].map((f: { flightId: string }) => f.flightId)).toEqual(
      Array.from({ length: rows }, (_, i) => `flight_${String(i + 1).padStart(5, "0")}`),
    );
  });

  it("pages the plate list, and every plate is in exactly one page", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight)]);
    const rows = LIST_PAGE + 5;
    await env.DB.prepare(
      `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ?)
       INSERT INTO annotation_elements (account_id, element_id, flight_id, asset_sha256, edition, doc, created_rev, updated_rev, deleted_rev)
       SELECT ?, 'element_' || n, ?, ?, 'ed|' || printf('%05d', n), '{}', 1, 1, NULL FROM c`,
    ).bind(rows, s.accountId, flight, SHA).run();
    const first = await h.sync("GET", "/v1/sync/plates", undefined, s.token);
    expect(validateContract("sync-plates", first.json)).toEqual({ ok: true });
    expect(first.json).toMatchObject({ hasMore: true });
    const second = await h.sync("GET", `/v1/sync/plates?after=${encodeURIComponent(first.json.nextAfter)}`, undefined, s.token);
    expect(validateContract("sync-plates", second.json)).toEqual({ ok: true });
    expect(second.json.hasMore).toBe(false);
    const editions = [...first.json.plates, ...second.json.plates].map((p: { edition: string }) => p.edition);
    expect(editions).toHaveLength(rows);
    expect(new Set(editions).size).toBe(rows);
  });

  it("marks a short list as complete, and keeps a live annotation list that fits in one page", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), ink(s, flight)]);
    expect((await h.sync("GET", "/v1/sync/flights", undefined, s.token)).json).toMatchObject({ hasMore: false });
    expect((await h.sync("GET", "/v1/sync/plates", undefined, s.token)).json).toMatchObject({ hasMore: false, plates: [expect.objectContaining({ noteCount: 1 })] });
  });

  it("refuses a malformed, repeated or unknown cursor", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    for (const path of [
      "/v1/sync/flights?after=abc", "/v1/sync/flights?after=-1", "/v1/sync/flights?after=1&after=2", "/v1/sync/flights?since=1", "/v1/sync/flights?after=",
      "/v1/sync/plates?after=abc", `/v1/sync/plates?after=${"x".repeat(300)}`, "/v1/sync/plates?after=flt_000001|nothex|e", "/v1/sync/plates?after=a&after=b", "/v1/sync/plates?limit=5",
    ]) {
      expect((await h.sync("GET", path, undefined, s.token)).status, path).toBe(400);
    }
  });
});
