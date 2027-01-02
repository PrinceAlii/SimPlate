import { visibleAnnotationElements, type AnnotationStep } from "@simplate/domain";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../storage/idb";
import { createAnnotationStore } from "../storage/annotationStore";
import { DEFAULT_SET_ID, PRIVATE_EDITION, replayAnnotations } from "./controller";
import { applyAnnotationStep, makeAnnotationOp } from "@simplate/domain";

let n = 0;
const fresh = async () => {
  const db = await openDatabase(`annotations-${++n}`);
  return { db, store: createAnnotationStore(db) };
};

const SHA = "a".repeat(64);
const scope = (page = 1) => ({ flightId: "flt_aaaaaaaa", assetSha256: SHA, edition: PRIVATE_EDITION, page, frame: null });
const addStep = (id: string, kind: "pen" | "rect" | "pin", page = 1): AnnotationStep => ({
  type: "op",
  op: makeAnnotationOp({
    scope: scope(page), deviceId: "web_device_one", setId: DEFAULT_SET_ID, opId: `op_${id}_aaaa`, clientOpId: `cl_${id}_aaaa`,
    at: "2027-01-01T00:00:00.000Z", op: "add",
    element: kind === "pin" ? { kind, points: [[0.5, 0.5]], color: "#d62828" } : { kind, points: [[0.1, 0.1], [0.4, 0.4]], color: "#1d4ed8", width: 3 },
  }),
});

describe("annotation log in IndexedDB", () => {
  let ctx: Awaited<ReturnType<typeof fresh>>;
  beforeEach(async () => {
    ctx = await fresh();
  });

  it("returns the steps in the order they were appended, even when appends overlap", async () => {
    const steps = ["one", "two", "three", "four"].map((id) => addStep(id, "pen"));
    await Promise.all(steps.map((step) => ctx.store.append("flt_aaaaaaaa", step)));
    const loaded = await ctx.store.load("flt_aaaaaaaa");
    expect(loaded.map((s) => (s.type === "op" ? s.op.opId : ""))).toEqual(steps.map((s) => (s.type === "op" ? s.op.opId : "")));
  });

  it("keeps flights apart and removes one flight's log", async () => {
    await ctx.store.append("flt_aaaaaaaa", addStep("one", "pen"));
    await ctx.store.append("flt_bbbbbbbb", addStep("two", "pen"));
    expect(await ctx.store.load("flt_aaaaaaaa")).toHaveLength(1);
    await ctx.store.removeFlight("flt_aaaaaaaa");
    expect(await ctx.store.load("flt_aaaaaaaa")).toHaveLength(0);
    expect(await ctx.store.load("flt_bbbbbbbb")).toHaveLength(1);
  });

  it("continues the sequence after a reload", async () => {
    await ctx.store.append("flt_aaaaaaaa", addStep("one", "pen"));
    const reopened = createAnnotationStore(ctx.db);
    await reopened.append("flt_aaaaaaaa", addStep("two", "rect"));
    expect(await reopened.load("flt_aaaaaaaa")).toHaveLength(2);
  });

  it("replays to the same state: undo, redo, set name and visibility survive", async () => {
    const steps: AnnotationStep[] = [
      addStep("one", "pen"),
      addStep("two", "rect"),
      addStep("three", "pin"),
      { type: "undo", scope: scope(), opId: "op_undo1_aaaa", clientOpId: "cl_undo1_aaaa", at: "2027-01-01T00:01:00.000Z" },
      { type: "undo", scope: scope(), opId: "op_undo2_aaaa", clientOpId: "cl_undo2_aaaa", at: "2027-01-01T00:02:00.000Z" },
      { type: "redo", scope: scope(), opId: "op_redo1_aaaa", clientOpId: "cl_redo1_aaaa", at: "2027-01-01T00:03:00.000Z" },
      { type: "setName", setId: DEFAULT_SET_ID, name: "Approach notes" },
    ];
    for (const step of steps) await ctx.store.append("flt_aaaaaaaa", step);
    const before = replayAnnotations("web_device_one", steps);
    const after = replayAnnotations("web_device_one", await ctx.store.load("flt_aaaaaaaa"));
    expect(visibleAnnotationElements(after, scope()).map((e) => e.element.kind)).toEqual(["pen", "rect"]);
    expect([...after.sets.values()]).toEqual([...before.sets.values()]);
    expect(after.sets.get(DEFAULT_SET_ID)?.name).toBe("Approach notes");
    expect(after.history.get(JSON.stringify(["flt_aaaaaaaa", SHA, PRIVATE_EDITION, 1, null]))).toEqual(before.history.get(JSON.stringify(["flt_aaaaaaaa", SHA, PRIVATE_EDITION, 1, null])));
  });

  it("keeps hidden sets and the master toggle across a reload", async () => {
    const steps: AnnotationStep[] = [addStep("one", "pen"), { type: "setVisibility", setId: DEFAULT_SET_ID, visible: false }];
    for (const step of steps) await ctx.store.append("flt_aaaaaaaa", step);
    const loaded = replayAnnotations("web_device_one", await ctx.store.load("flt_aaaaaaaa"));
    expect(visibleAnnotationElements(loaded, scope())).toHaveLength(0);
    const shown = applyAnnotationStep(loaded, { type: "setVisibility", setId: DEFAULT_SET_ID, visible: true }).state;
    expect(visibleAnnotationElements(shown, scope())).toHaveLength(1);
  });

  it("upgrades a version 1 database to the current version without losing its records", async () => {
    const name = `upgrade-${++n}`;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("flights", { keyPath: "flight.flightId" });
        db.createObjectStore("library", { keyPath: "sha256" });
        db.createObjectStore("assets", { keyPath: "sha256" });
        db.createObjectStore("device");
        request.transaction?.objectStore("device").put("kept", "marker");
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error ?? new Error("open failed"));
    });
    const db = await openDatabase(name);
    expect([...db.objectStoreNames].sort()).toEqual(["annotations", "assets", "calibrations", "device", "flights", "library"]);
    const marker = await new Promise((resolve) => {
      const get = db.transaction("device").objectStore("device").get("marker");
      get.onsuccess = () => resolve(get.result);
    });
    expect(marker).toBe("kept");
  });
});
