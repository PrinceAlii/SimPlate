import { describe, expect, it } from "vitest";
import {
  ERROR_CODES, REMEDIES, TELEMETRY_DISPLAY_STATES, catalogEntries, errorMessages, fixedTelemetryText,
  type LintRule, labelForRemedy, lintCopy, messageForCode, remedyLabels, staleTelemetryText, supportReferenceLabel,
  telemetryText,
} from "../src/index";
import {
  DERIVED_TELEMETRY_STATES, expectedCatalogKeys, kindOfKey, schemaErrorCodes, schemaRemedies,
  schemaTelemetryDisplayStates, schemaTelemetryWireStates,
} from "./contractDerived";

describe("message map covers the contract (R20.3)", () => {
  it("has a message for every errors.code in the schema and no extra", () => {
    expect([...ERROR_CODES].sort()).toEqual(schemaErrorCodes().sort());
    expect(Object.keys(errorMessages).sort()).toEqual(schemaErrorCodes().sort());
  });

  it("has a label for every errors.remedy in the schema except none, and no extra", () => {
    expect([...REMEDIES].sort()).toEqual(schemaRemedies().sort());
    expect(Object.keys(remedyLabels).sort()).toEqual(schemaRemedies().filter((r) => r !== "none").sort());
    expect(Object.keys(remedyLabels)).not.toContain("none");
  });

  it("covers every telemetry display state: the schema states plus derived stale and bridge_unreachable", () => {
    expect([...TELEMETRY_DISPLAY_STATES].sort()).toEqual(schemaTelemetryDisplayStates().sort());
    expect(schemaTelemetryDisplayStates().sort()).toEqual(["bridge_unreachable", "disconnected", "live", "paused", "stale"]);
    const fixed = Object.keys(fixedTelemetryText).sort();
    expect(fixed).toEqual(schemaTelemetryDisplayStates().filter((s) => s !== "stale").sort());
  });

  it("keeps derived states off the wire", () => {
    expect(schemaTelemetryWireStates().sort()).toEqual(["disconnected", "live", "paused"]);
    for (const derived of DERIVED_TELEMETRY_STATES) expect(schemaTelemetryWireStates()).not.toContain(derived);
  });

  it("holds exactly the keys derived from the schemas", () => {
    expect(Object.keys(catalogEntries()).sort()).toEqual(expectedCatalogKeys());
  });
});

describe("no fallback prints a server or raw code message", () => {
  it("maps an unknown code to the authored internal message", () => {
    for (const raw of ["brand_new_code", "Server said: disk on fire", "", "constructor", "__proto__", "toString"]) {
      expect(messageForCode(raw)).toBe(errorMessages.internal);
    }
  });

  it("gives the remedy none and an unknown remedy no label", () => {
    for (const raw of ["none", "brand_new_remedy", "", "constructor", "__proto__", "toString", "None"]) {
      expect(labelForRemedy(raw), raw).toBeNull();
    }
  });

  it("labels every other remedy with its own text", () => {
    for (const remedy of REMEDIES.filter((r) => r !== "none")) {
      expect(labelForRemedy(remedy)).toBe(remedyLabels[remedy]);
    }
  });

  it("never returns a code or remedy identifier as text", () => {
    for (const code of ERROR_CODES) expect(messageForCode(code)).not.toContain(code);
    for (const remedy of REMEDIES) expect(labelForRemedy(remedy) ?? "").not.toContain(remedy);
  });

  it("has no catalog string for the remedy none and no No action available text anywhere", () => {
    expect(Object.keys(catalogEntries())).not.toContain("error.remedy.none");
    for (const text of Object.values(catalogEntries())) expect(text.toLowerCase()).not.toContain("no action");
  });
});

describe("telemetry state text", () => {
  it("returns the fixed text for live, paused, disconnected and bridge_unreachable", () => {
    expect(telemetryText({ state: "live" })).toBe("Live");
    expect(telemetryText({ state: "paused" })).toBe("Simulator paused");
    expect(telemetryText({ state: "disconnected" })).toBe("Simulator disconnected");
    expect(telemetryText({ state: "bridge_unreachable" })).toBe("SimBridge is unreachable");
  });

  it("builds stale text from the measured age with correct singular and plural", () => {
    expect(telemetryText({ state: "stale", ageSeconds: 8 })).toBe("Aircraft position is 8 seconds old");
    expect(telemetryText({ state: "stale", ageSeconds: 1 })).toBe("Aircraft position is 1 second old");
    expect(telemetryText({ state: "stale", ageSeconds: 0 })).toBe("Aircraft position is 0 seconds old");
    expect(telemetryText({ state: "stale", ageSeconds: 2 })).toBe("Aircraft position is 2 seconds old");
    expect(telemetryText({ state: "stale", ageSeconds: 11 })).toBe("Aircraft position is 11 seconds old");
  });

  it("floors fractional ages and clamps negative ages to zero", () => {
    expect(telemetryText({ state: "stale", ageSeconds: 8.9 })).toBe("Aircraft position is 8 seconds old");
    expect(telemetryText({ state: "stale", ageSeconds: 1.5 })).toBe("Aircraft position is 1 second old");
    expect(telemetryText({ state: "stale", ageSeconds: -3 })).toBe("Aircraft position is 0 seconds old");
  });

  it("rejects a non-finite age instead of printing it", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => telemetryText({ state: "stale", ageSeconds: bad })).toThrow(RangeError);
    }
  });

  it("has no fixed stale string: the stale forms carry the age and the other states never say stale", () => {
    expect(staleTelemetryText.one).toContain("{0}");
    expect(staleTelemetryText.other).toContain("{0}");
    for (const text of Object.values(fixedTelemetryText)) expect(text.toLowerCase()).not.toContain("stale");
    expect(telemetryText({ state: "stale", ageSeconds: 5 }).toLowerCase()).not.toContain("stale");
  });

  it("keeps every display state distinct", () => {
    const texts = [
      telemetryText({ state: "live" }), telemetryText({ state: "paused" }),
      telemetryText({ state: "stale", ageSeconds: 3 }), telemetryText({ state: "disconnected" }),
      telemetryText({ state: "bridge_unreachable" }),
    ];
    expect(new Set(texts).size).toBe(5);
  });
});

describe("support reference", () => {
  it("formats the contract supportRef", () => {
    expect(supportReferenceLabel("AB12CD34")).toBe("Support reference AB12CD34");
  });
});

describe("catalog lint on the authored strings", () => {
  for (const [key, text] of Object.entries(catalogEntries())) {
    it(`${key} passes the copy lint`, () => {
      expect(lintCopy(text, kindOfKey(key)), text).toEqual([]);
    });
  }

  it("rendered stale text for several ages passes the lint", () => {
    for (const age of [0, 1, 2, 8, 10, 59]) {
      expect(lintCopy(telemetryText({ state: "stale", ageSeconds: age }), "label")).toEqual([]);
    }
  });

  it("has unique text for every code and every remedy", () => {
    expect(new Set(Object.values(errorMessages)).size).toBe(ERROR_CODES.length);
    expect(new Set(Object.values(remedyLabels)).size).toBe(REMEDIES.length - 1);
  });
});

describe("lint rules flag banned patterns", () => {
  const cases: Array<[string, string, string] | [string, string, string, "label" | "message" | "auto"]> = [
    ["empty", "", "empty"],
    ["whitespace only", "   ", "empty"],
    ["padded", " Try again", "padded"],
    ["exclamation", "Charts ready!", "exclamation"],
    ["full-width exclamation", "Charts ready\uFF01", "exclamation"],
    ["task id", "Task 1.5a done", "internal-id"],
    ["requirement id", "See R20.3 for details", "internal-id"],
    ["requirement id, plain", "Meets R5", "internal-id"],
    ["case id", "Covered by VC-UI-1", "internal-id"],
    ["decision id", "Per DR-0013", "internal-id"],
    ["work package id", "Part of WP4", "internal-id"],
    ["spec acronym", "Follows UIC", "internal-id"],
    ["AI-powered", "AI-powered procedure intelligence", "ai-claim"],
    ["AI powered, spaced", "AI powered matching", "ai-claim"],
    ["intelligence", "Procedure intelligence", "ai-claim"],
    ["smart", "Smart match", "ai-claim"],
    ["unlock", "Unlock your chart", "ai-claim"],
    ["seamless", "Seamless sync", "ai-claim"],
    ["trailing period, short label", "Locate PDF.", "trailing-period-label"],
    ["trailing period, label kind", "Aircraft position is 8 seconds old.", "trailing-period-label", "label"],
    ["filler", "Something went wrong", "filler-error"],
    ["degraded", "Connection degraded", "filler-error"],
    ["emoji", "Charts ready \u2705", "emoji"],
    ["emoji, supplementary plane", "Charts ready \uD83D\uDE80", "emoji"],
  ];
  for (const [name, text, rule, kind] of cases) {
    it(`flags ${name}`, () => {
      expect(lintCopy(text, kind ?? "auto")).toContain(rule as LintRule);
    });
  }

  it("does not flag a complete sentence that ends with a period", () => {
    expect(lintCopy("The simulator is paused.", "message")).toEqual([]);
    expect(lintCopy("Notes saved. Locate the original PDF to view them.")).toEqual([]);
  });

  it("does not flag normal aeronautical and measured text", () => {
    expect(lintCopy("ILS RWY 34L")).toEqual([]);
    expect(lintCopy("Aircraft position is 8 seconds old", "label")).toEqual([]);
    expect(lintCopy("Data from 1.5 seconds ago", "label")).toEqual([]);
  });
});
