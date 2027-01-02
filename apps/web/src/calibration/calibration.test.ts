import { describe, expect, it } from "vitest";
import { CALIBRATION_ERROR_CODES } from "@simplate/domain";
import { t, type StringKey } from "../i18n/strings";
import { calibrationScopeKey, parseStoredInputs, validateInputs, type CalibrationInputs } from "./inputs";
import { addPoint, draftFromInputs, emptyDraft, evaluateDraft, place, removePoint, setOutlineApproved, type CalibrationDraft } from "./model";
import { parseDecimal, parseLatitude, parseLongitude, parsePositive } from "./numbers";
import { locatePreview, previewCandidates } from "./preview";
import { pageCalibrationStatus } from "./status";

const SHA = "a".repeat(64);
const NOW = new Date("2027-01-01T00:00:00.000Z");

/** A synthetic north-up chart: page x maps to longitude 150 to 151 and page y to latitude -33 to -34. */
const geo = (x: number, y: number) => ({ latitude: -33 - y, longitude: 150 + x });

function filledDraft(): CalibrationDraft {
  let draft = emptyDraft();
  const corners = [
    [0.1, 0.1],
    [0.9, 0.1],
    [0.9, 0.9],
    [0.1, 0.9],
  ] as const;
  let selection: Parameters<typeof place>[1] = { kind: "point", id: draft.points[0]!.id };
  for (const [x, y] of [...corners, [0.5, 0.5]] as const) {
    const placed = place(draft, selection, { x, y });
    draft = placed.draft;
    selection = placed.selection;
  }
  draft = {
    ...draft,
    edition: "26NOV2026",
    chartClass: "approach plate",
    maximumErrorText: "50",
    minimumSpreadText: "30",
    points: draft.points.map((p) => {
      const g = geo(p.page?.x ?? 0, p.page?.y ?? 0);
      return { ...p, latitude: String(g.latitude), longitude: String(g.longitude) };
    }),
  };
  for (const [x, y] of corners) draft = place(draft, { kind: "outline" }, { x: x < 0.5 ? x - 0.05 : x + 0.05, y: y < 0.5 ? y - 0.05 : y + 0.05 }).draft;
  return setOutlineApproved(draft, true);
}

describe("typed numbers", () => {
  it("accepts what the iPad editor accepts", () => {
    expect(parseDecimal(" -33.9461 ")).toBe(-33.9461);
    expect(parseDecimal("\u221233,5")).toBe(-33.5);
    expect(parseDecimal("+5.")).toBe(5);
    expect(parseDecimal(".5")).toBe(0.5);
  });

  it("refuses anything it would have to guess at", () => {
    for (const text of ["", "-", "1e3", "1.2.3", "1,234.5", "12-3", "33S", "NaN", "1,2,3"]) expect(parseDecimal(text)).toBeNull();
  });

  it("keeps coordinates and limits in range", () => {
    expect(parseLatitude("90")).toBe(90);
    expect(parseLatitude("90.1")).toBeNull();
    expect(parseLongitude("-180")).toBe(-180);
    expect(parseLongitude("180.5")).toBeNull();
    expect(parsePositive("0")).toBeNull();
    expect(parsePositive("12.5")).toBe(12.5);
  });
});

describe("calibration draft", () => {
  const ctx = { sha256: SHA, page: 1, now: NOW };

  it("starts with four reference points and one check point, none placed", () => {
    const draft = emptyDraft();
    expect(draft.points.map((p) => p.role)).toEqual(["reference", "reference", "reference", "reference", "check"]);
    expect(draft.points.every((p) => p.page === null)).toBe(true);
  });

  it("asks for each missing piece in the order the form is filled", () => {
    const draft = filledDraft();
    expect(evaluateDraft(draft, { ...ctx, sha256: null })).toMatchObject({ state: "incomplete", issue: { code: "file" } });
    expect(evaluateDraft({ ...draft, edition: " " }, ctx)).toMatchObject({ issue: { code: "edition" } });
    expect(evaluateDraft({ ...draft, chartClass: "" }, ctx)).toMatchObject({ issue: { code: "chartClass" } });
    expect(evaluateDraft({ ...draft, maximumErrorText: "0" }, ctx)).toMatchObject({ issue: { code: "maximumError" } });
    expect(evaluateDraft({ ...draft, minimumSpreadText: "101" }, ctx)).toMatchObject({ issue: { code: "minimumSpread" } });
    const unplaced = { ...draft, points: draft.points.map((p, i) => (i === 2 ? { ...p, page: null } : p)) };
    expect(evaluateDraft(unplaced, ctx)).toMatchObject({ issue: { code: "place", point: { role: "reference", index: 3, count: 4 } } });
    const blank = { ...draft, points: draft.points.map((p, i) => (i === 4 ? { ...p, latitude: "" } : p)) };
    expect(evaluateDraft(blank, ctx)).toMatchObject({ issue: { code: "coordinates", point: { role: "check", index: 1, count: 1 } } });
    expect(evaluateDraft({ ...draft, outlineApproved: false }, ctx)).toMatchObject({ issue: { code: "outlineApproval" } });
    expect(evaluateDraft({ ...draft, outline: draft.outline.slice(0, 3), outlineApproved: false }, ctx)).toMatchObject({ issue: { code: "outline" } });
  });

  it("does not let an outline with fewer than four corners be approved", () => {
    expect(setOutlineApproved({ ...emptyDraft(), outline: [{ x: 0, y: 0 }] }, true).outlineApproved).toBe(false);
  });

  it("clears the approval when a corner is added", () => {
    expect(place(filledDraft(), { kind: "outline" }, { x: 0.5, y: 0.05 }).draft.outlineApproved).toBe(false);
  });

  it("moves the selection to the next point that still needs a place", () => {
    const draft = emptyDraft();
    const result = place(draft, { kind: "point", id: draft.points[0]!.id }, { x: 0.2, y: 0.2 });
    expect(result.selection).toEqual({ kind: "point", id: draft.points[1]!.id });
  });

  it("keeps at least four reference points and one check point", () => {
    let draft = emptyDraft();
    expect(removePoint(draft, draft.points[0]!.id)).toBe(draft);
    expect(removePoint(draft, draft.points[4]!.id)).toBe(draft);
    draft = addPoint(draft, "reference").draft;
    expect(removePoint(draft, draft.points[0]!.id).points).toHaveLength(5);
  });

  it("fits a complete draft and reports the worst residual against the limit", () => {
    const result = evaluateDraft(filledDraft(), ctx);
    expect(result.state).toBe("ready");
    if (result.state !== "ready") return;
    expect(result.limitMeters).toBe(50);
    expect(result.worstMeters).toBeLessThan(1);
    expect(result.inputs.binding).toEqual({ assetSha256: SHA, edition: "26NOV2026", page: 1, frame: null });
    expect(result.inputs.regionApprovedAt).toBe(NOW.toISOString());
  });

  it("fails with the domain's code when a point is wrong", () => {
    const draft = filledDraft();
    const wrong = { ...draft, points: draft.points.map((p, i) => (i === 4 ? { ...p, latitude: String(Number(p.latitude) + 0.01) } : p)) };
    expect(evaluateDraft(wrong, ctx)).toEqual({ state: "failed", reason: "residualExceeded" });
    const bunched = { ...draft, points: draft.points.map((p, i) => (i < 4 ? { ...p, page: { x: 0.5 + i * 0.001, y: 0.5 } } : p)) };
    expect(evaluateDraft(bunched, ctx)).toMatchObject({ state: "failed" });
  });

  it("round-trips through stored inputs", () => {
    const result = evaluateDraft(filledDraft(), ctx);
    if (result.state !== "ready") throw new Error("not ready");
    const restored = draftFromInputs(result.inputs);
    expect(evaluateDraft(restored, ctx).state).toBe("ready");
    expect(restored.minimumSpreadText).toBe("30");
  });
});

const readyInputs = (page = 1): CalibrationInputs => {
  const result = evaluateDraft(filledDraft(), { sha256: SHA, page, now: NOW });
  if (result.state !== "ready") throw new Error("not ready");
  return result.inputs;
};

/** The same record with its check point moved a kilometre, so the fit no longer holds. */
const drifted = (inputs: CalibrationInputs): CalibrationInputs => ({
  ...inputs,
  checkPoints: inputs.checkPoints.map((c) => ({ ...c, coordinate: { ...c.coordinate, latitude: c.coordinate.latitude + 0.01 } })),
});

describe("stored calibration inputs", () => {
  it("is keyed by file hash, page and frame", () => {
    expect(calibrationScopeKey(SHA.toUpperCase(), 2, null)).toBe(`${SHA}|2|`);
    expect(calibrationScopeKey(SHA, 2, "inset")).toBe(`${SHA}|2|inset`);
  });

  it("survives a round trip through JSON and rejects malformed records", () => {
    const inputs = readyInputs();
    expect(parseStoredInputs(JSON.parse(JSON.stringify(inputs)))).toEqual(inputs);
    expect(parseStoredInputs(null)).toBeNull();
    expect(parseStoredInputs({ ...inputs, referencePoints: [{ page: { x: "a" } }] })).toBeNull();
    expect(parseStoredInputs({ ...inputs, policy: { maximumResidualMeters: "50" } })).toBeNull();
  });

  it("does not validate an unapproved outline, another schema version or a fit that no longer holds", () => {
    const inputs = readyInputs();
    expect(validateInputs({ ...inputs, regionApprovedAt: null })).toEqual({ ok: false, reason: "regionNotApproved" });
    expect(validateInputs({ ...inputs, schemaVersion: 2 })).toEqual({ ok: false, reason: "unsupportedVersion" });
    expect(validateInputs(drifted(inputs))).toEqual({ ok: false, reason: "residualExceeded" });
    expect(validateInputs(inputs).ok).toBe(true);
  });

  it("reports the status of the page on screen", () => {
    const inputs = readyInputs(2);
    expect(pageCalibrationStatus([inputs], SHA, 2)).toEqual({ state: "valid", edition: "26NOV2026" });
    expect(pageCalibrationStatus([inputs], SHA, 1)).toEqual({ state: "none" });
    expect(pageCalibrationStatus([inputs], "b".repeat(64), 2)).toEqual({ state: "none" });
    expect(pageCalibrationStatus([{ ...inputs, regionApprovedAt: null }], SHA, 2)).toEqual({ state: "needsReview", edition: "26NOV2026" });
  });
});

describe("manual-coordinate preview", () => {
  const candidate = () => {
    const [found] = previewCandidates([readyInputs()], SHA, 1);
    if (!found) throw new Error("no candidate");
    return found;
  };
  const locate = (latitudeText: string, longitudeText: string, over: { sha?: string; page?: number } = {}) =>
    locatePreview({ latitudeText, longitudeText, candidate: candidate(), verifiedSha256: over.sha ?? SHA, page: over.page ?? 1 });

  it("places a typed position inside the approved region", () => {
    const outcome = locate("-33.5", "150.5");
    expect(outcome.kind).toBe("located");
    if (outcome.kind !== "located") return;
    expect(outcome.point.x).toBeCloseTo(0.5, 6);
    expect(outcome.point.y).toBeCloseTo(0.5, 6);
  });

  it("shows nothing for a position on the chart but outside the approved outline", () => {
    // Page x 0.02 is on the page and left of the outline, which starts at 0.05.
    expect(locate("-33.5", "150.02")).toEqual({ kind: "outsideCalibratedArea" });
    expect(locate("-33.5", "152")).toEqual({ kind: "outsideCalibratedArea" });
  });

  it("names the field that cannot be read", () => {
    expect(locate("abc", "150")).toEqual({ kind: "invalidEntry", field: "latitude" });
    expect(locate("-33.5", "200")).toEqual({ kind: "invalidEntry", field: "longitude" });
  });

  it("refuses another file revision or another page", () => {
    expect(locate("-33.5", "150.5", { sha: "b".repeat(64) })).toEqual({ kind: "documentMismatch" });
    expect(locate("-33.5", "150.5", { page: 2 })).toEqual({ kind: "documentMismatch" });
  });

  it("lists only calibrations that fit again for exactly this file", () => {
    const good = readyInputs();
    expect(previewCandidates([good], SHA)).toHaveLength(1);
    expect(previewCandidates([good], "b".repeat(64))).toHaveLength(0);
    expect(previewCandidates([{ ...good, regionApprovedAt: null }], SHA)).toHaveLength(0);
    expect(previewCandidates([drifted(good)], SHA)).toHaveLength(0);
    expect(previewCandidates([good], SHA, 2)).toHaveLength(0);
  });

  it("keeps the newest record for a page", () => {
    const older = readyInputs();
    const newer = { ...older, binding: { ...older.binding, edition: "newer" }, savedAt: "2027-02-01T00:00:00.000Z" };
    expect(previewCandidates([older, newer], SHA).map((c) => c.edition)).toEqual(["newer"]);
  });
});

describe("calibration copy", () => {
  it("has authored text for every domain failure code", () => {
    for (const code of [...CALIBRATION_ERROR_CODES, "unsupportedVersion", "unrotatedFrame", "regionNotApproved"]) {
      expect(t(`calibration.error.${code}` as StringKey)).not.toBe("");
    }
  });
});
