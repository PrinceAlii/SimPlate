import {
  fitManualCalibration,
  makeCalibrationBinding,
  uprightPagePoint,
  type CalibrationAcceptancePolicy,
  type CalibrationControlPoint,
  type CalibrationDocumentBinding,
  type CalibrationErrorCode,
  type CalibrationPagePoint,
  type CalibrationTransformKind,
  type IntrinsicRotation,
  type ValidatedChartCalibration,
} from "@simplate/domain";

export const CALIBRATION_INPUTS_VERSION = 1;

/**
 * The page frame the points are stored in.
 * - `upright`: the page as displayed, the crop rect with the page's own `/Rotate` applied. This is the
 *   frame of `CalibrationPageGeometry` on iOS and of saved annotations. It does not depend on the
 *   reader's rotate buttons.
 * - `unrotated`: the crop rect before `/Rotate`. The web app saved this until the upright frame. A stored
 *   record with no `pageFrame` is in this frame. It equals the upright frame on a page with no `/Rotate`.
 */
export type PageFrame = "upright" | "unrotated";

/**
 * Everything a pilot entered for one calibrated page. It is stored apart from the PDF and fitted
 * again through `fitManualCalibration` whenever it is loaded, so a stored matrix is never trusted.
 * The fields follow `ChartCalibrationInputs` in `apps/ios/SimPlateCore`.
 */
export interface CalibrationInputs {
  schemaVersion: number;
  /** Frame of every page point below. New records are always `upright`. */
  pageFrame: PageFrame;
  binding: CalibrationDocumentBinding;
  kind: CalibrationTransformKind;
  chartClass: string;
  /** Entered by the pilot or a test configuration. The app ships no defaults. */
  policy: CalibrationAcceptancePolicy;
  referencePoints: CalibrationControlPoint[];
  checkPoints: CalibrationControlPoint[];
  /** Plan-view polygon in normalized page coordinates of `pageFrame`. Insets and profiles lie outside it. */
  validRegion: CalibrationPagePoint[];
  /** ISO time. Set only when the pilot deliberately approves the outline. */
  regionApprovedAt: string | null;
  savedAt: string;
}

export type InputsFailure = "unsupportedVersion" | "unrotatedFrame" | "regionNotApproved" | CalibrationErrorCode;

export type InputsOutcome = { ok: true; calibration: ValidatedChartCalibration } | { ok: false; reason: InputsFailure };

/** One stored calibration per file revision, page and frame. The edition label cannot tell two fits of the same bytes apart. */
export function calibrationScopeKey(sha256: string, page: number, frame: string | null | undefined): string {
  return `${sha256.toLowerCase()}|${page}|${frame ?? ""}`;
}

export function scopeKeyOf(inputs: CalibrationInputs): string {
  return calibrationScopeKey(inputs.binding.assetSha256, inputs.binding.page, inputs.binding.frame);
}

export function validateInputs(inputs: CalibrationInputs): InputsOutcome {
  if (inputs.schemaVersion !== CALIBRATION_INPUTS_VERSION) return { ok: false, reason: "unsupportedVersion" };
  // Points in the old frame would land in the wrong place on a rotated page, so they are never fitted.
  if (inputs.pageFrame !== "upright") return { ok: false, reason: "unrotatedFrame" };
  if (inputs.regionApprovedAt === null) return { ok: false, reason: "regionNotApproved" };
  const result = fitManualCalibration({
    binding: makeCalibrationBinding(inputs.binding),
    kind: inputs.kind,
    referencePoints: inputs.referencePoints,
    checkPoints: inputs.checkPoints,
    validRegion: inputs.validRegion,
    chartClass: inputs.chartClass,
    policy: inputs.policy,
  });
  return result.ok ? { ok: true, calibration: result.calibration } : { ok: false, reason: result.error };
}

/**
 * Converts a record saved in the unrotated frame to the upright frame, given the page's own `/Rotate`.
 * The rotation is part of the PDF bytes, so for a record bound to a SHA-256 the conversion is exact.
 * The time it was saved and the outline approval are kept: the pilot placed these points and approved
 * this outline. A record already upright is returned as it is.
 */
export function convertToUprightFrame(inputs: CalibrationInputs, rotation: IntrinsicRotation): CalibrationInputs {
  if (inputs.pageFrame === "upright") return inputs;
  const turn = (point: CalibrationPagePoint): CalibrationPagePoint => uprightPagePoint(point, rotation);
  const turnControl = (control: CalibrationControlPoint): CalibrationControlPoint => ({ page: turn(control.page), coordinate: { ...control.coordinate } });
  return {
    ...inputs,
    pageFrame: "upright",
    referencePoints: inputs.referencePoints.map(turnControl),
    checkPoints: inputs.checkPoints.map(turnControl),
    validRegion: inputs.validRegion.map(turn),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function pagePoint(value: unknown): CalibrationPagePoint | null {
  return isRecord(value) && finite(value["x"]) && finite(value["y"]) ? { x: value["x"], y: value["y"] } : null;
}

function controlPoint(value: unknown): CalibrationControlPoint | null {
  if (!isRecord(value) || !isRecord(value["coordinate"])) return null;
  const page = pagePoint(value["page"]);
  const { latitude, longitude } = value["coordinate"];
  return page && finite(latitude) && finite(longitude) ? { page, coordinate: { latitude, longitude } } : null;
}

function list<T>(value: unknown, read: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const item of value) {
    const parsed = read(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

/** Reads a stored record of unknown shape. Returns null for anything that is not a calibration record. */
export function parseStoredInputs(raw: unknown): CalibrationInputs | null {
  if (!isRecord(raw) || !isRecord(raw["binding"]) || !isRecord(raw["policy"])) return null;
  const { binding, policy } = raw;
  const referencePoints = list(raw["referencePoints"], controlPoint);
  const checkPoints = list(raw["checkPoints"], controlPoint);
  const validRegion = list(raw["validRegion"], pagePoint);
  const frame = binding["frame"];
  const storedFrame = raw["pageFrame"];
  // No marker means the old web frame. A marker this version does not know is not read at all.
  if (storedFrame !== undefined && storedFrame !== "upright" && storedFrame !== "unrotated") return null;
  if (
    !finite(raw["schemaVersion"]) || typeof binding["assetSha256"] !== "string" || typeof binding["edition"] !== "string" ||
    !finite(binding["page"]) || (frame !== null && frame !== undefined && typeof frame !== "string") ||
    (raw["kind"] !== "affine" && raw["kind"] !== "projective") || typeof raw["chartClass"] !== "string" ||
    !finite(policy["maximumResidualMeters"]) || !finite(policy["minimumReferencePageSpan"]) ||
    !referencePoints || !checkPoints || !validRegion || typeof raw["savedAt"] !== "string" ||
    (raw["regionApprovedAt"] !== null && typeof raw["regionApprovedAt"] !== "string")
  ) {
    return null;
  }
  return {
    schemaVersion: raw["schemaVersion"],
    pageFrame: storedFrame ?? "unrotated",
    binding: { assetSha256: binding["assetSha256"], edition: binding["edition"], page: binding["page"], frame: frame ?? null },
    kind: raw["kind"],
    chartClass: raw["chartClass"],
    policy: { maximumResidualMeters: policy["maximumResidualMeters"], minimumReferencePageSpan: policy["minimumReferencePageSpan"] },
    referencePoints,
    checkPoints,
    validRegion,
    regionApprovedAt: raw["regionApprovedAt"],
    savedAt: raw["savedAt"],
  };
}
