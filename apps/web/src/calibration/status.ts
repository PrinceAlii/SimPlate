import type { CalibrationInputs } from "./inputs";
import { validateInputs } from "./inputs";

/** What the reader says about the page on screen. Edition and status stay visible with the plate. */
export type PageCalibrationStatus =
  | { state: "none" }
  | { state: "valid"; edition: string }
  | { state: "needsReview"; edition: string }
  /** Saved in the old page frame and not yet converted. The points are not used until the page is calibrated again. */
  | { state: "recalibrate"; edition: string };

export function pageCalibrationStatus(records: readonly CalibrationInputs[], sha256: string, page: number): PageCalibrationStatus {
  const sha = sha256.toLowerCase();
  const matching = records
    .filter((r) => r.binding.assetSha256.toLowerCase() === sha && r.binding.page === page && (r.binding.frame ?? null) === null)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  const record = matching[0];
  if (!record) return { state: "none" };
  if (record.pageFrame !== "upright") return { state: "recalibrate", edition: record.binding.edition };
  return validateInputs(record).ok ? { state: "valid", edition: record.binding.edition } : { state: "needsReview", edition: record.binding.edition };
}
