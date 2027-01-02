import type { ImportIssue } from "@simplate/importers";
import { t } from "../i18n/strings";

/** Maps importer issue codes to authored text. The importers carry codes only. File content is never shown as a message. */
export function importErrorMessage(errors: readonly ImportIssue[]): string {
  const code = errors[0]?.code;
  switch (code) {
    case "input_too_large":
      return t("flightImport.tooLarge");
    case "input_empty":
      return t("flightImport.empty");
    case "departure_missing":
    case "departure_invalid":
      return t("flightImport.departure");
    case "destination_missing":
    case "destination_invalid":
      return t("flightImport.destination");
    case "too_many_waypoints":
    case "too_many_alternates":
      return t("flightImport.tooMany");
    case "xml_doctype_not_allowed":
    case "xml_entity_not_allowed":
    case "xml_limit_exceeded":
      return t("flightImport.blocked");
    case "input_not_text":
    case "json_invalid":
    case "xml_invalid":
    case "xml_invalid_character":
    case "format_unrecognised":
    case "not_simbrief_ofp":
    case "not_pln":
      return t("flightImport.unreadable");
    default:
      return t("flightImport.failed");
  }
}

/** A short sentence listing what the importer skipped. Undefined when nothing was skipped. */
export function importWarningMessage(warnings: readonly ImportIssue[]): string | undefined {
  const count = (code: ImportIssue["code"]) => warnings.filter((w) => w.code === code).length;
  const parts: string[] = [];
  if (count("waypoint_skipped") > 0) parts.push(t("flightImport.skippedWaypoints", count("waypoint_skipped")));
  if (count("alternate_skipped") > 0) parts.push(t("flightImport.skippedAlternates", count("alternate_skipped")));
  if (count("runway_skipped") > 0) parts.push(t("flightImport.skippedRunways", count("runway_skipped")));
  if (count("cycle_missing") > 0) parts.push(t("flightImport.noCycle"));
  return parts.length === 0 ? undefined : parts.join(" ");
}

export function exportErrorMessage(errors: readonly ImportIssue[]): string {
  const first = errors.find((e) => e.code === "export_position_missing");
  if (first !== undefined) return t("flightExport.position", first.detail ?? "");
  return t("flightExport.invalid");
}
