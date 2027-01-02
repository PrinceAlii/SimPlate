/**
 * Manual chart calibration: affine and projective fits, residuals in meters, validity polygon and
 * document-binding gates. This is a line-for-line port of `ChartCalibration.swift` in
 * `apps/ios/SimPlateCore`. Both must agree on `contracts/testdata/calibration`. Keep algorithmic
 * changes in step with the Swift file.
 *
 * Coordinates: page points are normalized (0...1) over the upright page as displayed, which is the crop rect
 * with the page's own `/Rotate` applied. Origin top-left, y down. See `calibrationPageFrame.ts`.
 * Matrices are row-major. An affine matrix has 6 values, a projective matrix has 9, and both map
 * page to latitude/longitude. All acceptance thresholds come from the caller.
 */
import { trimWhitespaceAndNewlines } from "./text";

export interface CalibrationDocumentBinding {
  /** SHA-256 of the exact document revision, lowercase hexadecimal. */
  assetSha256: string;
  edition: string;
  /** One-based, as in the contracts. */
  page: number;
  frame?: string | null;
}

export interface CalibrationPagePoint {
  x: number;
  y: number;
}

export interface CalibrationGeoPoint {
  latitude: number;
  longitude: number;
}

export interface CalibrationControlPoint {
  page: CalibrationPagePoint;
  coordinate: CalibrationGeoPoint;
}

export type CalibrationTransformKind = "affine" | "projective";

/** `minimumReferencePageSpan` applies per axis and to the minimum width of the reference-point hull. */
export interface CalibrationAcceptancePolicy {
  maximumResidualMeters: number;
  minimumReferencePageSpan: number;
}

export interface CalibrationFitRequest {
  binding: CalibrationDocumentBinding;
  kind: CalibrationTransformKind;
  referencePoints: readonly CalibrationControlPoint[];
  checkPoints: readonly CalibrationControlPoint[];
  validRegion: readonly CalibrationPagePoint[];
  chartClass: string;
  policy: CalibrationAcceptancePolicy;
}

/** Same cases, in the same order, as `CalibrationError` in Swift. */
export const CALIBRATION_ERROR_CODES = [
  "invalidBinding",
  "invalidCoordinate",
  "invalidPolicy",
  "invalidRegion",
  "insufficientReferencePoints",
  "insufficientCheckPoints",
  "duplicateControlPoint",
  "controlOutsideValidRegion",
  "weakGeometry",
  "unsupportedAntimeridian",
  "unsupportedLatitude",
  "transformInvalid",
  "residualExceeded",
] as const;
export type CalibrationErrorCode = (typeof CALIBRATION_ERROR_CODES)[number];

export type CalibrationFitResult =
  | { ok: true; calibration: ValidatedChartCalibration }
  | { ok: false; error: CalibrationErrorCode };

/** Thrown inside the fit and caught at its boundary. Never escapes this module. */
class CalibrationFailure extends Error {
  constructor(readonly code: CalibrationErrorCode) {
    super(code);
  }
}

function fail(code: CalibrationErrorCode): never {
  throw new CalibrationFailure(code);
}

const EPSILON = Number.EPSILON;
const LEAST_NORMAL = 2.2250738585072014e-308;
const EARTH_RADIUS_METERS = 6_371_008.8;
const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const DUPLICATE_COORDINATE_EPSILON = 32 * EPSILON;
const MAXIMUM_CONDITION_NUMBER = 1 / Math.sqrt(EPSILON);

interface MetricPoint {
  x: number;
  y: number;
}

interface Normalization {
  forward: number[];
  inverse: number[];
}

const isValidCoordinate = (latitude: number, longitude: number): boolean =>
  Number.isFinite(latitude) && Number.isFinite(longitude) &&
  latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;

function denominatorMargin(matrix: readonly number[], x: number, y: number): number {
  const scale = Math.abs(m(matrix, 6) * x) + Math.abs(m(matrix, 7) * y) + Math.abs(m(matrix, 8));
  return 64 * EPSILON * Math.max(scale, LEAST_NORMAL);
}

/** Array read that is total under `noUncheckedIndexedAccess`-style linting. Indices are always in range here. */
function m(values: readonly number[], index: number): number {
  return values[index] ?? Number.NaN;
}

function invertHomography(matrix: readonly number[]): number[] | null {
  if (matrix.length !== 9 || !matrix.every(Number.isFinite)) return null;
  const scale = Math.max(...matrix.map(Math.abs));
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const v = matrix.map((value) => value / scale);
  const cofactors = [
    m(v, 4) * m(v, 8) - m(v, 5) * m(v, 7), m(v, 2) * m(v, 7) - m(v, 1) * m(v, 8), m(v, 1) * m(v, 5) - m(v, 2) * m(v, 4),
    m(v, 5) * m(v, 6) - m(v, 3) * m(v, 8), m(v, 0) * m(v, 8) - m(v, 2) * m(v, 6), m(v, 2) * m(v, 3) - m(v, 0) * m(v, 5),
    m(v, 3) * m(v, 7) - m(v, 4) * m(v, 6), m(v, 1) * m(v, 6) - m(v, 0) * m(v, 7), m(v, 0) * m(v, 4) - m(v, 1) * m(v, 3),
  ];
  const determinant = m(v, 0) * m(cofactors, 0) + m(v, 1) * m(cofactors, 3) + m(v, 2) * m(cofactors, 6);
  if (!Number.isFinite(determinant) || !(Math.abs(determinant) > 64 * EPSILON)) return null;
  const inverse = cofactors.map((value) => value / determinant);
  return inverse.every(Number.isFinite) ? inverse : null;
}

/** Row-major page-to-latitude/longitude matrix with a private inverse. */
export class CalibrationTransform {
  readonly kind: CalibrationTransformKind;
  readonly matrix: readonly number[];
  readonly #inverse: readonly number[];

  /** @internal Built only by a successful fit. */
  constructor(token: symbol, kind: CalibrationTransformKind, matrix: readonly number[], inverse: readonly number[]) {
    if (token !== INTERNAL) throw new Error("CalibrationTransform is created by fitManualCalibration only");
    this.kind = kind;
    this.matrix = matrix;
    this.#inverse = inverse;
  }

  /** @internal */
  get homogeneousMatrix(): number[] {
    const v = this.matrix;
    if (this.kind === "affine") return [m(v, 0), m(v, 1), m(v, 2), m(v, 3), m(v, 4), m(v, 5), 0, 0, 1];
    return [...v];
  }

  /** @internal Unguarded by region and binding. */
  coordinateFor(page: CalibrationPagePoint): CalibrationGeoPoint | null {
    const h = this.homogeneousMatrix;
    const denominator = m(h, 6) * page.x + m(h, 7) * page.y + m(h, 8);
    if (!Number.isFinite(denominator) || !(Math.abs(denominator) > denominatorMargin(h, page.x, page.y))) return null;
    const latitude = (m(h, 0) * page.x + m(h, 1) * page.y + m(h, 2)) / denominator;
    const longitude = (m(h, 3) * page.x + m(h, 4) * page.y + m(h, 5)) / denominator;
    if (!isValidCoordinate(latitude, longitude)) return null;
    return { latitude, longitude };
  }

  /** @internal Unguarded by region and binding. */
  pagePointFor(coordinate: CalibrationGeoPoint): CalibrationPagePoint | null {
    if (!isValidCoordinate(coordinate.latitude, coordinate.longitude)) return null;
    const inv = this.#inverse;
    const denominator = m(inv, 6) * coordinate.latitude + m(inv, 7) * coordinate.longitude + m(inv, 8);
    if (!Number.isFinite(denominator) || !(Math.abs(denominator) > denominatorMargin(inv, coordinate.latitude, coordinate.longitude))) {
      return null;
    }
    const x = (m(inv, 0) * coordinate.latitude + m(inv, 1) * coordinate.longitude + m(inv, 2)) / denominator;
    const y = (m(inv, 3) * coordinate.latitude + m(inv, 4) * coordinate.longitude + m(inv, 5)) / denominator;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  }
}

const INTERNAL = Symbol("simplate.calibration.internal");

/** Lower-cases the hash like the Swift initializer and keeps an absent frame as `null`. */
export function makeCalibrationBinding(binding: CalibrationDocumentBinding): CalibrationDocumentBinding {
  return {
    assetSha256: binding.assetSha256.toLowerCase(),
    edition: binding.edition,
    page: binding.page,
    frame: binding.frame ?? null,
  };
}

export function calibrationBindingsEqual(a: CalibrationDocumentBinding, b: CalibrationDocumentBinding): boolean {
  const left = makeCalibrationBinding(a);
  const right = makeCalibrationBinding(b);
  return left.assetSha256 === right.assetSha256 && left.edition === right.edition &&
    left.page === right.page && left.frame === right.frame;
}

export function isNormalizedPagePoint(point: CalibrationPagePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}

/**
 * A calibration can only be created by a successful fit. Its mapping methods require the exact
 * document binding and keep every point inside the validated region.
 */
export class ValidatedChartCalibration {
  readonly binding: CalibrationDocumentBinding;
  readonly transform: CalibrationTransform;
  readonly validRegion: readonly CalibrationPagePoint[];
  readonly chartClass: string;
  readonly referenceResidualMeters: readonly number[];
  readonly checkResidualMeters: readonly number[];
  readonly worstResidualMeters: number;
  readonly maximumResidualMeters: number;

  /** @internal Built only by `fitManualCalibration`. */
  constructor(
    token: symbol,
    fields: {
      binding: CalibrationDocumentBinding;
      transform: CalibrationTransform;
      validRegion: readonly CalibrationPagePoint[];
      chartClass: string;
      referenceResidualMeters: readonly number[];
      checkResidualMeters: readonly number[];
      maximumResidualMeters: number;
    },
  ) {
    if (token !== INTERNAL) throw new Error("ValidatedChartCalibration is created by fitManualCalibration only");
    this.binding = fields.binding;
    this.transform = fields.transform;
    this.validRegion = fields.validRegion;
    this.chartClass = fields.chartClass;
    this.referenceResidualMeters = fields.referenceResidualMeters;
    this.checkResidualMeters = fields.checkResidualMeters;
    this.worstResidualMeters = Math.max(0, ...fields.referenceResidualMeters, ...fields.checkResidualMeters);
    this.maximumResidualMeters = fields.maximumResidualMeters;
  }

  /** Page to position. `null` for another document, an out-of-region point or an invalid result. */
  coordinateFor(page: CalibrationPagePoint, document: CalibrationDocumentBinding): CalibrationGeoPoint | null {
    if (!calibrationBindingsEqual(document, this.binding)) return null;
    if (!isNormalizedPagePoint(page) || !pointInPolygon(page, this.validRegion)) return null;
    return this.transform.coordinateFor(page);
  }

  /** Position to page. `null` for another document or a result outside the validated region. */
  pagePointFor(coordinate: CalibrationGeoPoint, document: CalibrationDocumentBinding): CalibrationPagePoint | null {
    if (!calibrationBindingsEqual(document, this.binding)) return null;
    const page = this.transform.pagePointFor(coordinate);
    if (page === null || !isNormalizedPagePoint(page) || !pointInPolygon(page, this.validRegion)) return null;
    return page;
  }
}

/** Fit and validate. Every failure is a code from {@link CALIBRATION_ERROR_CODES}. */
export function fitManualCalibration(request: CalibrationFitRequest): CalibrationFitResult {
  try {
    return { ok: true, calibration: fit(request) };
  } catch (error) {
    if (error instanceof CalibrationFailure) return { ok: false, error: error.code };
    throw error;
  }
}

function fit(request: CalibrationFitRequest): ValidatedChartCalibration {
  const binding = makeCalibrationBinding(request.binding);
  validateBinding(binding);
  validatePolicy(request.policy);
  if (request.referencePoints.length < 4) fail("insufficientReferencePoints");
  if (request.checkPoints.length === 0) fail("insufficientCheckPoints");
  if (trimWhitespaceAndNewlines(request.chartClass).length === 0) fail("invalidPolicy");

  validateRegion(request.validRegion);
  const allControls = [...request.referencePoints, ...request.checkPoints];
  if (!allControls.every((c) => isNormalizedPagePoint(c.page) && isValidCoordinate(c.coordinate.latitude, c.coordinate.longitude))) {
    fail("invalidCoordinate");
  }
  if (!allControls.every((c) => pointInPolygon(c.page, request.validRegion))) fail("controlOutsideValidRegion");
  validateIndependentPoints(allControls);
  validatePageSpread(request.referencePoints.map((c) => c.page), request.policy.minimumReferencePageSpan);

  const referenceGeographicSpan = maximumGroundSpan(request.referencePoints.map((c) => c.coordinate));
  if (!Number.isFinite(referenceGeographicSpan) || !(request.policy.maximumResidualMeters < referenceGeographicSpan)) {
    fail("invalidPolicy");
  }

  const origin = localOrigin(request.referencePoints.map((c) => c.coordinate));
  const referenceMetricPoints = request.referencePoints.map((c) => project(c.coordinate, origin));
  for (const control of allControls) project(control.coordinate, origin);
  const pageReferencePoints: MetricPoint[] = request.referencePoints.map((c) => ({ x: c.page.x, y: c.page.y }));
  const pageNormalization = normalization(pageReferencePoints);
  const metricNormalization = normalization(referenceMetricPoints);

  const referencePagesNormalized = pageReferencePoints.map((p) => applying(pageNormalization.forward, p));
  const referenceGroundNormalized = referenceMetricPoints.map((p) => applying(metricNormalization.forward, p));

  const metricHomography = request.kind === "affine"
    ? fitAffine(referencePagesNormalized, referenceGroundNormalized)
    : fitProjective(referencePagesNormalized, referenceGroundNormalized);

  const denormalized = multiply3x3(
    metricNormalization.inverse,
    multiply3x3(metricHomography, pageNormalization.forward),
  );
  if (!denormalized.every(Number.isFinite)) fail("transformInvalid");

  const geodeticMatrix = makeGeodeticMatrix(denormalized, request.kind, origin);
  const inverseMetricHomography = inverseHomography(metricHomography);
  const metricToPage = multiply3x3(
    pageNormalization.inverse,
    multiply3x3(inverseMetricHomography, metricNormalization.forward),
  );
  const cosineLatitude = Math.cos(origin.x * DEGREES_TO_RADIANS);
  if (!(Math.abs(cosineLatitude) > Math.sqrt(EPSILON))) fail("unsupportedLatitude");
  const latitudePerMeter = RADIANS_TO_DEGREES / EARTH_RADIUS_METERS;
  const longitudePerMeter = RADIANS_TO_DEGREES / (EARTH_RADIUS_METERS * cosineLatitude);
  const geoToMetric = [
    0, 1 / longitudePerMeter, -origin.y / longitudePerMeter,
    1 / latitudePerMeter, 0, -origin.x / latitudePerMeter,
    0, 0, 1,
  ];
  const inverseGeodetic = canonicalHomography(multiply3x3(metricToPage, geoToMetric));
  const transform = makeTransform(request.kind, geodeticMatrix, inverseGeodetic);
  validateProjectiveDenominator(transform, request.validRegion, allControls.map((c) => c.page));

  const referenceResiduals: number[] = [];
  for (const control of request.referencePoints) {
    const predicted = transform.coordinateFor(control.page);
    if (predicted === null) return fail("transformInvalid");
    const residual = distanceMeters(predicted, control.coordinate);
    if (!Number.isFinite(residual)) fail("transformInvalid");
    referenceResiduals.push(residual);
  }

  const checkResiduals: number[] = [];
  for (const control of request.checkPoints) {
    const predicted = transform.coordinateFor(control.page);
    if (predicted === null) return fail("transformInvalid");
    const residual = distanceMeters(predicted, control.coordinate);
    if (!Number.isFinite(residual)) fail("transformInvalid");
    checkResiduals.push(residual);
  }

  if (![...referenceResiduals, ...checkResiduals].every((r) => r <= request.policy.maximumResidualMeters)) {
    fail("residualExceeded");
  }

  return new ValidatedChartCalibration(INTERNAL, {
    binding,
    transform,
    validRegion: request.validRegion.map((p) => ({ x: p.x, y: p.y })),
    chartClass: request.chartClass,
    referenceResidualMeters: referenceResiduals,
    checkResidualMeters: checkResiduals,
    maximumResidualMeters: request.policy.maximumResidualMeters,
  });
}

/** Even-odd test. Points on an edge count as inside. */
export function pointInPolygon(point: CalibrationPagePoint, polygon: readonly CalibrationPagePoint[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index];
    const b = polygon[(index + 1) % polygon.length];
    if (a === undefined || b === undefined) return false;
    if (isOnSegment(point, a, b)) return true;
    const crosses = (a.y > point.y) !== (b.y > point.y);
    if (crosses) {
      const xAtY = a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y);
      if (point.x < xAtY) inside = !inside;
    }
  }
  return inside;
}

function validateBinding(binding: CalibrationDocumentBinding): void {
  const validHash = /^[0-9a-f]{64}$/.test(binding.assetSha256);
  const validFrame = binding.frame === null || binding.frame === undefined ||
    trimWhitespaceAndNewlines(binding.frame).length > 0;
  if (!validHash || trimWhitespaceAndNewlines(binding.edition).length === 0 ||
    !Number.isInteger(binding.page) || binding.page < 1 || !validFrame) {
    fail("invalidBinding");
  }
}

function validatePolicy(policy: CalibrationAcceptancePolicy): void {
  if (!(Number.isFinite(policy.maximumResidualMeters) && policy.maximumResidualMeters > 0 &&
    policy.maximumResidualMeters < Math.PI * EARTH_RADIUS_METERS &&
    Number.isFinite(policy.minimumReferencePageSpan) && policy.minimumReferencePageSpan > 0 &&
    policy.minimumReferencePageSpan <= 1)) {
    fail("invalidPolicy");
  }
}

function validatePageSpread(points: readonly CalibrationPagePoint[], minimumSpan: number): void {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xSpan = (xs.length ? Math.max(...xs) : 0) - (xs.length ? Math.min(...xs) : 0);
  const ySpan = (ys.length ? Math.max(...ys) : 0) - (ys.length ? Math.min(...ys) : 0);
  if (!(xSpan >= minimumSpan && ySpan >= minimumSpan)) fail("weakGeometry");

  const hull = convexHull(points);
  if (hull.length < 3) fail("weakGeometry");
  let minimumWidth = Number.POSITIVE_INFINITY;
  for (let index = 0; index < hull.length; index += 1) {
    const a = hull[index];
    const b = hull[(index + 1) % hull.length];
    if (a === undefined || b === undefined) return fail("weakGeometry");
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const edgeLength = Math.hypot(dx, dy);
    if (!Number.isFinite(edgeLength) || !(edgeLength > LEAST_NORMAL)) fail("weakGeometry");
    const normalX = -dy / edgeLength;
    const normalY = dx / edgeLength;
    const projections = hull.map((p) => p.x * normalX + p.y * normalY);
    const width = Math.max(...projections) - Math.min(...projections);
    minimumWidth = Math.min(minimumWidth, width);
  }
  if (!(Number.isFinite(minimumWidth) && minimumWidth >= minimumSpan)) fail("weakGeometry");
}

function convexHull(points: readonly CalibrationPagePoint[]): CalibrationPagePoint[] {
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (sorted.length < 3) return sorted;
  const build = (ordered: readonly CalibrationPagePoint[]): CalibrationPagePoint[] => {
    const chain: CalibrationPagePoint[] = [];
    for (const point of ordered) {
      while (chain.length >= 2) {
        const a = chain[chain.length - 2];
        const b = chain[chain.length - 1];
        if (a === undefined || b === undefined || orientation(a, b, point) > 0) break;
        chain.pop();
      }
      chain.push(point);
    }
    return chain;
  };
  const lower = build(sorted);
  const upper = build([...sorted].reverse());
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function validateIndependentPoints(controls: readonly CalibrationControlPoint[]): void {
  for (let left = 0; left < controls.length; left += 1) {
    for (let right = left + 1; right < controls.length; right += 1) {
      const a = controls[left];
      const b = controls[right];
      if (a === undefined || b === undefined) return fail("duplicateControlPoint");
      if (samePagePoint(a.page, b.page) || sameGeoPoint(a.coordinate, b.coordinate)) fail("duplicateControlPoint");
    }
  }
}

const samePagePoint = (a: CalibrationPagePoint, b: CalibrationPagePoint): boolean =>
  Math.abs(a.x - b.x) <= DUPLICATE_COORDINATE_EPSILON && Math.abs(a.y - b.y) <= DUPLICATE_COORDINATE_EPSILON;

const sameGeoPoint = (a: CalibrationGeoPoint, b: CalibrationGeoPoint): boolean =>
  distanceMeters(a, b) <= DUPLICATE_COORDINATE_EPSILON * EARTH_RADIUS_METERS;

function validateRegion(polygon: readonly CalibrationPagePoint[]): void {
  if (polygon.length < 4 || !polygon.every(isNormalizedPagePoint)) fail("invalidRegion");
  for (let left = 0; left < polygon.length; left += 1) {
    for (let right = left + 1; right < polygon.length; right += 1) {
      const a = polygon[left];
      const b = polygon[right];
      if (a !== undefined && b !== undefined && samePagePoint(a, b)) fail("invalidRegion");
    }
  }

  let twiceArea = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    if (current === undefined || next === undefined) return fail("invalidRegion");
    twiceArea += current.x * next.y - next.x * current.y;
  }
  if (!(Number.isFinite(twiceArea) && Math.abs(twiceArea) > 64 * EPSILON)) fail("invalidRegion");

  for (let first = 0; first < polygon.length; first += 1) {
    const firstNext = (first + 1) % polygon.length;
    for (let second = first + 1; second < polygon.length; second += 1) {
      const secondNext = (second + 1) % polygon.length;
      if (firstNext === second || secondNext === first) continue;
      const a = polygon[first];
      const b = polygon[firstNext];
      const c = polygon[second];
      const d = polygon[secondNext];
      if (a === undefined || b === undefined || c === undefined || d === undefined) return fail("invalidRegion");
      if (segmentsIntersect(a, b, c, d)) fail("invalidRegion");
    }
  }
}

function segmentsIntersect(
  a: CalibrationPagePoint,
  b: CalibrationPagePoint,
  c: CalibrationPagePoint,
  d: CalibrationPagePoint,
): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  return isOnSegment(c, a, b) || isOnSegment(d, a, b) || isOnSegment(a, c, d) || isOnSegment(b, c, d);
}

const orientation = (a: CalibrationPagePoint, b: CalibrationPagePoint, c: CalibrationPagePoint): number =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function isOnSegment(point: CalibrationPagePoint, a: CalibrationPagePoint, b: CalibrationPagePoint): boolean {
  const cross = orientation(a, b, point);
  const scale = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
  const epsilon = 64 * EPSILON * scale;
  return Math.abs(cross) <= epsilon &&
    point.x >= Math.min(a.x, b.x) - epsilon && point.x <= Math.max(a.x, b.x) + epsilon &&
    point.y >= Math.min(a.y, b.y) - epsilon && point.y <= Math.max(a.y, b.y) + epsilon;
}

/** Metric origin as (latitude, longitude) in the x and y slots, as in Swift. */
function localOrigin(coordinates: readonly CalibrationGeoPoint[]): MetricPoint {
  const count = coordinates.length;
  const averageLatitude = coordinates.reduce((sum, c) => sum + c.latitude, 0) / count;
  const sinLongitude = coordinates.reduce((sum, c) => sum + Math.sin(c.longitude * DEGREES_TO_RADIANS), 0);
  const cosLongitude = coordinates.reduce((sum, c) => sum + Math.cos(c.longitude * DEGREES_TO_RADIANS), 0);
  const resultant = Math.hypot(sinLongitude, cosLongitude);
  if (!(resultant > 64 * EPSILON * count)) fail("unsupportedAntimeridian");
  const longitude = Math.atan2(sinLongitude, cosLongitude) * RADIANS_TO_DEGREES;
  const cosineLatitude = Math.cos(averageLatitude * DEGREES_TO_RADIANS);
  if (!(Math.abs(cosineLatitude) > Math.sqrt(EPSILON))) fail("unsupportedLatitude");
  const origin = { x: averageLatitude, y: longitude };
  for (const coordinate of coordinates) project(coordinate, origin);
  return origin;
}

function project(coordinate: CalibrationGeoPoint, origin: MetricPoint): MetricPoint {
  if (!isValidCoordinate(coordinate.latitude, coordinate.longitude)) fail("invalidCoordinate");
  const latitudeDelta = coordinate.latitude - origin.x;
  let longitudeDelta = coordinate.longitude - origin.y;
  if (longitudeDelta > 180) longitudeDelta -= 360;
  if (longitudeDelta < -180) longitudeDelta += 360;
  const unwrappedLongitude = origin.y + longitudeDelta;
  if (!(unwrappedLongitude >= -180 && unwrappedLongitude <= 180)) fail("unsupportedAntimeridian");
  const cosineLatitude = Math.cos(origin.x * DEGREES_TO_RADIANS);
  if (!(Math.abs(cosineLatitude) > Math.sqrt(EPSILON))) fail("unsupportedLatitude");
  const east = EARTH_RADIUS_METERS * cosineLatitude * longitudeDelta * DEGREES_TO_RADIANS;
  const north = EARTH_RADIUS_METERS * latitudeDelta * DEGREES_TO_RADIANS;
  if (!Number.isFinite(east) || !Number.isFinite(north)) fail("invalidCoordinate");
  return { x: east, y: north };
}

function maximumGroundSpan(coordinates: readonly CalibrationGeoPoint[]): number {
  let maximum = 0;
  for (let left = 0; left < coordinates.length; left += 1) {
    for (let right = left + 1; right < coordinates.length; right += 1) {
      const a = coordinates[left];
      const b = coordinates[right];
      if (a !== undefined && b !== undefined) maximum = Math.max(maximum, distanceMeters(a, b));
    }
  }
  return maximum;
}

/** Haversine distance on the fixed-radius sphere used by the Swift core. */
export function distanceMeters(a: CalibrationGeoPoint, b: CalibrationGeoPoint): number {
  const latitude1 = a.latitude * DEGREES_TO_RADIANS;
  const latitude2 = b.latitude * DEGREES_TO_RADIANS;
  const deltaLatitude = (b.latitude - a.latitude) * DEGREES_TO_RADIANS;
  let deltaLongitude = (b.longitude - a.longitude) * DEGREES_TO_RADIANS;
  if (deltaLongitude > Math.PI) deltaLongitude -= 2 * Math.PI;
  if (deltaLongitude < -Math.PI) deltaLongitude += 2 * Math.PI;
  const latitudeTerm = Math.sin(deltaLatitude / 2);
  const longitudeTerm = Math.sin(deltaLongitude / 2);
  const haversine = latitudeTerm * latitudeTerm + Math.cos(latitude1) * Math.cos(latitude2) * longitudeTerm * longitudeTerm;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(Math.min(1, Math.max(0, haversine))));
}

function normalization(points: readonly MetricPoint[]): Normalization {
  if (points.length === 0) fail("weakGeometry");
  const meanX = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const meanY = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const meanDistance = points.reduce((sum, p) => sum + Math.hypot(p.x - meanX, p.y - meanY), 0) / points.length;
  if (!Number.isFinite(meanDistance) || !(meanDistance > LEAST_NORMAL)) fail("weakGeometry");
  const scale = Math.sqrt(2) / meanDistance;
  if (!Number.isFinite(scale)) fail("weakGeometry");
  return {
    forward: [scale, 0, -scale * meanX, 0, scale, -scale * meanY, 0, 0, 1],
    inverse: [1 / scale, 0, meanX, 0, 1 / scale, meanY, 0, 0, 1],
  };
}

const applying = (matrix: readonly number[], point: MetricPoint): MetricPoint => ({
  x: m(matrix, 0) * point.x + m(matrix, 1) * point.y + m(matrix, 2),
  y: m(matrix, 3) * point.x + m(matrix, 4) * point.y + m(matrix, 5),
});

function fitAffine(page: readonly MetricPoint[], ground: readonly MetricPoint[]): number[] {
  const design = page.map((p) => [p.x, p.y, 1]);
  const east = solveLeastSquares(design, ground.map((g) => g.x), 3);
  const north = solveLeastSquares(design, ground.map((g) => g.y), 3);
  return [m(east, 0), m(east, 1), m(east, 2), m(north, 0), m(north, 1), m(north, 2), 0, 0, 1];
}

function fitProjective(page: readonly MetricPoint[], ground: readonly MetricPoint[]): number[] {
  const design: number[][] = [];
  const rightHandSide: number[] = [];
  page.forEach((source, index) => {
    const target = ground[index];
    if (target === undefined) return fail("weakGeometry");
    design.push([source.x, source.y, 1, 0, 0, 0, -target.x * source.x, -target.x * source.y]);
    rightHandSide.push(target.x);
    design.push([0, 0, 0, source.x, source.y, 1, -target.y * source.x, -target.y * source.y]);
    rightHandSide.push(target.y);
  });
  return [...solveLeastSquares(design, rightHandSide, 8), 1];
}

/** Householder QR least squares with a condition check on the R diagonal. */
function solveLeastSquares(matrix: readonly (readonly number[])[], rightHandSide: readonly number[], columnCount: number): number[] {
  if (matrix.length !== rightHandSide.length || matrix.length < columnCount ||
    !matrix.every((row) => row.length === columnCount && row.every(Number.isFinite)) ||
    !rightHandSide.every(Number.isFinite)) {
    fail("weakGeometry");
  }

  const a = matrix.map((row) => [...row]);
  const b = [...rightHandSide];
  const cell = (row: number, column: number): number => a[row]?.[column] ?? Number.NaN;
  const diagonal: number[] = [];
  for (let column = 0; column < columnCount; column += 1) {
    let sumSquares = 0;
    for (let row = column; row < a.length; row += 1) sumSquares += cell(row, column) * cell(row, column);
    const norm = Math.sqrt(sumSquares);
    if (!Number.isFinite(norm) || !(norm > LEAST_NORMAL)) fail("weakGeometry");
    const alpha = cell(column, column) >= 0 ? -norm : norm;
    const reflector = new Array<number>(a.length - column).fill(0);
    reflector[0] = cell(column, column) - alpha;
    for (let row = column + 1; row < a.length; row += 1) reflector[row - column] = cell(row, column);
    const reflectorNorm = reflector.reduce((sum, value) => sum + value * value, 0);
    if (!Number.isFinite(reflectorNorm) || !(reflectorNorm > LEAST_NORMAL)) fail("weakGeometry");
    const beta = 2 / reflectorNorm;

    for (let targetColumn = column; targetColumn < columnCount; targetColumn += 1) {
      let dot = 0;
      for (let row = column; row < a.length; row += 1) dot += (reflector[row - column] ?? 0) * cell(row, targetColumn);
      const projection = beta * dot;
      for (let row = column; row < a.length; row += 1) {
        const target = a[row];
        if (target !== undefined) target[targetColumn] = cell(row, targetColumn) - projection * (reflector[row - column] ?? 0);
      }
    }
    let rightDot = 0;
    for (let row = column; row < b.length; row += 1) rightDot += (reflector[row - column] ?? 0) * (b[row] ?? 0);
    const rightProjection = beta * rightDot;
    for (let row = column; row < b.length; row += 1) b[row] = (b[row] ?? 0) - rightProjection * (reflector[row - column] ?? 0);
    const pivotRow = a[column];
    if (pivotRow !== undefined) pivotRow[column] = alpha;
    for (let row = column + 1; row < a.length; row += 1) {
      const target = a[row];
      if (target !== undefined) target[column] = 0;
    }
    diagonal.push(Math.abs(alpha));
  }

  const minimumDiagonal = Math.min(...diagonal);
  const maximumDiagonal = Math.max(...diagonal);
  if (!(minimumDiagonal > 0 && maximumDiagonal / minimumDiagonal <= MAXIMUM_CONDITION_NUMBER)) fail("weakGeometry");

  const solution = new Array<number>(columnCount).fill(0);
  for (let row = columnCount - 1; row >= 0; row -= 1) {
    let remainder = 0;
    for (let column = row + 1; column < columnCount; column += 1) remainder += cell(row, column) * (solution[column] ?? 0);
    const pivot = cell(row, row);
    if (!Number.isFinite(pivot) || !(Math.abs(pivot) > LEAST_NORMAL)) fail("weakGeometry");
    solution[row] = ((b[row] ?? Number.NaN) - remainder) / pivot;
  }
  if (!solution.every(Number.isFinite)) fail("weakGeometry");
  return solution;
}

function makeGeodeticMatrix(metric: readonly number[], kind: CalibrationTransformKind, origin: MetricPoint): number[] {
  if (metric.length !== 9) fail("transformInvalid");
  const cosineLatitude = Math.cos(origin.x * DEGREES_TO_RADIANS);
  if (!(Math.abs(cosineLatitude) > Math.sqrt(EPSILON))) fail("unsupportedLatitude");
  const latitudePerMeter = RADIANS_TO_DEGREES / EARTH_RADIUS_METERS;
  const longitudePerMeter = RADIANS_TO_DEGREES / (EARTH_RADIUS_METERS * cosineLatitude);
  const geodetic = new Array<number>(9).fill(0);
  for (let column = 0; column < 3; column += 1) {
    geodetic[column] = origin.x * m(metric, 6 + column) + latitudePerMeter * m(metric, 3 + column);
    geodetic[3 + column] = origin.y * m(metric, 6 + column) + longitudePerMeter * m(metric, column);
    geodetic[6 + column] = m(metric, 6 + column);
  }
  if (!geodetic.every(Number.isFinite)) fail("transformInvalid");
  if (kind === "affine") return geodetic.slice(0, 6);
  return canonicalHomography(geodetic);
}

function makeTransform(kind: CalibrationTransformKind, matrix: readonly number[], inverse: readonly number[]): CalibrationTransform {
  const expectedCount = kind === "affine" ? 6 : 9;
  if (matrix.length !== expectedCount || !matrix.every(Number.isFinite) ||
    inverse.length !== 9 || !inverse.every(Number.isFinite)) {
    fail("transformInvalid");
  }
  return new CalibrationTransform(INTERNAL, kind, matrix, inverse);
}

function inverseHomography(matrix: readonly number[]): number[] {
  return invertHomography(matrix) ?? fail("weakGeometry");
}

function canonicalHomography(matrix: readonly number[]): number[] {
  if (matrix.length !== 9 || !matrix.every(Number.isFinite)) fail("transformInvalid");
  let largestIndex = 0;
  for (let index = 1; index < matrix.length; index += 1) {
    if (Math.abs(m(matrix, largestIndex)) < Math.abs(m(matrix, index))) largestIndex = index;
  }
  const maximum = Math.abs(m(matrix, largestIndex));
  if (!(Number.isFinite(maximum) && maximum > 0)) fail("transformInvalid");
  const divisor = Math.abs(m(matrix, 8)) > 64 * EPSILON * maximum ? m(matrix, 8) : m(matrix, largestIndex);
  const canonical = matrix.map((value) => value / divisor);
  if (!canonical.every(Number.isFinite)) fail("transformInvalid");
  return canonical;
}

function validateProjectiveDenominator(
  transform: CalibrationTransform,
  region: readonly CalibrationPagePoint[],
  controls: readonly CalibrationPagePoint[],
): void {
  const h = transform.homogeneousMatrix;
  const points = [...region, ...controls];
  const denominators = points.map((p) => m(h, 6) * p.x + m(h, 7) * p.y + m(h, 8));
  const firstNegative = (denominators[0] ?? 0) < 0;
  const usable = denominators.every(Number.isFinite) &&
    denominators.every((value, index) => {
      const p = points[index];
      return p !== undefined && Math.abs(value) > denominatorMargin(h, p.x, p.y) && (value < 0) === firstNegative;
    });
  if (!usable) fail("transformInvalid");
  if (!region.every((p) => transform.coordinateFor(p) !== null)) fail("transformInvalid");
}

function multiply3x3(a: readonly number[], b: readonly number[]): number[] {
  const result = new Array<number>(9).fill(0);
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      let sum = 0;
      for (let index = 0; index < 3; index += 1) sum += m(a, row * 3 + index) * m(b, index * 3 + column);
      result[row * 3 + column] = sum;
    }
  }
  return result;
}
