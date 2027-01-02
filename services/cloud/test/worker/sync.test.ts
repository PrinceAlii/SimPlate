/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- response bodies are untyped JSON, and each test checks them against a contract or an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { changesFromExport, locatePdf, type SyncExport } from "../../../../packages/contracts-ts/src/sync";
import { validateContract } from "../../src/contracts/validate";
import { AccountGoneError, applyChange, SYNC_LIMITS } from "../../src/sync/apply";
import {
  choose, createFlight, deleteFlight, field, ink, inkOp, makeHarness, resetDatabase, resolving, restore, route, SHA, uid, type Harness,
} from "../support/accounts";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

const outcomes = (res: { json: { results: { outcome: string }[] } }) => res.json.results.map((r) => r.outcome);

describe("VC-SYNC-6 ownership and isolation", () => {
  it("answers a request with no session, or a session of another kind, with 401", async () => {
    const h = makeHarness();
    for (const [method, path] of [["POST", "/v1/sync/push"], ["GET", "/v1/sync/changes"], ["GET", "/v1/sync/flights"], ["GET", "/v1/sync/flights/flt_000001"], ["GET", "/v1/sync/plates"], ["GET", "/v1/sync/export"]] as const) {
      const none = await h.sync(method, path, method === "POST" ? { schemaVersion: "1.0", changes: [] } : undefined);
      expect(none.status, path).toBe(401);
      expect(none.json).toEqual({ schemaVersion: "1.0", code: "permission_denied", remedy: "sign_in" });
      expect((await h.sync(method, path, method === "POST" ? { schemaVersion: "1.0", changes: [] } : undefined, "A".repeat(43))).status, path).toBe(401);
    }
  });

  it("keeps two accounts apart, including when they use the same ids", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const b = await h.signInVatsim("2222222");
    const flight = uid("flt");
    expect((await h.push(a, [createFlight(flight), field(flight, "notes", "A's note", 0), ink(a, flight), choose(flight, "approach", "ILS A")])).status).toBe(200);

    // B sees nothing of A, and an id of A's flight answers exactly like an id that does not exist.
    const theirs = await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, b.token);
    const nothing = await h.sync("GET", `/v1/sync/flights/${uid("flt")}`, undefined, b.token);
    expect(theirs.status).toBe(404);
    expect(theirs.json).toEqual(nothing.json);
    expect((await h.sync("GET", "/v1/sync/flights", undefined, b.token)).json.flights).toEqual([]);
    expect((await h.sync("GET", "/v1/sync/plates", undefined, b.token)).json.plates).toEqual([]);
    expect((await h.pull(b)).json.entries).toEqual([]);
    expect((await h.sync("GET", "/v1/sync/export", undefined, b.token)).json.changes).toEqual([]);

    // B cannot change A's flight by its id. B can make its own flight with the same id.
    const intruder = await h.push(b, [field(flight, "notes", "B was here", 1), choose(flight, "approach", "ILS B"), deleteFlight(flight)]);
    expect(outcomes(intruder)).toEqual(["rejected", "rejected", "rejected"]);
    expect(intruder.json.results.map((r: { reason: string }) => r.reason)).toEqual(["unknown_flight", "unknown_flight", "unknown_flight"]);
    expect((await h.push(b, [createFlight(flight), field(flight, "notes", "B's note", 0)])).status).toBe(200);

    const aFlight = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json;
    const bFlight = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, b.token)).json;
    expect(aFlight.notes.value).toBe("A's note");
    expect(aFlight.choices.approach.value).toBe("ILS A");
    expect(bFlight.notes.value).toBe("B's note");
    expect(bFlight.choices).toBeUndefined();
    // The two logs count revisions on their own.
    expect((await h.pull(a)).json.serverRev).toBe(4);
    expect((await h.pull(b)).json.serverRev).toBe(2);
  });

  it("stores a change only as the session's own device", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111", "dev_phone_1");
    const tablet = await h.signInVatsim("1111111", "dev_tablet_1");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight)]);
    const res = await h.push(tablet, [ink({ ...tablet, deviceId: "dev_phone_1" }, flight)]);
    expect(res.json.results[0]).toMatchObject({ outcome: "rejected", reason: "device_mismatch" });
    expect((await h.pull(a)).json.serverRev).toBe(1);
  });

  it("refuses to read another account's log by naming it", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const b = await h.signInVatsim("2222222");
    await h.push(a, [createFlight(uid("flt"))]);
    const res = await h.sync("GET", `/v1/sync/changes?since=0&replica=${a.accountId}`, undefined, b.token);
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ schemaVersion: "1.0", code: "sync_account_mismatch", remedy: "sign_in" });
  });

  it("ends sync for a revoked device and a signed-out session", async () => {
    const h = makeHarness();
    const mine = await h.signInVatsim("1111111");
    const lost = await h.signInVatsim("1111111");
    await h.account("DELETE", `/v1/account/devices/${lost.deviceId}`, undefined, mine.token);
    expect((await h.push(lost, [createFlight(uid("flt"))])).status).toBe(401);
    await h.account("POST", "/v1/auth/sign-out", undefined, mine.token);
    expect((await h.pull(mine)).status).toBe(401);
  });
});

describe("VC-SYNC-6 a replica is never uploaded into another account without approval", () => {
  it("refuses a replica bound to another account and stores nothing", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const b = await h.signInVatsim("2222222");
    const res = await h.push(b, [createFlight(uid("flt"))], { replicaAccountId: a.accountId });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ schemaVersion: "1.0", code: "sync_account_mismatch", remedy: "sign_in" });
    expect((await h.pull(b)).json.serverRev).toBe(0);
  });

  it("refuses a replica that was never synced, until the user approves", async () => {
    const h = makeHarness();
    const b = await h.signInVatsim("2222222");
    const change = createFlight(uid("flt"));
    const refused = await h.sync("POST", "/v1/sync/push", { schemaVersion: "1.0", changes: [change] }, b.token);
    expect(refused.status).toBe(409);
    expect((await h.pull(b)).json.serverRev).toBe(0);
    const approved = await h.sync("POST", "/v1/sync/push", { schemaVersion: "1.0", adoption: "approved", changes: [change] }, b.token);
    expect(approved.status).toBe(200);
    expect(outcomes(approved)).toEqual(["applied"]);
  });

  it("accepts a replica bound to this account", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    expect((await h.push(a, [createFlight(uid("flt"))])).status).toBe(200);
  });

  it("lets a pull without a replica through, because it only downloads", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    expect((await h.pull(a)).status).toBe(200);
  });
});

describe("VC-SYNC-5 retries and concurrent writers", () => {
  it("stores one change once when the same push arrives many times at once", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const changes = [createFlight(flight), choose(flight, "approach", "ILS Z"), field(flight, "notes", "n", 0), ink(a, flight)];
    const responses = await Promise.all(Array.from({ length: 6 }, () => h.push(a, changes)));
    for (const r of responses) expect(r.status).toBe(200);
    const all = responses.flatMap((r) => outcomes(r));
    expect(all.filter((o) => o === "applied")).toHaveLength(4);
    expect(all.filter((o) => o === "duplicate")).toHaveLength(20);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM sync_log WHERE account_id = ?").bind(a.accountId).first<{ n: number }>();
    expect(rows?.n).toBe(4);
    expect((await h.pull(a)).json.serverRev).toBe(4);
  });

  it("orders writers from two devices one after another with no lost update", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const b = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight)]);
    const writes = (s: typeof a, tag: string) => Array.from({ length: 4 }, (_, i) => choose(flight, "arrivalRunway", `${tag}${i}`, `2027-01-01T0${i}:00:00Z`));
    const [ra, rb] = await Promise.all([h.push(a, writes(a, "A")), h.push(b, writes(b, "B"))]);
    expect(outcomes(ra)).toEqual(["applied", "applied", "applied", "applied"]);
    expect(outcomes(rb)).toEqual(["applied", "applied", "applied", "applied"]);

    const revs = [...ra.json.results, ...rb.json.results].map((r: { serverRev: number }) => r.serverRev).sort((x: number, y: number) => x - y);
    expect(revs).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    const state = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json;
    expect(state.choices.arrivalRunway.rev).toBe(8);
    expect(state.choices.arrivalRunway.history).toHaveLength(7);
    // The last value is the one with the highest server revision.
    const last = [...ra.json.results, ...rb.json.results].find((r: { serverRev: number }) => r.serverRev === 9) as { clientOpId: string };
    const entry = (await h.pull(a)).json.entries.find((e: { serverRev: number }) => e.serverRev === 9);
    expect(entry.change.clientOpId).toBe(last.clientOpId);
    expect(state.choices.arrivalRunway.value).toBe(entry.change.value);
  });

  it("decides each write on the state left by the one before it", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const b = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight)]);
    // Both devices write the notes from base 0 at once. Exactly one applies and the other is a stored conflict.
    const [ra, rb] = await Promise.all([h.push(a, [field(flight, "notes", "from A", 0)]), h.push(b, [field(flight, "notes", "from B", 0)])]);
    const results = [...outcomes(ra), ...outcomes(rb)].sort();
    expect(results).toEqual(["applied", "conflict"]);
    const state = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json;
    expect(state.notes.rev).toBe(1);
    expect(state.conflicts).toHaveLength(1);
  });

  it("stops deciding on stale state when the head moved after the reads", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight)]);
    // The guard statement fails the whole batch when the head differs from the value that was read.
    await expect(env.DB.batch([
      env.DB.prepare("INSERT INTO sync_guard (ok) SELECT NULL WHERE (SELECT sync_rev FROM accounts WHERE id = ?) <> ?").bind(a.accountId, 0),
      env.DB.prepare("UPDATE accounts SET sync_rev = 99 WHERE id = ?").bind(a.accountId),
    ])).rejects.toThrow();
    expect((await env.DB.prepare("SELECT sync_rev AS n FROM accounts WHERE id = ?").bind(a.accountId).first<{ n: number }>())?.n).toBe(1);
  });

  it("reports an account that was deleted during the push", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    await env.DB.prepare("DELETE FROM accounts WHERE id = ?").bind(a.accountId).run();
    await expect(applyChange({ sql: h.sql, accountId: a.accountId, deviceId: a.deviceId }, createFlight(uid("flt")))).rejects.toBeInstanceOf(AccountGoneError);
  });
});

describe("VC-SYNC-2 and VC-SYNC-3 flights, choices and restore", () => {
  it("creates a flight from its route and refuses other fields before it exists", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const res = await h.push(a, [field(flight, "notes", "x", 0), choose(flight, "approach", "ILS"), restore(flight, "approach", 1), createFlight(flight, { baseRev: 1 }), createFlight(flight)]);
    expect(res.json.results.map((r: { outcome: string; reason?: string }) => `${r.outcome}:${r.reason ?? ""}`)).toEqual([
      "rejected:unknown_flight", "rejected:unknown_flight", "rejected:unknown_flight", "rejected:unknown_flight", "applied:",
    ]);
    expect(res.json.serverRev).toBe(1);
  });

  it("stores the route, title and pins as revisioned fields and checks the base revision", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const pins = [{ phase: "approach", slotLabel: "ILS RWY 34L", linkState: "unlinked" }];
    const res = await h.push(a, [createFlight(flight), field(flight, "title", "YSSY to YMML", 0), field(flight, "pins", pins, 0), field(flight, "title", "Renamed", 1), field(flight, "title", "Stale", 1)]);
    expect(res.json.results.map((r: { outcome: string }) => r.outcome)).toEqual(["applied", "applied", "applied", "applied", "conflict"]);
    const state = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json;
    expect(validateContract("sync-flight", state)).toEqual({ ok: true });
    expect(state.title).toMatchObject({ value: "Renamed", rev: 2 });
    expect(state.pins.value).toEqual(pins);
    expect(state.route.value).toEqual(route);
    expect(state.conflicts).toEqual([{ serverRev: 5, field: "title", deviceId: a.deviceId }]);
    const list = (await h.sync("GET", "/v1/sync/flights", undefined, a.token)).json;
    expect(validateContract("sync-flight-list", list)).toEqual({ ok: true });
    expect(list.flights).toEqual([{ flightId: flight, deleted: false, updatedRev: 4, title: "Renamed" }]);
  });

  it("keeps a conflicting write so it can be read, and marks it resolved by an applied write that names it", async () => {
    // Changed for F-12. A later applied write used to settle every earlier conflict of its field, so an unrelated
    // edit made the conflicting text disappear from the flight view and the export. Now the write must name it.
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight), field(flight, "notes", "first", 0), field(flight, "notes", "kept in the log", 0)]);
    const entries = (await h.pull(a)).json.entries;
    expect(entries[2]).toMatchObject({ outcome: "conflict", reason: "base_rev_mismatch", change: { value: "kept in the log" } });
    const conflictRev = entries[2].serverRev as number;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON
    const view = async () => (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json;

    // An unrelated applied write leaves the conflict open.
    await h.push(a, [field(flight, "notes", "unrelated", 1)]);
    expect((await view()).conflicts).toEqual([{ serverRev: conflictRev, field: "notes", deviceId: a.deviceId }]);
    // A write that names a revision that is no conflict of this field settles nothing.
    await h.push(a, [resolving(field(flight, "notes", "names nothing open", 2), [conflictRev + 50])]);
    await h.push(a, [resolving(field(flight, "title", "other field", 0), [conflictRev])]);
    expect((await view()).conflicts).toHaveLength(1);
    // A write that is itself a conflict settles nothing, and is a conflict of its own.
    const stale = await h.push(a, [resolving(field(flight, "notes", "stale", 0), [conflictRev])]);
    expect(outcomes(stale)).toEqual(["conflict"]);
    const staleRev = stale.json.results[0].serverRev as number;
    expect((await view()).conflicts.map((c: { serverRev: number }) => c.serverRev)).toEqual([conflictRev, staleRev]);
    // An applied write that names a conflict settles that one and not the other.
    const settled = await h.push(a, [resolving(field(flight, "notes", "merged", 3), [conflictRev])]);
    expect(outcomes(settled)).toEqual(["applied"]);
    expect((await view()).conflicts.map((c: { serverRev: number }) => c.serverRev)).toEqual([staleRev]);
    const exported = (await h.sync("GET", "/v1/sync/export", undefined, a.token)).json.retainedConflicts.map((c: { value: unknown }) => c.value);
    expect(exported).toEqual(["stale"]);
    // Naming the second one settles it.
    await h.push(a, [resolving(field(flight, "notes", "merged again", 4), [staleRev])]);
    expect((await view()).conflicts).toBeUndefined();
    // The conflicting write stays in the log.
    expect((await h.pull(a)).json.entries[2]).toMatchObject({ outcome: "conflict" });
  });

  it("restores an earlier choice as a new revision, and restoring twice changes nothing", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const res = await h.push(a, [
      createFlight(flight), choose(flight, "arrivalRunway", "34L", "2027-01-01T01:00:00Z"), choose(flight, "arrivalRunway", "16R", "2027-01-01T02:00:00Z"),
      restore(flight, "arrivalRunway", 1, "2027-01-01T03:00:00Z"), restore(flight, "arrivalRunway", 1, "2027-01-01T04:00:00Z"),
    ]);
    expect(res.json.results.map((r: { outcome: string }) => r.outcome)).toEqual(["applied", "applied", "applied", "applied", "ignored"]);
    const choice = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json.choices.arrivalRunway;
    expect(choice).toMatchObject({ value: "34L", rev: 3 });
    expect(choice.history.at(-1)).toEqual({ value: "34L", rev: 3, at: "2027-01-01T03:00:00Z", restoredFromRev: 1 });
    // The revision that was replaced is still there to restore.
    expect(choice.history.map((e: { rev: number }) => e.rev)).toEqual([1, 2, 3]);
  });

  it("cannot restore the current revision, a revision that never existed, or a revision of another field", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const res = await h.push(a, [
      createFlight(flight), choose(flight, "arrivalRunway", "34L"), choose(flight, "approach", "ILS", "2027-01-01T01:00:00Z"),
      restore(flight, "arrivalRunway", 1), restore(flight, "arrivalRunway", 7), restore(flight, "approach", 1),
    ]);
    expect(res.json.results.slice(3).map((r: { outcome: string; reason: string }) => `${r.outcome}:${r.reason}`)).toEqual([
      "rejected:unknown_revision", "rejected:unknown_revision", "rejected:unknown_revision",
    ]);
  });

  it("does not let a choice be set to nothing", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight)]);
    expect((await h.push(a, [choose(flight, "approach", "")])).status).toBe(400);
  });

  it("makes no revision for a choice that repeats the current value", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const res = await h.push(a, [createFlight(flight), choose(flight, "approach", "ILS"), choose(flight, "approach", "ILS", "2027-01-01T09:00:00Z")]);
    expect(res.json.results[2]).toMatchObject({ outcome: "ignored", reason: "no_change", serverRev: 3 });
    expect((await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json.choices.approach.rev).toBe(1);
  });
});

describe("VC-SYNC-4 ink and tombstones", () => {
  it("replaces the element on an update that names the scope it was created with, and refuses one that names another", async () => {
    // Changed for F-09. An update that named another page or edition used to apply and keep the old scope. The
    // scope in the change and the scope of the element then disagreed, so the change is refused instead.
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const first = ink(a, flight);
    const id = first.kind === "annotation" ? first.annotation.opId : "";
    await h.push(a, [createFlight(flight), first]);
    const other = await h.push(a, [
      inkOp(a, flight, "update", id, { page: 9 }),
      inkOp(a, flight, "update", id, { edition: "2027-B" }),
      inkOp(a, flight, "update", id, { assetSha256: "b".repeat(64) }),
      inkOp(a, flight, "update", id, { setId: "set_000002" }),
    ]);
    expect(other.json.results).toEqual(Array.from({ length: 4 }, () => ({ clientOpId: expect.any(String), outcome: "rejected", reason: "unknown_element" })));
    const res = await h.push(a, [inkOp(a, flight, "update", id)]);
    expect(outcomes(res)).toEqual(["applied"]);
    const exported = (await h.sync("GET", "/v1/sync/export", undefined, a.token)).json;
    const annotation = exported.changes.find((c: { kind: string }) => c.kind === "annotation").annotation;
    expect(annotation).toMatchObject({ opId: id, page: 1, edition: "2026-A", element: { kind: "label", text: "Changed" } });
  });

  it("answers a duplicate element id, and a change to an element the service never saw", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const first = ink(a, flight);
    const id = first.kind === "annotation" ? first.annotation.opId : "";
    await h.push(a, [createFlight(flight), first]);
    const res = await h.push(a, [ink(a, flight, { opId: id }), inkOp(a, flight, "remove", uid("el")), inkOp(a, flight, "update", uid("el"))]);
    expect(res.json.results.map((r: { reason: string }) => r.reason)).toEqual(["element_exists", "unknown_element", "unknown_element"]);
  });

  it("does not bring an erased element back by adding its id again", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const first = ink(a, flight);
    const id = first.kind === "annotation" ? first.annotation.opId : "";
    await h.push(a, [createFlight(flight), first, inkOp(a, flight, "remove", id)]);
    const again = await h.push(a, [ink(a, flight, { opId: id }), inkOp(a, flight, "remove", id)]);
    expect(again.json.results.map((r: { outcome: string; reason: string }) => `${r.outcome}:${r.reason}`)).toEqual(["rejected:element_exists", "ignored:element_deleted"]);
    expect((await h.sync("GET", "/v1/sync/plates", undefined, a.token)).json.plates).toEqual([]);
  });

  it("keeps no content of an erased element, in the log or elsewhere", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const first = ink(a, flight, { element: { kind: "label", points: [[0.5, 0.5]], text: "SENTINEL-INK-TEXT" } });
    const id = first.kind === "annotation" ? first.annotation.opId : "";
    await h.push(a, [createFlight(flight), first]);
    expect(JSON.stringify((await h.pull(a)).json)).toContain("SENTINEL-INK-TEXT");
    await h.push(a, [inkOp(a, flight, "update", id, { element: { kind: "label", points: [[0.5, 0.5]], text: "SENTINEL-EDIT-TEXT" } }), inkOp(a, flight, "remove", id)]);
    const dump = JSON.stringify([
      (await h.pull(a)).json,
      (await h.sync("GET", "/v1/sync/export", undefined, a.token)).json,
      await env.DB.prepare("SELECT * FROM sync_log").all(),
      await env.DB.prepare("SELECT * FROM annotation_elements").all(),
    ]);
    expect(dump).not.toContain("SENTINEL-INK-TEXT");
    expect(dump).not.toContain("SENTINEL-EDIT-TEXT");
  });

  it("counts the bytes of stored changes and gives them back when content is deleted", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    const first = ink(a, flight);
    const id = first.kind === "annotation" ? first.annotation.opId : "";
    const used = async () => (await env.DB.prepare("SELECT bytes_used AS n FROM accounts WHERE id = ?").bind(a.accountId).first<{ n: number }>())?.n ?? -1;
    await h.push(a, [createFlight(flight), first]);
    const withInk = await used();
    expect(withInk).toBeGreaterThan(300);
    await h.push(a, [inkOp(a, flight, "remove", id)]);
    const afterRemove = await used();
    const sum = (await env.DB.prepare("SELECT SUM(size) AS n FROM sync_log WHERE account_id = ?").bind(a.accountId).first<{ n: number }>())?.n;
    expect(afterRemove).toBe(sum);
    await h.push(a, [deleteFlight(flight)]);
    const sumAfter = (await env.DB.prepare("SELECT SUM(size) AS n FROM sync_log WHERE account_id = ?").bind(a.accountId).first<{ n: number }>())?.n;
    expect(await used()).toBe(sumAfter);
    expect(await used()).toBeLessThan(withInk);
  });
});

describe("deleting a flight", () => {
  it("leaves a marker and no content, and the id cannot be used again", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight), field(flight, "notes", "SENTINEL-NOTE-TEXT", 0), choose(flight, "approach", "SENTINEL-CHOICE"), ink(a, flight)]);
    expect(outcomes(await h.push(a, [deleteFlight(flight)]))).toEqual(["applied"]);

    const dump = JSON.stringify([
      (await h.pull(a)).json, (await h.sync("GET", "/v1/sync/export", undefined, a.token)).json,
      await env.DB.prepare("SELECT * FROM sync_log").all(), await env.DB.prepare("SELECT * FROM flight_versions").all(),
      await env.DB.prepare("SELECT * FROM annotation_elements").all(),
    ]);
    expect(dump).not.toContain("SENTINEL");
    expect((await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json).toMatchObject({ deleted: true, deletedRev: 5 });
    expect((await h.sync("GET", "/v1/sync/flights", undefined, a.token)).json.flights).toEqual([{ flightId: flight, deleted: true, updatedRev: 5 }]);

    const again = await h.push(a, [createFlight(flight), deleteFlight(flight)]);
    expect(again.json.results.map((r: { outcome: string; reason: string }) => `${r.outcome}:${r.reason}`)).toEqual(["ignored:flight_deleted", "ignored:flight_deleted"]);
  });

  it("does not count a deletion marker against the active flights", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    await env.DB.batch(
      Array.from({ length: SYNC_LIMITS.activeFlights }, (_, i) =>
        env.DB.prepare("INSERT INTO flights (account_id, flight_id, created_rev, updated_rev, deleted_rev) VALUES (?, ?, 1, 1, ?)").bind(a.accountId, `seed_${String(i).padStart(5, "0")}`, i === 0 ? 1 : null),
      ),
    );
    const over = await h.push(a, [createFlight(uid("flt"))]);
    expect(over.json.results[0]).toMatchObject({ outcome: "applied" });
    const full = await h.push(a, [createFlight(uid("flt"))]);
    expect(full.json.results[0]).toMatchObject({ outcome: "rejected", reason: "limit_reached" });
  });
});

describe("limits", () => {
  it("refuses a push of more than 50 changes, a large body and a body that is not JSON", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const many = Array.from({ length: 51 }, () => deleteFlight(uid("flt")));
    expect((await h.push(a, many)).status).toBe(400);
    expect((await h.sync("POST", "/v1/sync/push", `{"schemaVersion":"1.0","changes":[],"pad":"${"x".repeat(300_000)}"}`, a.token)).status).toBe(413);
    const wrongType = await import("../../src/sync/handler").then((m) =>
      m.handleSync(new Request("https://cloud.test/v1/sync/push", { method: "POST", headers: { "content-type": "application/pdf", authorization: `Bearer ${a.token}` }, body: "%PDF-1.7" }), h.syncDeps),
    );
    expect(wrongType.status).toBe(415);
    expect((await h.sync("POST", "/v1/sync/push", "%PDF-1.7 not json", a.token)).status).toBe(400);
  });

  it("refuses an unknown major version with the contract code", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const res = await h.sync("POST", "/v1/sync/push", { schemaVersion: "2.0", replicaAccountId: a.accountId, changes: [] }, a.token);
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("unsupported_schema_version");
  });

  it("stops storing at the account's byte quota and keeps the head where it was", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    await env.DB.prepare("UPDATE accounts SET bytes_used = ? WHERE id = ?").bind(SYNC_LIMITS.bytesPerAccount - 50, a.accountId).run();
    const res = await h.push(a, [createFlight(uid("flt"))]);
    expect(res.json.results[0]).toMatchObject({ outcome: "rejected", reason: "limit_reached" });
    expect(res.json.serverRev).toBe(0);
  });

  it("stops adding annotation elements at the limit of live elements, and not at removed ones", async () => {
    // Changed for F-14. Removed elements used to count toward the limit for good.
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight)]);
    const seed = (live: boolean) =>
      env.DB.prepare(
        `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ${SYNC_LIMITS.elementRows})
         INSERT INTO annotation_elements (account_id, element_id, flight_id, asset_sha256, edition, doc, created_rev, updated_rev, deleted_rev)
         SELECT ?, ? || n, ?, ?, 'x', ${live ? "'{}'" : "NULL"}, 1, 1, ${live ? "NULL" : "1"} FROM c`,
      ).bind(a.accountId, live ? "live_" : "gone_", flight, SHA).run();
    await seed(false);
    expect((await h.push(a, [ink(a, flight)])).json.results[0]).toMatchObject({ outcome: "applied" });
    await seed(true);
    expect((await h.push(a, [ink(a, flight)])).json.results[0]).toMatchObject({ outcome: "rejected", reason: "limit_reached" });
  });
});

describe("pulling changes", () => {
  it("pages in server order and reports where to continue", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight), ...Array.from({ length: 6 }, (_, i) => choose(flight, "approach", `ILS ${i}`, `2027-01-01T0${i}:00:00Z`))]);
    const first = (await h.pull(a, 0, 3)).json;
    expect(validateContract("sync-changes", first)).toEqual({ ok: true });
    expect(first).toMatchObject({ serverRev: 7, nextSince: 3, hasMore: true });
    expect(first.entries.map((e: { serverRev: number }) => e.serverRev)).toEqual([1, 2, 3]);
    const second = (await h.pull(a, first.nextSince, 3)).json;
    expect(second.entries.map((e: { serverRev: number }) => e.serverRev)).toEqual([4, 5, 6]);
    const third = (await h.pull(a, second.nextSince, 3)).json;
    expect(third).toMatchObject({ nextSince: 7, hasMore: false });
    expect(third.entries.map((e: { serverRev: number }) => e.serverRev)).toEqual([7]);
    const caughtUp = (await h.pull(a, 7)).json;
    expect(caughtUp).toMatchObject({ nextSince: 7, hasMore: false, entries: [] });
  });

  it("moves the cursor past entries whose content was deleted", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight), choose(flight, "approach", "ILS"), deleteFlight(flight)]);
    const res = (await h.pull(a, 0, 1)).json;
    expect(res.entries.map((e: { serverRev: number }) => e.serverRev)).toEqual([3]);
    expect(res).toMatchObject({ nextSince: 3, hasMore: false });
  });

  it("answers a cursor beyond the head with the head", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    expect((await h.pull(a, 500)).json).toMatchObject({ serverRev: 0, nextSince: 0, entries: [] });
  });

  it("refuses unknown, repeated and malformed query values", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    for (const query of ["?limit=0", "?limit=201", "?limit=abc", "?since=-1", "?since=1.5", "?since=1&since=2", "?foo=1", "?since="]) {
      expect((await h.sync("GET", `/v1/sync/changes${query}`, undefined, a.token)).status, query).toBe(400);
    }
    expect((await h.sync("GET", "/v1/sync/changes?limit=200", undefined, a.token)).status).toBe(200);
  });

  it("answers wrong methods and unknown sync paths", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    expect((await h.sync("GET", "/v1/sync/push", undefined, a.token)).status).toBe(405);
    expect((await h.sync("POST", "/v1/sync/changes", {}, a.token)).status).toBe(405);
    expect((await h.sync("GET", "/v1/sync/unknown", undefined, a.token)).status).toBe(404);
    expect((await h.sync("GET", "/v1/sync/flights/a", undefined, a.token)).status).toBe(404);
  });
});

async function buildRichAccount(h: Harness) {
  const a = await h.signInVatsim("1111111");
  const flight = uid("flt");
  const kept = ink(a, flight);
  const erased = ink(a, flight);
  const erasedId = erased.kind === "annotation" ? erased.annotation.opId : "";
  const other = ink(a, flight, { assetSha256: "b".repeat(64) });
  const denied = ink(a, flight, { assetSha256: "c".repeat(64) });
  await env.DB.prepare("INSERT INTO asset_rights (asset_sha256, export, reviewed_on) VALUES (?, 'deny', '2027-01-01')").bind("c".repeat(64)).run();
  await h.push(a, [
    createFlight(flight), field(flight, "title", "YSSY to YMML", 0), field(flight, "notes", "Brief at 0600.", 0),
    field(flight, "pins", [{ phase: "approach", slotLabel: "ILS RWY 34L", linkState: "unlinked" }], 0),
    choose(flight, "arrivalRunway", "34L", "2027-01-01T01:00:00Z"), choose(flight, "arrivalRunway", "16R", "2027-01-01T02:00:00Z"), choose(flight, "approach", "ILS Z"),
    kept, erased, other, denied, inkOp(a, flight, "remove", erasedId), field(flight, "notes", "Stale note", 0),
  ]);
  const gone = uid("flt");
  await h.push(a, [createFlight(gone), field(gone, "notes", "SENTINEL-GONE", 0), deleteFlight(gone)]);
  return { a, flight };
}

describe("R14.8 export and import", () => {
  it("exports the user's own content and nothing else", async () => {
    const h = makeHarness();
    const { a, flight } = await buildRichAccount(h);
    const res = await h.sync("GET", "/v1/sync/export", undefined, a.token);
    expect(res.status).toBe(200);
    const doc = res.json as SyncExport & { retainedConflicts: unknown[]; withheld: unknown[] };
    expect(validateContract("sync-export", doc)).toEqual({ ok: true });
    expect(doc.accountId).toBe(a.accountId);

    const kinds = doc.changes.map((c) => c.kind);
    expect(kinds.filter((k) => k === "flight_field")).toHaveLength(4);
    expect(kinds.filter((k) => k === "flight_choice")).toHaveLength(3);
    expect(kinds.filter((k) => k === "annotation")).toHaveLength(2); // kept and other. Erased and denied are not here.
    expect(doc.changes.every((c) => (c["flightId"] ?? (c["annotation"] as { flightId: string }).flightId) === flight)).toBe(true);
    expect(doc.withheld).toEqual([{ assetSha256: "c".repeat(64), reason: "export_denied", elementCount: 1 }]);
    expect(doc.retainedConflicts).toEqual([{ flightId: flight, field: "notes", deviceId: a.deviceId, at: "2026-12-30T00:20:00Z", baseRev: 0, value: "Stale note" }]);
    const text = JSON.stringify(doc);
    expect(text).not.toContain("SENTINEL-GONE");
    expect(text).not.toMatch(/%PDF|JVBERi|application\/pdf/);
    // Rights are data: the same asset is exported once its rights allow it.
    await env.DB.prepare("UPDATE asset_rights SET export = 'allow'").run();
    const allowed = (await h.sync("GET", "/v1/sync/export", undefined, a.token)).json;
    expect(allowed.withheld).toEqual([]);
    expect(allowed.changes.filter((c: { kind: string }) => c.kind === "annotation")).toHaveLength(3);
  });

  it("rebuilds the content in another account, as that account's device, and only with approval", async () => {
    const h = makeHarness();
    const { a, flight } = await buildRichAccount(h);
    const exported = (await h.sync("GET", "/v1/sync/export", undefined, a.token)).json as SyncExport;
    const fresh = await h.signInVatsim("3333333");
    const chunks = changesFromExport(exported, fresh.deviceId);
    // An import brings in content that did not come from this account, so it must carry the approval.
    const noApproval = await h.sync("POST", "/v1/sync/push", { schemaVersion: "1.0", changes: chunks[0] }, fresh.token);
    expect(noApproval.status).toBe(409);

    for (const chunk of chunks) {
      const res = await h.sync("POST", "/v1/sync/push", { schemaVersion: "1.0", adoption: "approved", changes: chunk }, fresh.token);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.json.results)).not.toMatch(/"(ignored|conflict|rejected|duplicate)"/);
    }
    const source = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, a.token)).json;
    const copy = (await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, fresh.token)).json;
    for (const f of ["title", "notes", "pins", "route"] as const) expect(copy[f].value, f).toEqual(source[f].value);
    expect(copy.choices.approach.value).toBe("ILS Z");
    expect(copy.choices.arrivalRunway.value).toBe(source.choices.arrivalRunway.value);
    expect(copy.choices.arrivalRunway.history.map((e: { value: string }) => e.value)).toEqual(source.choices.arrivalRunway.history.map((e: { value: string }) => e.value));
    expect(copy.conflicts).toBeUndefined();
    const plates = (await h.sync("GET", "/v1/sync/plates", undefined, fresh.token)).json.plates;
    expect(plates.map((p: { assetSha256: string; noteCount: number }) => [p.assetSha256, p.noteCount])).toEqual([[SHA, 1], ["b".repeat(64), 1]]);
    // Importing the same export again on the same device stores nothing twice.
    for (const chunk of chunks) {
      const again = await h.sync("POST", "/v1/sync/push", { schemaVersion: "1.0", adoption: "approved", changes: chunk }, fresh.token);
      expect(outcomes(again).every((o) => o === "duplicate")).toBe(true);
    }
  });

  it("exports an empty account, and limits how often", async () => {
    let allowed = 3;
    const h = makeHarness({ limiter: { check: (keys) => Promise.resolve(keys.some((k) => k.startsWith("sync:export:")) && allowed-- <= 0 ? { allowed: false, retryAfterSeconds: 60 } : { allowed: true }) } });
    const a = await h.signInVatsim("1111111");
    const empty = await h.sync("GET", "/v1/sync/export", undefined, a.token);
    expect(validateContract("sync-export", empty.json)).toEqual({ ok: true });
    expect(empty.json).toMatchObject({ changes: [], retainedConflicts: [], withheld: [] });
    await h.sync("GET", "/v1/sync/export", undefined, a.token);
    await h.sync("GET", "/v1/sync/export", undefined, a.token);
    expect((await h.sync("GET", "/v1/sync/export", undefined, a.token)).status).toBe(429);
  });
});

describe("VC-SYNC-7 plates with notes and Locate PDF", () => {
  it("lets a device that has no PDF see that notes exist, and restore only for the same file", async () => {
    const h = makeHarness();
    const phone = await h.signInVatsim("1111111");
    const laptop = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(phone, [createFlight(flight), ink(phone, flight), ink(phone, flight), ink(phone, flight, { assetSha256: "d".repeat(64), edition: "2026-B" })]);

    const plates = await h.sync("GET", "/v1/sync/plates", undefined, laptop.token);
    expect(validateContract("sync-plates", plates.json)).toEqual({ ok: true });
    expect(plates.json.plates).toEqual([
      { flightId: flight, assetSha256: SHA, edition: "2026-A", noteCount: 2, updatedRev: 3 },
      { flightId: flight, assetSha256: "d".repeat(64), edition: "2026-B", noteCount: 1, updatedRev: 4 },
    ]);
    const plate = plates.json.plates[0];
    // The service holds the hash and the notes and never the file.
    expect(locatePdf(plate.assetSha256, SHA)).toBe("restore");
    expect(locatePdf(plate.assetSha256, "e".repeat(64))).toBe("unresolved");
    // A different file leaves the plate listed and unresolved.
    expect((await h.sync("GET", "/v1/sync/plates", undefined, laptop.token)).json.plates).toHaveLength(2);
  });
});

describe("no chart files", () => {
  it("has no route that takes a file and stores nothing that looks like one", async () => {
    const h = makeHarness();
    const a = await h.signInVatsim("1111111");
    const flight = uid("flt");
    await h.push(a, [createFlight(flight)]);
    // Member names that carry file bytes are refused by the contract.
    const bytes = await h.sync("POST", "/v1/sync/push", { schemaVersion: "1.0", replicaAccountId: a.accountId, changes: [{ ...ink(a, flight), pdf: "JVBERi0xLjQK" }] }, a.token);
    expect(bytes.status).toBe(400);
    const nested = await h.push(a, [{ kind: "annotation", annotation: { ...(ink(a, flight) as { annotation: object }).annotation, pdfBase64: "JVBERi0xLjQK" } } as never]);
    expect(nested.status).toBe(400);
    // Every route answers 415 to a file upload.
    for (const path of ["/v1/sync/push", "/v1/auth/sign-in", "/v1/account/identities", "/v1/account/delete"]) {
      const handler = path.startsWith("/v1/sync") ? (await import("../../src/sync/handler")).handleSync : (await import("../../src/accounts/handler")).handleAccounts;
      const res = await (handler as (r: Request, d: never) => Promise<Response>)(
        new Request(`https://cloud.test${path}`, { method: "POST", headers: { "content-type": "application/pdf", authorization: `Bearer ${a.token}` }, body: "%PDF-1.7" }),
        (path.startsWith("/v1/sync") ? h.syncDeps : h.accountDeps) as never,
      );
      expect(res.status, path).toBe(415);
    }
    const stored = JSON.stringify(await env.DB.prepare("SELECT body FROM sync_log").all());
    expect(stored).not.toMatch(/%PDF|JVBERi/);
    expect((await env.PACKS.list()).objects).toEqual([]);
  });
});

describe("diagnostics carry no user content", () => {
  it("writes nothing to the console during a full session", async () => {
    const seen: string[] = [];
    const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const key of Object.keys(originals) as (keyof typeof originals)[]) console[key] = (...args: unknown[]) => void seen.push(args.join(" "));
    try {
      const h = makeHarness();
      const a = await h.signInVatsim("1111111");
      const flight = uid("flt");
      await h.push(a, [createFlight(flight), field(flight, "notes", "SENTINEL-NOTE", 0), ink(a, flight, { element: { kind: "label", points: [[0.5, 0.5]], text: "SENTINEL-INK" } })]);
      await h.push(a, [field(flight, "notes", "SENTINEL-CONFLICT", 0), deleteFlight(uid("flt"))]);
      await h.pull(a);
      await h.sync("GET", "/v1/sync/export", undefined, a.token);
      await h.sync("POST", "/v1/sync/push", "SENTINEL-GARBAGE", a.token);
    } finally {
      Object.assign(console, originals);
    }
    expect(seen).toEqual([]);
  });
});
