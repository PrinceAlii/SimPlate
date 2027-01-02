import { calibrationBindingsEqual, type CalibrationGeoPoint, type CalibrationPagePoint, type ValidatedChartCalibration } from "@simplate/domain";
import { scopeKeyOf, validateInputs, type CalibrationInputs } from "./inputs";
import { parseLatitude, parseLongitude } from "./numbers";

/** A saved calibration that fits again. Only validated records are candidates, so an unapproved outline or a failed fit never appears. */
export interface PreviewCandidate {
  id: string;
  inputs: CalibrationInputs;
  calibration: ValidatedChartCalibration;
  page: number;
  edition: string;
  frame: string | null;
}

/**
 * Validated calibrations saved for exactly the verified file revision. When a page has several,
 * the caller asks the pilot to choose. A record with a different hash is never a candidate.
 */
export function previewCandidates(records: readonly CalibrationInputs[], verifiedSha256: string, page?: number): PreviewCandidate[] {
  const sha = verifiedSha256.toLowerCase();
  const latest = new Map<string, CalibrationInputs>();
  for (const inputs of records) {
    if (inputs.binding.assetSha256.toLowerCase() !== sha || (page !== undefined && inputs.binding.page !== page)) continue;
    const key = scopeKeyOf(inputs);
    const existing = latest.get(key);
    if (existing && existing.savedAt >= inputs.savedAt) continue;
    latest.set(key, inputs);
  }
  const candidates: PreviewCandidate[] = [];
  for (const [id, inputs] of latest) {
    const outcome = validateInputs(inputs);
    if (!outcome.ok) continue;
    candidates.push({ id, inputs, calibration: outcome.calibration, page: inputs.binding.page, edition: inputs.binding.edition, frame: inputs.binding.frame ?? null });
  }
  return candidates.sort((a, b) => a.page - b.page || a.edition.localeCompare(b.edition) || (a.frame ?? "").localeCompare(b.frame ?? ""));
}

export type PreviewOutcome =
  | { kind: "located"; point: CalibrationPagePoint; coordinate: CalibrationGeoPoint }
  | { kind: "invalidEntry"; field: "latitude" | "longitude" }
  /** The typed position falls outside the approved plan-view outline or the page. */
  | { kind: "outsideCalibratedArea" }
  /** The calibration was saved for a different file revision or page than the one shown. */
  | { kind: "documentMismatch" };

/**
 * Turns a typed position into a page point for a preview marker. There is no aircraft feed and no
 * release tolerance: a point is either inside the validated outline of this file revision and page,
 * or it is not shown. `verifiedSha256` is the hash of the bytes that were checked and are on screen.
 */
export function locatePreview(input: { latitudeText: string; longitudeText: string; candidate: PreviewCandidate; verifiedSha256: string; page: number }): PreviewOutcome {
  const latitude = parseLatitude(input.latitudeText);
  if (latitude === null) return { kind: "invalidEntry", field: "latitude" };
  const longitude = parseLongitude(input.longitudeText);
  if (longitude === null) return { kind: "invalidEntry", field: "longitude" };
  const { candidate } = input;
  // The edition and frame come from the saved calibration because the reader cannot read them from the PDF.
  const document = { assetSha256: input.verifiedSha256, edition: candidate.edition, page: input.page, frame: candidate.frame };
  if (!calibrationBindingsEqual(document, candidate.calibration.binding)) return { kind: "documentMismatch" };
  const coordinate = { latitude, longitude };
  const point = candidate.calibration.pagePointFor(coordinate, document);
  return point === null ? { kind: "outsideCalibratedArea" } : { kind: "located", point, coordinate };
}
