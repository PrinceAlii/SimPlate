import type { CalibrationControlPoint, CalibrationPagePoint } from "@simplate/domain";
import { CALIBRATION_INPUTS_VERSION, validateInputs, type CalibrationInputs, type InputsFailure } from "./inputs";
import { parseLatitude, parseLongitude, parsePositive } from "./numbers";

export const MINIMUM_REFERENCE_POINTS = 4;
export const MINIMUM_OUTLINE_CORNERS = 4;

export type PointRole = "reference" | "check";

export interface PointDraft {
  id: string;
  role: PointRole;
  /** Normalized position on the upright page as displayed, or null until the pilot places it. */
  page: CalibrationPagePoint | null;
  latitude: string;
  longitude: string;
}

export interface CalibrationDraft {
  edition: string;
  chartClass: string;
  maximumErrorText: string;
  minimumSpreadText: string;
  points: PointDraft[];
  outline: CalibrationPagePoint[];
  outlineApproved: boolean;
}

export type Selection = { kind: "outline" } | { kind: "point"; id: string };

/** What a point is called in copy: its role, its place among points of that role, and how many there are. */
export interface PointName {
  role: PointRole;
  index: number;
  count: number;
}

export type Issue =
  | { code: "edition" | "chartClass" | "maximumError" | "minimumSpread" | "referencePoints" | "checkPoint" | "outline" | "outlineApproval" | "file" }
  | { code: "place" | "coordinates"; point: PointName };

export type Evaluation =
  | { state: "incomplete"; issue: Issue }
  | { state: "failed"; reason: InputsFailure }
  | { state: "ready"; worstMeters: number; limitMeters: number; inputs: CalibrationInputs };

const newId = (): string => `pt_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

export const newPoint = (role: PointRole): PointDraft => ({ id: newId(), role, page: null, latitude: "", longitude: "" });

export function emptyDraft(): CalibrationDraft {
  return {
    edition: "",
    chartClass: "",
    maximumErrorText: "",
    minimumSpreadText: "",
    points: [...Array.from({ length: MINIMUM_REFERENCE_POINTS }, () => newPoint("reference")), newPoint("check")],
    outline: [],
    outlineApproved: false,
  };
}

const format = (value: number): string => String(Number(value.toFixed(10)));

function draftPoint(control: CalibrationControlPoint, role: PointRole): PointDraft {
  return { id: newId(), role, page: { ...control.page }, latitude: format(control.coordinate.latitude), longitude: format(control.coordinate.longitude) };
}

export function draftFromInputs(inputs: CalibrationInputs): CalibrationDraft {
  return {
    edition: inputs.binding.edition,
    chartClass: inputs.chartClass,
    maximumErrorText: format(inputs.policy.maximumResidualMeters),
    minimumSpreadText: format(inputs.policy.minimumReferencePageSpan * 100),
    points: [...inputs.referencePoints.map((p) => draftPoint(p, "reference")), ...inputs.checkPoints.map((p) => draftPoint(p, "check"))],
    outline: inputs.validRegion.map((p) => ({ ...p })),
    outlineApproved: inputs.regionApprovedAt !== null,
  };
}

export function pointName(draft: CalibrationDraft, point: PointDraft): PointName {
  const same = draft.points.filter((p) => p.role === point.role);
  return { role: point.role, index: same.findIndex((p) => p.id === point.id) + 1, count: same.length };
}

export function canRemovePoint(draft: CalibrationDraft, point: PointDraft): boolean {
  const count = draft.points.filter((p) => p.role === point.role).length;
  return point.role === "reference" ? count > MINIMUM_REFERENCE_POINTS : count > 1;
}

export function addPoint(draft: CalibrationDraft, role: PointRole): { draft: CalibrationDraft; added: PointDraft } {
  const added = newPoint(role);
  const last = draft.points.map((p) => p.role).lastIndexOf(role);
  const points = [...draft.points];
  points.splice(last < 0 ? points.length : last + 1, 0, added);
  return { draft: { ...draft, points }, added };
}

export function removePoint(draft: CalibrationDraft, id: string): CalibrationDraft {
  const point = draft.points.find((p) => p.id === id);
  if (!point || !canRemovePoint(draft, point)) return draft;
  return { ...draft, points: draft.points.filter((p) => p.id !== id) };
}

/** Places the selected target. A placed point moves the selection to the next point that still needs a place. */
export function place(draft: CalibrationDraft, selection: Selection, location: CalibrationPagePoint): { draft: CalibrationDraft; selection: Selection } {
  if (selection.kind === "outline") {
    return { draft: { ...draft, outline: [...draft.outline, location], outlineApproved: false }, selection };
  }
  const index = draft.points.findIndex((p) => p.id === selection.id);
  if (index < 0) return { draft, selection };
  const points = draft.points.map((p, i) => (i === index ? { ...p, page: location } : p));
  const next = points.find((p) => p.page === null);
  return { draft: { ...draft, points }, selection: next ? { kind: "point", id: next.id } : selection };
}

export function undoOutlineCorner(draft: CalibrationDraft): CalibrationDraft {
  return draft.outline.length === 0 ? draft : { ...draft, outline: draft.outline.slice(0, -1), outlineApproved: false };
}

export function clearOutline(draft: CalibrationDraft): CalibrationDraft {
  return { ...draft, outline: [], outlineApproved: false };
}

export function setOutlineApproved(draft: CalibrationDraft, approved: boolean): CalibrationDraft {
  return { ...draft, outlineApproved: approved && draft.outline.length >= MINIMUM_OUTLINE_CORNERS };
}

/**
 * Checks the draft in the order the pilot fills it in and fits it through the domain calibration.
 * `file` is returned when the PDF has not been verified yet.
 */
export function evaluateDraft(draft: CalibrationDraft, context: { sha256: string | null; page: number; now: Date }): Evaluation {
  const incomplete = (issue: Issue): Evaluation => ({ state: "incomplete", issue });
  if (context.sha256 === null) return incomplete({ code: "file" });
  const edition = draft.edition.trim();
  if (edition === "") return incomplete({ code: "edition" });
  const chartClass = draft.chartClass.trim();
  if (chartClass === "") return incomplete({ code: "chartClass" });
  const maximumError = parsePositive(draft.maximumErrorText);
  if (maximumError === null) return incomplete({ code: "maximumError" });
  const spreadPercent = parsePositive(draft.minimumSpreadText);
  if (spreadPercent === null || spreadPercent > 100) return incomplete({ code: "minimumSpread" });

  const references: CalibrationControlPoint[] = [];
  const checks: CalibrationControlPoint[] = [];
  for (const point of draft.points) {
    const name = pointName(draft, point);
    if (point.page === null) return incomplete({ code: "place", point: name });
    const latitude = parseLatitude(point.latitude);
    const longitude = parseLongitude(point.longitude);
    if (latitude === null || longitude === null) return incomplete({ code: "coordinates", point: name });
    (point.role === "reference" ? references : checks).push({ page: point.page, coordinate: { latitude, longitude } });
  }
  if (references.length < MINIMUM_REFERENCE_POINTS) return incomplete({ code: "referencePoints" });
  if (checks.length === 0) return incomplete({ code: "checkPoint" });
  if (draft.outline.length < MINIMUM_OUTLINE_CORNERS) return incomplete({ code: "outline" });
  if (!draft.outlineApproved) return incomplete({ code: "outlineApproval" });

  const now = context.now.toISOString();
  const inputs: CalibrationInputs = {
    schemaVersion: CALIBRATION_INPUTS_VERSION,
    pageFrame: "upright",
    binding: { assetSha256: context.sha256, edition, page: context.page, frame: null },
    kind: "affine",
    chartClass,
    policy: { maximumResidualMeters: maximumError, minimumReferencePageSpan: spreadPercent / 100 },
    referencePoints: references,
    checkPoints: checks,
    validRegion: draft.outline.map((p) => ({ ...p })),
    regionApprovedAt: now,
    savedAt: now,
  };
  const outcome = validateInputs(inputs);
  if (!outcome.ok) return { state: "failed", reason: outcome.reason };
  return { state: "ready", worstMeters: outcome.calibration.worstResidualMeters, limitMeters: outcome.calibration.maximumResidualMeters, inputs };
}
