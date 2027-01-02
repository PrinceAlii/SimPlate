/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- response bodies are untyped JSON, and each test asserts an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFlight, deleteFlight, field, ink, inkOp, makeHarness, resetDatabase, resolving, uid } from "../support/accounts";

// Regression tests for what the service keeps and what it refuses: security review findings F-09 and F-12, and N-1
// (unbounded strings in the contracts).

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

describe("F-09 an annotation change names the flight of its element", () => {
  async function setup() {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const a = uid("flt");
    const b = uid("flt");
    const stroke = ink(s, b, { element: { kind: "label", points: [[0.1, 0.1]], text: "SECRET-NOTE-ON-B" } });
    await h.push(s, [createFlight(a), createFlight(b), stroke]);
    const elementId = stroke.kind === "annotation" ? stroke.annotation.opId : "";
    return { h, s, a, b, elementId };
  }

  it("rejects an update that names flight A for an element of flight B", async () => {
    const { h, s, a, elementId } = await setup();
    const update = inkOp(s, a, "update", elementId, { element: { kind: "label", points: [[0.2, 0.2]], text: "EDIT" } });
    expect((await h.push(s, [update])).json.results[0]).toMatchObject({ outcome: "rejected", reason: "unknown_element" });
  });

  it("rejects a removal that names flight A for an element of flight B, and leaves the element", async () => {
    const { h, s, a, b, elementId } = await setup();
    expect((await h.push(s, [inkOp(s, a, "remove", elementId)])).json.results[0]).toMatchObject({ outcome: "rejected", reason: "unknown_element" });
    const plates = (await h.sync("GET", "/v1/sync/plates", undefined, s.token)).json.plates;
    expect(plates).toEqual([expect.objectContaining({ flightId: b, noteCount: 1 })]);
  });

  it("keeps no content of flight B's element after flight B is deleted", async () => {
    const { h, s, a, b, elementId } = await setup();
    await h.push(s, [inkOp(s, a, "update", elementId, { element: { kind: "label", points: [[0.2, 0.2]], text: "SECRET-EDIT-ON-B" } })]);
    await h.push(s, [deleteFlight(b)]);
    const pulled = JSON.stringify((await h.pull(s)).json);
    expect(pulled).not.toContain("SECRET-EDIT-ON-B");
    expect(pulled).not.toContain("SECRET-NOTE-ON-B");
  });

  it("removes the stored body of a change that names an element of the deleted flight under another flight", async () => {
    // A log row from before the check, with the wrong flight. Deleting the element's flight redacts it by target.
    const { h, s, a, b, elementId } = await setup();
    await env.DB.prepare(
      "INSERT INTO sync_log (account_id, server_rev, device_id, client_op_id, kind, flight_id, field, target_id, outcome, body, size) VALUES (?, 900, ?, 'old_op_000001', 'annotation', ?, NULL, ?, 'applied', '{\"secret\":\"SECRET-OLD-ROW\"}', 40)",
    ).bind(s.accountId, s.deviceId, a, elementId).run();
    await h.push(s, [deleteFlight(b)]);
    expect(await env.DB.prepare("SELECT body FROM sync_log WHERE account_id = ? AND server_rev = 900").bind(s.accountId).first<{ body: string | null }>()).toEqual({ body: null });
  });

  it("does not let an element id of a deleted flight be used again in another flight", async () => {
    const { h, s, a, b, elementId } = await setup();
    await h.push(s, [deleteFlight(b)]);
    const again = await h.push(s, [ink(s, a, { opId: elementId })]);
    expect(again.json.results[0]).toMatchObject({ outcome: "rejected", reason: "element_exists" });
    // The marker holds no chart hash or edition of the erased element.
    const row = await env.DB.prepare("SELECT doc, asset_sha256, edition FROM annotation_elements WHERE account_id = ? AND element_id = ?").bind(s.accountId, elementId).first();
    expect(row).toEqual({ doc: null, asset_sha256: "", edition: "" });
  });

  it("keeps the flight's elements out of the plate list, the export and the element count after the flight is deleted", async () => {
    const { h, s, b } = await setup();
    await h.push(s, [deleteFlight(b)]);
    expect((await h.sync("GET", "/v1/sync/plates", undefined, s.token)).json.plates).toEqual([]);
    expect(JSON.stringify((await h.sync("GET", "/v1/sync/export", undefined, s.token)).json)).not.toContain("SECRET-NOTE-ON-B");
  });
});

describe("F-12 a conflicting write stays visible until a write names it", () => {
  async function conflicted() {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    await h.push(s, [createFlight(flight), field(flight, "notes", "base", 0)]);
    await h.push(s, [field(flight, "notes", "phone edit", 1)]);
    const conflict = await h.push(s, [field(flight, "notes", "TEXT-FROM-OFFLINE-IPAD", 1)]);
    expect(conflict.json.results[0].outcome).toBe("conflict");
    return { h, s, flight, conflictRev: conflict.json.results[0].serverRev as number };
  }
  const readers = (h: Awaited<ReturnType<typeof conflicted>>["h"], s: Awaited<ReturnType<typeof conflicted>>["s"], flight: string) => async () => ({
    exported: JSON.stringify((await h.sync("GET", "/v1/sync/export", undefined, s.token)).json),
    view: JSON.stringify((await h.sync("GET", `/v1/sync/flights/${flight}`, undefined, s.token)).json),
  });

  it("still offers the text of a conflict that no person settled, in the flight view or the export", async () => {
    const { h, s, flight } = await conflicted();
    await h.push(s, [field(flight, "notes", "laptop edit", 2)]); // an unrelated applied write does not settle it
    const { exported, view } = await readers(h, s, flight)();
    expect(exported + view).toContain("TEXT-FROM-OFFLINE-IPAD");
    expect(exported).toContain("TEXT-FROM-OFFLINE-IPAD");
    expect(view).toContain('"conflicts"');
  });

  it("drops the conflict from both once an applied write names it", async () => {
    const { h, s, flight, conflictRev } = await conflicted();
    await h.push(s, [resolving(field(flight, "notes", "merged edit", 2), [conflictRev])]);
    const { exported, view } = await readers(h, s, flight)();
    expect(exported + view).not.toContain("TEXT-FROM-OFFLINE-IPAD");
    // The conflicting write is still in the log, so a device that pulls it sees what happened.
    expect(JSON.stringify((await h.pull(s)).json)).toContain("TEXT-FROM-OFFLINE-IPAD");
  });

  it("does not let a write to another flight settle the conflict", async () => {
    const { h, s, flight, conflictRev } = await conflicted();
    const other = uid("flt");
    await h.push(s, [createFlight(other), field(other, "notes", "x", 0)]);
    await h.push(s, [resolving(field(other, "notes", "y", 1), [conflictRev])]);
    expect((await readers(h, s, flight)()).view).toContain('"conflicts"');
  });
});

describe("N-1 strings in a change have a length limit", () => {
  it("refuses an annotation with an edition or frame over 64 characters, a route waypoint over 64, and a pin over its limits", async () => {
    const h = makeHarness();
    const s = await h.signInVatsim("1234567");
    const flight = uid("flt");
    const pins = (over: Record<string, unknown>) => ({ ...field(flight, "pins", [{ phase: "approach", slotLabel: "ILS RWY 16", linkState: "unlinked", ...over }], 0) });
    const route = (ident: string) => createFlight(flight, { value: { source: "manual", departure: "YSSY", destination: "YMML", waypoints: [{ ident, lat: -33.9, lon: 151.2 }] } });
    for (const change of [
      ink(s, flight, { edition: "E".repeat(65) }),
      ink(s, flight, { frame: "F".repeat(65) }),
      route("W".repeat(65)),
      pins({ slotLabel: "L".repeat(101) }),
      pins({ phase: "P".repeat(65) }),
      pins({ linkState: "suggested", suggestedChartIds: Array.from({ length: 101 }, (_, i) => `chart_${String(i).padStart(4, "0")}`) }),
    ]) {
      expect((await h.push(s, [change])).status).toBe(400);
    }
    expect((await h.push(s, [route("W".repeat(16)), ink(s, flight, { edition: "E".repeat(64), frame: "F".repeat(64) })])).status).toBe(200);
  });
});
