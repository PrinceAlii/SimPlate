import { readFileSync } from "node:fs";
import type { IntrinsicRotation } from "@simplate/domain";
import { beforeEach, describe, expect, it } from "vitest";
import { createCalibrationStore, type PageRotationReader } from "../storage/calibrationStore";
import { openDatabase } from "../storage/idb";
import { CALIBRATION_INPUTS_VERSION, convertToUprightFrame, parseStoredInputs, scopeKeyOf, validateInputs, type CalibrationInputs } from "./inputs";
import { locatePreview, previewCandidates } from "./preview";
import { pageCalibrationStatus } from "./status";

/**
 * Calibrations saved before the upright page frame were in the unrotated frame. They are converted with
 * the page's own /Rotate or they are not used. The vectors are shared with packages/domain-ts and iOS.
 */

type Pair = [number, number];
interface Control { page: Pair; coordinate: Pair }
interface Fixture {
  sameChart: {
    binding: { assetSHA256: string; edition: string; page: number; frame: string | null };
    chartClass: string;
    policy: { maximumResidualMeters: number; minimumReferencePageSpan: number };
    uprightReferencePoints: Control[];
    uprightCheckPoints: Control[];
    uprightValidRegion: Pair[];
    locate: { coordinate: Pair; expectedUpright: Pair }[];
    outside: Pair[];
    storedFrameByRotate: { rotate: IntrinsicRotation; referencePages: Pair[]; checkPages: Pair[]; validRegion: Pair[] }[];
  };
}
const fixture = JSON.parse(readFileSync(new URL("../../../../contracts/testdata/calibration/page-frame-vectors.synthetic.json", import.meta.url), "utf8")) as Fixture;
const chart = fixture.sameChart;
const SHA = chart.binding.assetSHA256;
const SAVED = "2027-01-01T00:00:00.000Z";
const point = ([x, y]: Pair) => ({ x, y });

/** The record the old web app would have saved: points in the unrotated frame, no frame marker. */
function legacyRecord(rotate: IntrinsicRotation): CalibrationInputs {
  const row = chart.storedFrameByRotate.find((r) => r.rotate === rotate);
  if (!row) throw new Error("no row");
  const control = (pages: Pair[], source: Control[]) => pages.map((page, i) => ({ page: point(page), coordinate: { latitude: source[i]!.coordinate[0], longitude: source[i]!.coordinate[1] } }));
  return {
    schemaVersion: CALIBRATION_INPUTS_VERSION,
    pageFrame: "unrotated",
    binding: { assetSha256: SHA, edition: chart.binding.edition, page: chart.binding.page, frame: null },
    kind: "affine",
    chartClass: chart.chartClass,
    policy: chart.policy,
    referencePoints: control(row.referencePages, chart.uprightReferencePoints),
    checkPoints: control(row.checkPages, chart.uprightCheckPoints),
    validRegion: row.validRegion.map(point),
    regionApprovedAt: SAVED,
    savedAt: SAVED,
  };
}

/** The JSON the old app put in IndexedDB. */
const storedLegacy = (rotate: IntrinsicRotation): unknown => {
  const record = JSON.parse(JSON.stringify(legacyRecord(rotate))) as Record<string, unknown>;
  delete record["pageFrame"];
  return record;
};

const ROTATIONS: IntrinsicRotation[] = [0, 90, 180, 270];

describe("the page frame of a stored record", () => {
  it("reads a record with no marker as the old unrotated frame", () => {
    for (const rotate of ROTATIONS) expect(parseStoredInputs(storedLegacy(rotate))?.pageFrame).toBe("unrotated");
  });

  it("keeps an upright marker and does not read a marker it does not know", () => {
    const upright = convertToUprightFrame(legacyRecord(90), 90);
    expect(parseStoredInputs(JSON.parse(JSON.stringify(upright)))).toEqual(upright);
    expect(parseStoredInputs({ ...JSON.parse(JSON.stringify(upright)), pageFrame: "screen" })).toBeNull();
  });

  it("never fits a record in the old frame, whatever the rotation", () => {
    for (const rotate of ROTATIONS) expect(validateInputs(legacyRecord(rotate))).toEqual({ ok: false, reason: "unrotatedFrame" });
  });

  it("says the page needs calibrating again and offers no preview candidate", () => {
    const record = legacyRecord(90);
    expect(pageCalibrationStatus([record], SHA, 1)).toEqual({ state: "recalibrate", edition: chart.binding.edition });
    expect(previewCandidates([record], SHA)).toHaveLength(0);
  });
});

describe("converting an old record with the page's rotation", () => {
  it("gives the same upright points and the same fit on every rotation", () => {
    for (const rotate of ROTATIONS) {
      const converted = convertToUprightFrame(legacyRecord(rotate), rotate);
      expect(converted.pageFrame).toBe("upright");
      converted.referencePoints.forEach((control, i) => {
        expect(control.page.x, `${rotate} reference ${i} x`).toBeCloseTo(chart.uprightReferencePoints[i]!.page[0], 6);
        expect(control.page.y, `${rotate} reference ${i} y`).toBeCloseTo(chart.uprightReferencePoints[i]!.page[1], 6);
      });
      converted.validRegion.forEach((corner, i) => {
        expect(corner.x, `${rotate} outline ${i} x`).toBeCloseTo(chart.uprightValidRegion[i]![0], 6);
        expect(corner.y, `${rotate} outline ${i} y`).toBeCloseTo(chart.uprightValidRegion[i]![1], 6);
      });
      // The pilot's approval and the save time belong to the points and stay.
      expect(converted.regionApprovedAt).toBe(SAVED);
      expect(converted.savedAt).toBe(SAVED);
      expect(validateInputs(converted).ok, `fit at ${rotate}`).toBe(true);
    }
  });

  it("locates the same upright page point from the same coordinate on every rotation", () => {
    for (const rotate of ROTATIONS) {
      const [candidate] = previewCandidates([convertToUprightFrame(legacyRecord(rotate), rotate)], SHA, 1);
      if (!candidate) throw new Error(`no candidate at ${rotate}`);
      for (const row of chart.locate) {
        const outcome = locatePreview({ latitudeText: String(row.coordinate[0]), longitudeText: String(row.coordinate[1]), candidate, verifiedSha256: SHA, page: 1 });
        expect(outcome.kind, `${rotate} ${row.coordinate.join(", ")}`).toBe("located");
        if (outcome.kind !== "located") continue;
        expect(outcome.point.x, `${rotate} ${row.coordinate.join(", ")} x`).toBeCloseTo(row.expectedUpright[0], 6);
        expect(outcome.point.y, `${rotate} ${row.coordinate.join(", ")} y`).toBeCloseTo(row.expectedUpright[1], 6);
      }
      for (const [latitude, longitude] of chart.outside) {
        const outcome = locatePreview({ latitudeText: String(latitude), longitudeText: String(longitude), candidate, verifiedSha256: SHA, page: 1 });
        expect(outcome.kind, `${rotate} ${latitude}, ${longitude}`).toBe("outsideCalibratedArea");
      }
    }
  });

  it("returns an upright record as it is", () => {
    const upright = convertToUprightFrame(legacyRecord(270), 270);
    expect(convertToUprightFrame(upright, 90)).toBe(upright);
  });
});

let n = 0;
async function fresh(readRotations?: PageRotationReader) {
  const db = await openDatabase(`calibration-frame-${++n}`);
  const store = createCalibrationStore(db, readRotations);
  const raw = (value: unknown) =>
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction("calibrations", "readwrite");
      const record = value as CalibrationInputs;
      tx.objectStore("calibrations").put(value, scopeKeyOf(record));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("write failed"));
    });
  const readRaw = (key: string) =>
    new Promise<unknown>((resolve, reject) => {
      const request = db.transaction("calibrations", "readonly").objectStore("calibrations").get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("read failed"));
    });
  return { store, raw, readRaw };
}

describe("reading old records from the store", () => {
  let calls: { sha256: string; pages: readonly number[] }[];
  const rotations = (rotate: IntrinsicRotation): PageRotationReader => (sha256, pages) => {
    calls.push({ sha256, pages });
    return Promise.resolve(new Map(pages.map((page) => [page, rotate] as const)));
  };
  beforeEach(() => {
    calls = [];
  });

  it("converts a rotated page once, stores the result and fits it", async () => {
    const ctx = await fresh(rotations(90));
    await ctx.raw(storedLegacy(90));
    const [record] = await ctx.store.listForAsset(SHA);
    expect(record?.pageFrame).toBe("upright");
    expect(validateInputs(record!).ok).toBe(true);
    expect(calls).toEqual([{ sha256: SHA, pages: [1] }]);

    const stored = await ctx.readRaw(`${SHA}|1|`);
    expect(parseStoredInputs(stored)?.pageFrame).toBe("upright");
    // Read again: nothing is left to convert, so the file is not opened.
    expect((await ctx.store.get(SHA, 1))?.pageFrame).toBe("upright");
    expect(calls).toHaveLength(1);
  });

  it("converts every rotation to the same upright points", async () => {
    for (const rotate of ROTATIONS) {
      const ctx = await fresh(rotations(rotate));
      await ctx.raw(storedLegacy(rotate));
      const record = await ctx.store.get(SHA, 1);
      expect(record?.referencePoints[0]?.page.x).toBeCloseTo(chart.uprightReferencePoints[0]!.page[0], 6);
      expect(record?.referencePoints[0]?.page.y).toBeCloseTo(chart.uprightReferencePoints[0]!.page[1], 6);
    }
  });

  it("leaves a record unconverted and unused when the rotation cannot be read", async () => {
    const readers: (PageRotationReader | undefined)[] = [undefined, () => Promise.reject(new Error("unreadable")), () => Promise.resolve(new Map<number, IntrinsicRotation>())];
    for (const reader of readers) {
      const ctx = await fresh(reader);
      await ctx.raw(storedLegacy(90));
      const [record] = await ctx.store.listForAsset(SHA);
      expect(record?.pageFrame).toBe("unrotated");
      expect(pageCalibrationStatus([record!], SHA, 1).state).toBe("recalibrate");
      expect(previewCandidates([record!], SHA)).toHaveLength(0);
      // Nothing was written, so a later read with the file present still converts it.
      expect(parseStoredInputs(await ctx.readRaw(`${SHA}|1|`))?.pageFrame).toBe("unrotated");
    }
  });

  it("does not overwrite a calibration saved while the file was being read", async () => {
    const hooks: { saveNew?: () => Promise<void> } = {};
    const ctx = await fresh(async (_sha, pages) => {
      await hooks.saveNew?.();
      return new Map(pages.map((page) => [page, 90]));
    });
    const newer: CalibrationInputs = { ...convertToUprightFrame(legacyRecord(90), 90), binding: { assetSha256: SHA, edition: "NEWER", page: 1, frame: null }, savedAt: "2027-06-01T00:00:00.000Z" };
    hooks.saveNew = () => ctx.store.save(newer);
    await ctx.raw(storedLegacy(90));
    const [record] = await ctx.store.listForAsset(SHA);
    expect(record?.binding.edition).toBe("NEWER");
    expect(parseStoredInputs(await ctx.readRaw(`${SHA}|1|`))?.binding.edition).toBe("NEWER");
  });

  it("saves new records as upright", async () => {
    const ctx = await fresh(rotations(0));
    const upright = convertToUprightFrame(legacyRecord(180), 180);
    await ctx.store.save(upright);
    expect((await ctx.readRaw(`${SHA}|1|`) as { pageFrame: string }).pageFrame).toBe("upright");
    expect(calls).toHaveLength(0);
  });
});
