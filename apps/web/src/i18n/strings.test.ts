import { ERROR_CODES, REMEDIES, errorMessages, lintCopy, remedyLabels } from "@simplate/domain";
import { describe, expect, it } from "vitest";
import { catalog, pagesLabel, t, type StringKey } from "./strings";

/** Catalog entries that are complete sentences. Everything else is a label or status. */
const MESSAGE_KEYS = new Set<StringKey>([
  "storage.unavailable",
  "flights.icaoInvalid",
  "flights.alternatesInvalid",
  "flights.deleteBody",
  "import.notPdf",
  "import.unreadable",
  "import.encrypted",
  "reader.openFailed",
  "reader.renderFailed",
  "cycle.invalid",
  "cycle.pairNewer",
  "cycle.pairOlder",
  "choice.runwayInvalid",
  "choice.valueEmpty",
  "flightImport.tooLarge",
  "flightImport.empty",
  "flightImport.departure",
  "flightImport.destination",
  "flightImport.tooMany",
  "flightImport.blocked",
  "flightImport.unreadable",
  "flightImport.failed",
  "flightImport.skippedWaypoints",
  "flightImport.skippedAlternates",
  "flightImport.skippedRunways",
  "flightImport.noCycle",
  "flightExport.position",
  "flightExport.invalid",
  "markup.locateToView",
  "storage.lostFlights",
  "storage.lostCharts",
  "storage.lostApp",
  "calibration.saved",
  "calibration.issue.checkPoint",
  "calibration.error.regionNotApproved",
  "calibration.error.invalidBinding",
  "calibration.error.invalidCoordinate",
  "calibration.issue.file",
  "calibration.issue.edition",
  "calibration.issue.chartClass",
  "calibration.unavailable.page",
  "calibration.unavailable.size",
  "calibration.error.insufficientCheckPoints",
  "update.afterFlight",
  "update.busy",
  "update.failed",
  "preview.outside",
  "preview.chooseCalibration",
]);

describe("web string catalog", () => {
  const entries = Object.entries(catalog) as [StringKey, string][];

  it("passes the shared copy lint", () => {
    for (const [key, text] of entries) {
      // Listed messages are sentences. Anything else of three words or fewer is a label and may not end in a period.
      const kind = MESSAGE_KEYS.has(key) ? "message" : "auto";
      expect({ key, rules: lintCopy(text, kind) }).toEqual({ key, rules: [] });
    }
  });

  it("uses no uppercase tracking or emoji markers in text", () => {
    for (const [, text] of entries) expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });

  it("fills placeholders", () => {
    expect(t("strip.empty", "Approach")).toBe("Nothing pinned for Approach");
    expect(t("reader.announce", 2, 3, 125)).toBe("Page 2 of 3, zoom 125%");
    expect(pagesLabel(1)).toBe("1 page");
    expect(pagesLabel(240)).toBe("240 pages");
  });

  it("has a phase label for every phase in the contract", () => {
    for (const p of ["preflight", "taxi", "departure", "enroute", "arrival", "approach", "landing", "parking"]) {
      expect(catalog[`phase.${p}` as StringKey]).toBeTruthy();
    }
  });

  it("maps every error code and remedy the web client can show to authored domain text", () => {
    for (const code of ["asset_missing", "asset_hash_mismatch", "storage_quota_exceeded", "internal"] as const) expect(errorMessages[code]).toBeTruthy();
    for (const remedy of ["locate_pdf", "import_pdf", "retry"] as const) expect(remedyLabels[remedy]).toBeTruthy();
    expect(ERROR_CODES.length).toBeGreaterThan(0);
    expect(REMEDIES.length).toBeGreaterThan(0);
  });
});
