import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CALIBRATION_ERROR_CODES,
  fitManualCalibration,
  type CalibrationAcceptancePolicy,
  type CalibrationControlPoint,
  type CalibrationDocumentBinding,
  type CalibrationErrorCode,
  type CalibrationFitRequest,
  type CalibrationGeoPoint,
  type CalibrationPagePoint,
  type CalibrationTransformKind,
  type ValidatedChartCalibration,
} from "../src/index";
import { CONTRACTS_DIR } from "./contractDerived";

// Mirrors apps/ios/SimPlateCore/Tests/SimPlateCoreTests/CalibrationGoldenTests.swift and consumes
// the same contracts/testdata/calibration/calibration-vectors.synthetic.json.

type Pair = [number, number];
interface RawControl { page: Pair; coordinate: Pair }
interface RawCheck extends RawControl { expectedResidualMeters: number }
interface RawBinding { assetSHA256: string; edition: string; page: number; frame: string }
interface RawVector {
  id: string;
  kind: CalibrationTransformKind;
  binding: RawBinding;
  chartClass: string;
  policy: CalibrationAcceptancePolicy;
  expectedMatrix?: number[];
  referencePoints?: RawControl[];
  checkPoints: RawCheck[];
  validRegion?: Pair[];
  referenceVector?: string;
  expectedOutcome?: string;
}
interface RawFixture {
  vectors: RawVector[];
  regionVectors: {
    multiInsetPlanPageOne: { page: number; validRegion: Pair[]; inside: Pair[]; outside: Pair[] };
    concavePlan: { validRegion: Pair[]; inside: Pair[]; outsideInBoundingBoxNotch: Pair };
  };
  bindingMismatchVectors: { change: string; stringValue?: string; integerValue?: number }[];
}

const fixture = JSON.parse(
  readFileSync(join(CONTRACTS_DIR, "testdata/calibration/calibration-vectors.synthetic.json"), "utf8"),
) as RawFixture;

const page = ([x, y]: Pair): CalibrationPagePoint => ({ x, y });
const geo = ([latitude, longitude]: Pair): CalibrationGeoPoint => ({ latitude, longitude });
const control = (c: RawControl): CalibrationControlPoint => ({ page: page(c.page), coordinate: geo(c.coordinate) });
const bindingOf = (b: RawBinding): CalibrationDocumentBinding =>
  ({ assetSha256: b.assetSHA256, edition: b.edition, page: b.page, frame: b.frame });

function vector(id: string): RawVector {
  const found = fixture.vectors.find((v) => v.id === id);
  if (found === undefined) throw new Error(`missing vector ${id}`);
  return found;
}

function requestFor(v: RawVector, overrides: { region?: Pair[]; checkPoints?: CalibrationControlPoint[] } = {}): CalibrationFitRequest {
  const reference = v.referenceVector === undefined ? undefined : vector(v.referenceVector);
  const references = v.referencePoints ?? reference?.referencePoints ?? [];
  const region = overrides.region ?? v.validRegion ?? reference?.validRegion ?? [];
  return {
    binding: bindingOf(v.binding),
    kind: v.kind,
    referencePoints: references.map(control),
    checkPoints: overrides.checkPoints ?? v.checkPoints.map(control),
    validRegion: region.map(page),
    chartClass: v.chartClass,
    policy: v.policy,
  };
}

function fitOk(request: CalibrationFitRequest): ValidatedChartCalibration {
  const result = fitManualCalibration(request);
  if (!result.ok) throw new Error(`fit failed: ${result.error}`);
  return result.calibration;
}

const errorOf = (request: CalibrationFitRequest): CalibrationErrorCode | "ok" => {
  const result = fitManualCalibration(request);
  return result.ok ? "ok" : result.error;
};

const applyAffine = (matrix: number[], p: CalibrationPagePoint): CalibrationGeoPoint => ({
  latitude: (matrix[0] ?? 0) * p.x + (matrix[1] ?? 0) * p.y + (matrix[2] ?? 0),
  longitude: (matrix[3] ?? 0) * p.x + (matrix[4] ?? 0) * p.y + (matrix[5] ?? 0),
});

describe("synthetic calibration vectors (parity with SimPlateCore)", () => {
  it("fits the shared affine and projective goldens and checks residuals in meters", () => {
    for (const id of ["affine-independent-check", "projective-independent-check"]) {
      const v = vector(id);
      const result = fitOk(requestFor(v));
      const expected = v.expectedMatrix ?? [];
      let actual = [...result.transform.matrix];
      let normalizedExpected = expected;
      if (v.kind === "projective") {
        const actualScale = actual[actual.length - 1] ?? 1;
        const expectedScale = expected[expected.length - 1] ?? 1;
        actual = actual.map((value) => value / actualScale);
        normalizedExpected = expected.map((value) => value / expectedScale);
      }
      expect(result.transform.kind, id).toBe(v.kind);
      expect(actual.length, id).toBe(normalizedExpected.length);
      actual.forEach((value, index) => {
        expect(Math.abs(value - (normalizedExpected[index] ?? Number.NaN)), `${id} matrix[${index}]`).toBeLessThan(1e-6);
      });
      expect(result.referenceResidualMeters.length, id).toBe(v.referencePoints?.length);
      expect(result.checkResidualMeters.length, id).toBe(v.checkPoints.length);
      for (const residual of result.referenceResidualMeters) expect(residual, `${id} reference`).toBeLessThan(0.01);
      result.checkResidualMeters.forEach((residual, index) => {
        expect(Math.abs(residual - (v.checkPoints[index]?.expectedResidualMeters ?? Number.NaN)), `${id} check ${index}`).toBeLessThan(0.01);
      });
      const worst = Math.max(...result.checkResidualMeters, ...result.referenceResidualMeters);
      expect(Math.abs(result.worstResidualMeters - worst)).toBeLessThan(0.01);

      const binding = bindingOf(v.binding);
      for (const raw of [[0.15, 0.2], [0.85, 0.2], [0.85, 0.35], [0.15, 0.35]] as Pair[]) {
        const p = page(raw);
        const coordinate = result.coordinateFor(p, binding);
        expect(coordinate, `${id} forward ${raw.join(",")}`).not.toBeNull();
        const round = coordinate === null ? null : result.pagePointFor(coordinate, binding);
        expect(round, `${id} inverse ${raw.join(",")}`).not.toBeNull();
        expect(Math.abs((round?.x ?? Number.NaN) - p.x)).toBeLessThan(1e-7);
        expect(Math.abs((round?.y ?? Number.NaN) - p.y)).toBeLessThan(1e-7);
      }
    }
  });

  it("gates forward and inverse coordinates by exact asset, edition, page, frame, and concave region", () => {
    const affine = vector("affine-independent-check");
    const region = fixture.regionVectors.concavePlan;
    const result = fitOk(requestFor(affine, { region: region.validRegion }));
    const matching = bindingOf(affine.binding);

    for (const raw of region.inside) {
      const p = page(raw);
      const coordinate = result.coordinateFor(p, matching);
      expect(coordinate).not.toBeNull();
      const round = coordinate === null ? null : result.pagePointFor(coordinate, matching);
      expect(Math.abs((round?.x ?? Number.NaN) - p.x)).toBeLessThan(1e-8);
      expect(Math.abs((round?.y ?? Number.NaN) - p.y)).toBeLessThan(1e-8);
    }

    const notch = page(region.outsideInBoundingBoxNotch);
    expect(result.coordinateFor(notch, matching)).toBeNull();
    expect(result.pagePointFor(applyAffine(affine.expectedMatrix ?? [], notch), matching)).toBeNull();

    const inside = page(region.inside[0] ?? [0.5, 0.3]);
    const coordinate = result.coordinateFor(inside, matching);
    expect(coordinate).not.toBeNull();
    for (const mismatch of fixture.bindingMismatchVectors) {
      const changed: CalibrationDocumentBinding = { ...matching };
      if (mismatch.change === "assetSHA256") changed.assetSha256 = mismatch.stringValue ?? "";
      else if (mismatch.change === "edition") changed.edition = mismatch.stringValue ?? "";
      else if (mismatch.change === "page") changed.page = mismatch.integerValue ?? 0;
      else if (mismatch.change === "frame") changed.frame = mismatch.stringValue ?? "";
      else throw new Error(`unknown binding mismatch ${mismatch.change}`);
      expect(result.coordinateFor(inside, changed), mismatch.change).toBeNull();
      expect(coordinate === null ? null : result.pagePointFor(coordinate, changed), mismatch.change).toBeNull();
    }
  });

  it("treats the hash case-insensitively and an absent frame as nil, like the Swift binding", () => {
    const affine = vector("affine-independent-check");
    const result = fitOk(requestFor(affine));
    const upper = { ...bindingOf(affine.binding), assetSha256: affine.binding.assetSHA256.toUpperCase() };
    expect(result.coordinateFor({ x: 0.5, y: 0.3 }, upper)).not.toBeNull();
    const { frame: _frame, ...withoutFrame } = bindingOf(affine.binding);
    void _frame;
    expect(result.coordinateFor({ x: 0.5, y: 0.3 }, withoutFrame)).toBeNull();
  });

  it("keeps inset, profile, and edge exterior points uncalibrated on the multi-inset region", () => {
    const affine = vector("affine-independent-check");
    const region = fixture.regionVectors.multiInsetPlanPageOne;
    expect(affine.binding.page).toBe(region.page);
    const result = fitOk(requestFor(affine, { region: region.validRegion }));
    const matching = bindingOf(affine.binding);
    for (const raw of region.inside) expect(result.coordinateFor(page(raw), matching), `inside ${raw.join(",")}`).not.toBeNull();
    for (const raw of region.outside) expect(result.coordinateFor(page(raw), matching), `outside ${raw.join(",")}`).toBeNull();
  });

  it("rejects a checkpoint inside the page but outside the approved plan polygon", () => {
    const affine = vector("affine-independent-check");
    const region = fixture.regionVectors.concavePlan;
    const outside = page(region.outsideInBoundingBoxNotch);
    const request = requestFor(affine, {
      region: region.validRegion,
      checkPoints: [{ page: outside, coordinate: applyAffine(affine.expectedMatrix ?? [], outside) }],
    });
    expect(errorOf(request)).toBe("controlOutsideValidRegion");
  });

  it("rejects a projective horizon that crosses the approved region even when controls fit", () => {
    const horizon = vector("projective-horizon-crosses-region");
    expect(horizon.expectedOutcome).toBe("rejected-projective-horizon-crosses-valid-region");
    expect(errorOf(requestFor(horizon))).toBe("transformInvalid");
  });

  it("rejects a bad independent checkpoint rather than hiding its outlier residual", () => {
    const outlier = vector("independent-check-outlier");
    expect(outlier.expectedOutcome).toBe("rejected-residual-too-large");
    expect(errorOf(requestFor(outlier))).toBe("residualExceeded");
  });

  it("rejects degenerate and invalid calibration inputs", () => {
    const base = vector("affine-independent-check");
    const baseRequest = requestFor(base);
    const refs = [...baseRequest.referencePoints];
    const withRequest = (changes: Partial<CalibrationFitRequest>): CalibrationErrorCode | "ok" =>
      errorOf({ ...baseRequest, ...changes });
    const first = refs[0];
    if (first === undefined) throw new Error("vector has no reference points");

    const nearLine = Array.from({ length: 5 }, (_unused, index): CalibrationControlPoint => {
      const x = 0.1 + index * 0.18;
      const wiggle = index % 2 === 0 ? -1e-6 : 1e-6;
      const y = 0.1 + index * 0.1 + wiggle;
      return { page: { x, y }, coordinate: { latitude: -50.2 + 0.015 * x - 0.045 * y, longitude: 121 + 0.06 * x + 0.01 * y } };
    });
    expect(withRequest({ referencePoints: nearLine })).toBe("weakGeometry");
    expect(withRequest({ referencePoints: refs.slice(0, 3) })).toBe("insufficientReferencePoints");
    expect(withRequest({ checkPoints: [] })).toBe("insufficientCheckPoints");
    expect(withRequest({ referencePoints: [...refs.slice(0, 4), first] })).toBe("duplicateControlPoint");
    expect(withRequest({ referencePoints: [{ page: { x: 1.01, y: 0.4 }, coordinate: first.coordinate }, ...refs.slice(1)] })).toBe("invalidCoordinate");
    expect(withRequest({ referencePoints: [{ page: { x: 0.3, y: Number.NaN }, coordinate: first.coordinate }, ...refs.slice(1)] })).toBe("invalidCoordinate");
    expect(withRequest({ policy: { maximumResidualMeters: 0, minimumReferencePageSpan: 0.2 } })).toBe("invalidPolicy");
    expect(withRequest({ chartClass: "  " })).toBe("invalidPolicy");
    expect(withRequest({ validRegion: baseRequest.validRegion.slice(0, 3) })).toBe("invalidRegion");
    expect(withRequest({ binding: { ...baseRequest.binding, assetSha256: "bad" } })).toBe("invalidBinding");
    expect(withRequest({ binding: { ...baseRequest.binding, page: 0 } })).toBe("invalidBinding");
    expect(withRequest({ binding: { ...baseRequest.binding, frame: "  " } })).toBe("invalidBinding");
    expect(withRequest({ binding: { ...baseRequest.binding, edition: "" } })).toBe("invalidBinding");
  });

  it("uses the Swift error vocabulary", () => {
    expect([...CALIBRATION_ERROR_CODES]).toEqual([
      "invalidBinding", "invalidCoordinate", "invalidPolicy", "invalidRegion", "insufficientReferencePoints",
      "insufficientCheckPoints", "duplicateControlPoint", "controlOutsideValidRegion", "weakGeometry",
      "unsupportedAntimeridian", "unsupportedLatitude", "transformInvalid", "residualExceeded",
    ]);
  });
});
