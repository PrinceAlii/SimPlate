/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- response bodies are untyped JSON, and each test asserts an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SYNC_LIMITS } from "../../src/sync/apply";
import { choose, createFlight, deleteFlight, field, ink, inkOp, makeHarness, resetDatabase, uid } from "../support/accounts";

// Regression tests for the storage quota and the row limits: security review findings F-05, F-06, F-13 and F-14.
// F-14's test changed when the finding was fixed. It says how.

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

const count = async (sql: string, ...params: (string | number)[]): Promise<number> =>
  (await env.DB.prepare(sql).bind(...params).first<{ n: number }>())?.n ?? -1;
const bytesUsed = (accountId: string) => count("SELECT bytes_used AS n FROM accounts WHERE id = ?", accountId);
const outcome = (res: { json: { results: { outcome: string }[] } }, i = 0) => res.json.results[i]?.outcome;

describe("F-05 an account at its storage limit can delete to get below it", () => {
  async function full() {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    const stroke = ink(s, flight);
    expect((await h.push(s, [createFlight(flight), stroke])).status).toBe(200);
    await env.DB.prepare("UPDATE accounts SET bytes_used = ? WHERE id = ?").bind(SYNC_LIMITS.bytesPerAccount, s.accountId).run();
    return { h, s, flight, targetId: stroke.kind === "annotation" ? stroke.annotation.opId : "" };
  }

  it("applies an annotation removal when the account is full", async () => {
    const { h, s, flight, targetId } = await full();
    const removal = await h.push(s, [inkOp(s, flight, "remove", targetId)]);
    expect(outcome(removal)).toBe("applied");
    // The stored total is the true sum again, and below the limit.
    expect(await bytesUsed(s.accountId)).toBe(await count("SELECT COALESCE(SUM(size), 0) AS n FROM sync_log WHERE account_id = ?", s.accountId));
    expect(await bytesUsed(s.accountId)).toBeLessThan(SYNC_LIMITS.bytesPerAccount);
  });

  it("applies a flight delete when the account is full", async () => {
    const { h, s, flight } = await full();
    const deletion = await h.push(s, [deleteFlight(flight)]);
    expect(outcome(deletion)).toBe("applied");
    expect(await bytesUsed(s.accountId)).toBeLessThan(SYNC_LIMITS.bytesPerAccount);
  });

  it("still refuses a change that adds content when the account is full, including an update and an ignored change", async () => {
    const { h, s, flight, targetId } = await full();
    const refused = await h.push(s, [
      field(flight, "notes", "more", 0), choose(flight, "approach", "ILS 16R"), ink(s, flight), inkOp(s, flight, "update", targetId),
    ]);
    expect(refused.json.results.map((r: { outcome: string; reason?: string }) => `${r.outcome}:${r.reason}`)).toEqual(Array.from({ length: 4 }, () => "rejected:limit_reached"));
    await h.push(s, [deleteFlight(flight)]);
    // Deleted flight: a change for it would be ignored, and an ignored change is stored, so it counts too.
    await env.DB.prepare("UPDATE accounts SET bytes_used = ? WHERE id = ?").bind(SYNC_LIMITS.bytesPerAccount, s.accountId).run();
    expect(outcome(await h.push(s, [choose(flight, "approach", "ILS 16R")]))).toBe("rejected");
  });

  it("lets deletes use only the reserve above the limit", async () => {
    const { h, s, flight } = await full();
    await env.DB.prepare("UPDATE accounts SET bytes_used = ? WHERE id = ?").bind(SYNC_LIMITS.bytesPerAccount + SYNC_LIMITS.freeingReserveBytes, s.accountId).run();
    expect(outcome(await h.push(s, [deleteFlight(flight)]))).toBe("rejected");
  });
});

describe("F-06 ignored changes are stored at a cost", () => {
  it("counts every stored change against the account's quota", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), deleteFlight(flight)]);
    const before = await bytesUsed(s.accountId);
    const rowsBefore = await count("SELECT COUNT(*) AS n FROM sync_log WHERE account_id = ?", s.accountId);
    for (let i = 0; i < 4; i++) await h.push(s, Array.from({ length: 50 }, () => deleteFlight(flight)));
    const rows = await count("SELECT COUNT(*) AS n FROM sync_log WHERE account_id = ?", s.accountId);
    expect(rows - rowsBefore).toBe(200); // 200 more rows are stored ...
    expect(await bytesUsed(s.accountId)).toBe(before + 200 * SYNC_LIMITS.rowBytes); // ... and each one costs the same
  });

  it("stops an account that keeps sending ignored changes at the quota", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), deleteFlight(flight)]);
    await env.DB.prepare("UPDATE accounts SET bytes_used = ? WHERE id = ?").bind(SYNC_LIMITS.bytesPerAccount - SYNC_LIMITS.rowBytes * 2, s.accountId).run();
    const res = await h.push(s, Array.from({ length: 4 }, () => deleteFlight(flight)));
    expect(res.json.results.map((r: { outcome: string }) => r.outcome)).toEqual(["ignored", "ignored", "rejected", "rejected"]);
  });

  it("does not store the same ignored change twice, or charge for the repeat", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), deleteFlight(flight)]);
    const again = deleteFlight(flight);
    await h.push(s, [again]);
    const used = await bytesUsed(s.accountId);
    expect((await h.push(s, [again])).json.results[0]).toMatchObject({ outcome: "duplicate", originalOutcome: "ignored" });
    expect(await bytesUsed(s.accountId)).toBe(used);
  });
});

describe("F-13 the quota counts bytes, and the copies a change stores", () => {
  it("stores no more bytes of change bodies than bytes_used says", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), field(flight, "notes", "\u6f22".repeat(20_000), 0)]); // 1 unit and 3 bytes each
    const used = await bytesUsed(s.accountId);
    const stored = await count("SELECT COALESCE(SUM(LENGTH(CAST(body AS BLOB))), 0) AS n FROM sync_log WHERE account_id = ?", s.accountId);
    expect(used).toBeGreaterThanOrEqual(stored);
  });

  it("counts the body, the copy in the version table and the row, for a note of multi-byte text", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    const text = "\u6f22".repeat(20_000);
    await h.push(s, [createFlight(flight)]);
    const before = await bytesUsed(s.accountId);
    await h.push(s, [field(flight, "notes", text, 0)]);
    const body = await count("SELECT LENGTH(CAST(body AS BLOB)) AS n FROM sync_log WHERE account_id = ? ORDER BY server_rev DESC LIMIT 1", s.accountId);
    const copy = await count("SELECT LENGTH(CAST(value AS BLOB)) AS n FROM flight_versions WHERE account_id = ? AND field = 'notes'", s.accountId);
    expect(copy).toBe(60_002); // the JSON string with its quotes
    expect(await bytesUsed(s.accountId)).toBe(before + SYNC_LIMITS.rowBytes + body + copy);
  });

  it("counts an annotation element document, and gives the bytes back when the element is removed", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    const stroke = ink(s, flight);
    await h.push(s, [createFlight(flight)]);
    const before = await bytesUsed(s.accountId);
    await h.push(s, [stroke]);
    const added = (await bytesUsed(s.accountId)) - before;
    const doc = await count("SELECT LENGTH(CAST(doc AS BLOB)) AS n FROM annotation_elements WHERE account_id = ?", s.accountId);
    const body = await count("SELECT LENGTH(CAST(body AS BLOB)) AS n FROM sync_log WHERE account_id = ? ORDER BY server_rev DESC LIMIT 1", s.accountId);
    expect(added).toBe(SYNC_LIMITS.rowBytes + body + doc);
    await h.push(s, [inkOp(s, flight, "remove", stroke.kind === "annotation" ? stroke.annotation.opId : "")]);
    // The add row and the remove row keep only the row cost. The remove row also keeps its small body.
    const removeBody = await count("SELECT LENGTH(CAST(body AS BLOB)) AS n FROM sync_log WHERE account_id = ? AND kind = 'annotation' AND body IS NOT NULL", s.accountId);
    expect((await bytesUsed(s.accountId)) - before).toBe(SYNC_LIMITS.rowBytes * 2 + removeBody);
  });
});

describe("F-14 deleted flights and removed strokes do not use their row allowance", () => {
  // Changed for the fix. The review's test read SYNC_LIMITS.flightRows, which no longer exists, so the loop would
  // not have run and the test would have passed without testing anything. The count is written out instead.
  it("lets an account that deleted 1,200 flights create another", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    for (let start = 0; start < 1200; start += 400) {
      await env.DB.batch(
        Array.from({ length: 400 }, (_, i) =>
          env.DB.prepare("INSERT INTO flights (account_id, flight_id, created_rev, updated_rev, deleted_rev) VALUES (?, ?, 1, 1, 1)").bind(s.accountId, `old_flight_${start + i}`),
        ),
      );
    }
    const res = await h.push(s, [createFlight(uid("flt"))]);
    expect(outcome(res)).toBe("applied");
  });

  it("still stops at 200 live flights", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    await env.DB.batch(
      Array.from({ length: SYNC_LIMITS.activeFlights }, (_, i) =>
        env.DB.prepare("INSERT INTO flights (account_id, flight_id, created_rev, updated_rev, deleted_rev) VALUES (?, ?, 1, 1, NULL)").bind(s.accountId, `live_flight_${i}`),
      ),
    );
    expect((await h.push(s, [createFlight(uid("flt"))])).json.results[0]).toMatchObject({ outcome: "rejected", reason: "limit_reached" });
  });

  it("lets a pilot draw and erase more strokes than the element limit over the life of the account", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight)]);
    // Fill the rows with removed elements, then draw one more. Removed elements are markers, not allowance.
    await env.DB.prepare(
      `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ${SYNC_LIMITS.elementRows + 10})
       INSERT INTO annotation_elements (account_id, element_id, flight_id, asset_sha256, edition, doc, created_rev, updated_rev, deleted_rev)
       SELECT ?, 'gone_' || n, ?, ?, 'x', NULL, 1, 1, 1 FROM c`,
    ).bind(s.accountId, flight, "a".repeat(64)).run();
    expect(outcome(await h.push(s, [ink(s, flight)]))).toBe("applied");
  });
});
