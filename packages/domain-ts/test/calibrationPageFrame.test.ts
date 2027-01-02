import { describe, expect, it } from "vitest";
import {
  fitManualCalibration,
  intrinsicRotation,
  makeCalibrationBinding,
  makeCalibrationPageGeometry,
  normalizedPagePoint,
  storedPagePoint,
  surfacePoint,
  uprightPagePoint,
  type CalibrationControlPoint,
  type CalibrationPagePoint,
  type IntrinsicRotation,
} from "../src/index";
import { readVectors } from "./vectors";

// Mirrors CalibrationPageGeometryTests in apps/ios/SimPlateCore and consumes the same
// contracts/testdata/calibration/page-frame-vectors.synthetic.json.

type Pair = [number, number];
interface Fixture {
  geometryVectors: { cropWidth: number; cropHeight: number; inputRotation: number; rotation: number; surfaceWidth: number; surfaceHeight: number }[];
  invalidGeometryVectors: { cropWidth: number; cropHeight: number; inputRotation: number }[];
  surfaceVectors: { cropWidth: number; cropHeight: number; rotation: number; surface: Pair; normalized: Pair | null }[];
  markerPage: {
    cropWidth: number;
    cropHeight: number;
    storedNormalized: { red: Pair; green: Pair };
    byRotate: { rotate: IntrinsicRotation; surfaceWidth: number; surfaceHeight: number; red: { surface: Pair; upright: Pair }; green: { surface: Pair; upright: Pair } }[];
  };
  pointVectors: { rotate: IntrinsicRotation; stored: Pair; upright: Pair }[];
  sameChart: {
    binding: { assetSHA256: string; edition: string; page: number; frame: string | null };
    chartClass: string;
    policy: { maximumResidualMeters: number; minimumReferencePageSpan: number };
    uprightReferencePoints: { page: Pair; coordinate: Pair }[];
    uprightCheckPoints: { page: Pair; coordinate: Pair }[];
    uprightValidRegion: Pair[];
    locate: { coordinate: Pair; expectedUpright: Pair }[];
    outside: Pair[];
    storedFrameByRotate: { rotate: IntrinsicRotation; referencePages: Pair[]; checkPages: Pair[]; validRegion: Pair[] }[];
  };
}

const fixture = readVectors<Fixture>("calibration/page-frame-vectors.synthetic.json");
const point = ([x, y]: Pair): CalibrationPagePoint => ({ x, y });
const near = (actual: CalibrationPagePoint, expected: Pair, label: string) => {
  expect(actual.x, `${label} x`).toBeCloseTo(expected[0], 6);
  expect(actual.y, `${label} y`).toBeCloseTo(expected[1], 6);
};
const ROTATIONS: IntrinsicRotation[] = [0, 90, 180, 270];

describe("page geometry", () => {
  it("reduces any multiple of 90 degrees and swaps the surface for quarter turns", () => {
    for (const row of fixture.geometryVectors) {
      const geometry = makeCalibrationPageGeometry(row.cropWidth, row.cropHeight, row.inputRotation);
      expect(geometry, `${row.inputRotation}`).not.toBeNull();
      expect(geometry?.intrinsicRotationDegrees, `${row.inputRotation}`).toBe(row.rotation);
      expect(geometry?.surfaceWidth, `${row.inputRotation}`).toBe(row.surfaceWidth);
      expect(geometry?.surfaceHeight, `${row.inputRotation}`).toBe(row.surfaceHeight);
      expect(geometry?.cropWidth).toBe(row.cropWidth);
      expect(geometry?.cropHeight).toBe(row.cropHeight);
    }
  });

  it("rejects rotations that are not multiples of 90 and unusable crop rects", () => {
    for (const row of fixture.invalidGeometryVectors) {
      expect(makeCalibrationPageGeometry(row.cropWidth, row.cropHeight, row.inputRotation), JSON.stringify(row)).toBeNull();
    }
    expect(makeCalibrationPageGeometry(Number.NaN, 10, 0)).toBeNull();
    expect(makeCalibrationPageGeometry(10, Number.POSITIVE_INFINITY, 0)).toBeNull();
    expect(intrinsicRotation(45)).toBeNull();
    expect(intrinsicRotation(Number.NaN)).toBeNull();
    expect(intrinsicRotation(90.5)).toBeNull();
  });

  it("normalizes inside the surface and rejects points outside it", () => {
    for (const row of fixture.surfaceVectors) {
      const geometry = makeCalibrationPageGeometry(row.cropWidth, row.cropHeight, row.rotation);
      if (!geometry) throw new Error("vector geometry");
      const normalized = normalizedPagePoint(geometry, row.surface[0], row.surface[1]);
      if (row.normalized === null) expect(normalized, JSON.stringify(row)).toBeNull();
      else {
        near(normalized ?? { x: Number.NaN, y: Number.NaN }, row.normalized, JSON.stringify(row));
        const back = surfacePoint(geometry, point(row.normalized));
        expect(back.x).toBeCloseTo(row.surface[0], 6);
        expect(back.y).toBeCloseTo(row.surface[1], 6);
      }
    }
    const geometry = makeCalibrationPageGeometry(400, 200, 0);
    if (!geometry) throw new Error("geometry");
    expect(normalizedPagePoint(geometry, Number.NaN, 10)).toBeNull();
  });
});

describe("stored page to upright page", () => {
  it("puts the marker squares where every rotation draws them", () => {
    const { storedNormalized, byRotate, cropWidth, cropHeight } = fixture.markerPage;
    for (const row of byRotate) {
      const geometry = makeCalibrationPageGeometry(cropWidth, cropHeight, row.rotate);
      expect(geometry?.surfaceWidth).toBe(row.surfaceWidth);
      expect(geometry?.surfaceHeight).toBe(row.surfaceHeight);
      for (const colour of ["red", "green"] as const) {
        const upright = uprightPagePoint(point(storedNormalized[colour]), row.rotate);
        near(upright, row[colour].upright, `${colour} at ${row.rotate}`);
        if (!geometry) throw new Error("geometry");
        const surface = surfacePoint(geometry, upright);
        expect(surface.x, `${colour} at ${row.rotate}`).toBeCloseTo(row[colour].surface[0], 6);
        expect(surface.y, `${colour} at ${row.rotate}`).toBeCloseTo(row[colour].surface[1], 6);
      }
    }
  });

  it("converts both ways for every rotation", () => {
    for (const row of fixture.pointVectors) {
      near(uprightPagePoint(point(row.stored), row.rotate), row.upright, `up ${row.rotate}`);
      near(storedPagePoint(point(row.upright), row.rotate), row.stored, `down ${row.rotate}`);
    }
  });

  it("is the identity at 0 and returns after four quarter turns", () => {
    const p = point([0.1, 0.2]);
    expect(uprightPagePoint(p, 0)).toEqual(p);
    let turned = p;
    for (let i = 0; i < 4; i += 1) turned = uprightPagePoint(turned, 90);
    near(turned, [0.1, 0.2], "four quarter turns");
  });
});

describe("the same chart on a page with any rotation", () => {
  const chart = fixture.sameChart;
  const control = (c: { page: Pair; coordinate: Pair }): CalibrationControlPoint => ({
    page: point(c.page),
    coordinate: { latitude: c.coordinate[0], longitude: c.coordinate[1] },
  });
  const fit = (references: CalibrationControlPoint[], checks: CalibrationControlPoint[], region: Pair[]) => {
    const result = fitManualCalibration({
      binding: makeCalibrationBinding({ assetSha256: chart.binding.assetSHA256, edition: chart.binding.edition, page: chart.binding.page, frame: chart.binding.frame }),
      kind: "affine",
      referencePoints: references,
      checkPoints: checks,
      validRegion: region.map(point),
      chartClass: chart.chartClass,
      policy: chart.policy,
    });
    if (!result.ok) throw new Error(`fit failed: ${result.error}`);
    return result.calibration;
  };
  const upright = fit(chart.uprightReferencePoints.map(control), chart.uprightCheckPoints.map(control), chart.uprightValidRegion);

  it("stores the same upright points whatever the page rotation", () => {
    for (const row of chart.storedFrameByRotate) {
      chart.uprightReferencePoints.forEach((reference, index) => {
        near(uprightPagePoint(point(row.referencePages[index] ?? [0, 0]), row.rotate), reference.page, `reference ${index} at ${row.rotate}`);
      });
      chart.uprightValidRegion.forEach((corner, index) => {
        near(uprightPagePoint(point(row.validRegion[index] ?? [0, 0]), row.rotate), corner, `outline ${index} at ${row.rotate}`);
      });
    }
  });

  it("fits an old stored-frame calibration, once converted, to the same result on every rotation", () => {
    for (const row of chart.storedFrameByRotate) {
      const convert = (pages: Pair[], source: { coordinate: Pair }[]) =>
        pages.map((stored, index): CalibrationControlPoint => ({
          page: uprightPagePoint(point(stored), row.rotate),
          coordinate: { latitude: source[index]?.coordinate[0] ?? 0, longitude: source[index]?.coordinate[1] ?? 0 },
        }));
      const converted = fit(
        convert(row.referencePages, chart.uprightReferencePoints),
        convert(row.checkPages, chart.uprightCheckPoints),
        row.validRegion.map((corner): Pair => {
          const p = uprightPagePoint(point(corner), row.rotate);
          return [p.x, p.y];
        }),
      );
      expect(converted.worstResidualMeters, `rotate ${row.rotate}`).toBeCloseTo(upright.worstResidualMeters, 6);
      for (const [index, value] of converted.transform.matrix.entries()) {
        expect(value, `matrix ${index} at ${row.rotate}`).toBeCloseTo(upright.transform.matrix[index] ?? Number.NaN, 9);
      }
    }
  });

  it("locates the same upright page point from the same coordinate", () => {
    const binding = { assetSha256: chart.binding.assetSHA256, edition: chart.binding.edition, page: chart.binding.page, frame: chart.binding.frame };
    for (const row of chart.locate) {
      const found = upright.pagePointFor({ latitude: row.coordinate[0], longitude: row.coordinate[1] }, binding);
      near(found ?? { x: Number.NaN, y: Number.NaN }, row.expectedUpright, JSON.stringify(row.coordinate));
    }
    for (const [latitude, longitude] of chart.outside) {
      expect(upright.pagePointFor({ latitude, longitude }, binding), `${latitude}, ${longitude}`).toBeNull();
    }
  });

  it("keeps every rotation listed", () => {
    expect(chart.storedFrameByRotate.map((row) => row.rotate)).toEqual(ROTATIONS);
    expect(fixture.markerPage.byRotate.map((row) => row.rotate)).toEqual(ROTATIONS);
  });
});
