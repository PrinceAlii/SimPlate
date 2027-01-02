import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changesFromExport, CONTRACTS_DIR, locatePdf, MAX_PUSH_CHANGES, validate, type SyncChange, type SyncExport } from "../src/index";

interface LocateVector {
  id: string;
  expected: string;
  candidate: string;
  decision: "restore" | "unresolved";
}

const vectors = JSON.parse(readFileSync(join(CONTRACTS_DIR, "testdata", "sync", "locate-pdf-vectors.synthetic.json"), "utf8")) as { vectors: LocateVector[] };

describe("VC-SYNC-7 locate PDF decision", () => {
  for (const v of vectors.vectors) {
    it(`${v.id}`, () => {
      expect(locatePdf(v.expected, v.candidate)).toBe(v.decision);
    });
  }
});

describe("changesFromExport", () => {
  const annotation = (i: number): SyncChange => ({ kind: "annotation", annotation: { opId: `el_${i}`, deviceId: "dev_source", op: "add" } });
  const doc: SyncExport = {
    schemaVersion: "1.0",
    kind: "simplate_sync_export",
    accountId: "acc_000001",
    withheld: [],
    changes: [{ kind: "flight_field", clientOpId: "xp_1", flightId: "flt_000001" }, ...Array.from({ length: 120 }, (_, i) => annotation(i))],
  };

  it("re-stamps annotations with the importing device and leaves everything else as it was", () => {
    const [first] = changesFromExport(doc, "dev_importer");
    expect(first?.[0]).toEqual(doc.changes[0]);
    expect((first?.[1]?.["annotation"] as { deviceId: string }).deviceId).toBe("dev_importer");
    expect((doc.changes[1]?.["annotation"] as { deviceId: string }).deviceId).toBe("dev_source");
  });

  it("splits into pushes of at most 50 changes and keeps the order", () => {
    const chunks = changesFromExport(doc, "dev_importer");
    expect(chunks.map((c) => c.length)).toEqual([50, 50, 21]);
    expect(MAX_PUSH_CHANGES).toBe(50);
    expect(chunks[0]?.[0]?.kind).toBe("flight_field");
  });

  it("returns no push for an empty export", () => {
    expect(changesFromExport({ ...doc, changes: [] }, "dev_importer")).toEqual([]);
  });

  it("produces changes that the sync-push contract accepts", () => {
    const real: SyncExport = JSON.parse(readFileSync(join(CONTRACTS_DIR, "golden", "sync-export", "valid", "content_and_withheld.json"), "utf8")) as SyncExport;
    for (const chunk of changesFromExport(real, "dev_importer")) {
      expect(validate("sync-push", { schemaVersion: "1.0", adoption: "approved", changes: chunk })).toEqual({ ok: true });
    }
  });
});
