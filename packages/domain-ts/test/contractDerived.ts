import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(here, "..", "..", "..");
/** SIMPLATE_CONTRACTS_DIR overrides the location, as in the Swift and C# suites. */
export const CONTRACTS_DIR = process.env["SIMPLATE_CONTRACTS_DIR"] ?? join(REPO_ROOT, "contracts");

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Narrows a parsed JSON value to an object, or throws naming where it was expected. */
export function requireRecord(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${where} is not an object`);
  return value;
}

function readSchema(name: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(CONTRACTS_DIR, "schemas", `${name}.schema.json`), "utf8"));
  return requireRecord(parsed, `${name}.schema.json`);
}

/** The string enum of `properties.<property>.enum` in a schema. */
function schemaEnum(schemaName: string, property: string): string[] {
  const where = `${schemaName}.${property}`;
  const properties = requireRecord(readSchema(schemaName)["properties"], `${schemaName}.properties`);
  const values = requireRecord(properties[property], where)["enum"];
  if (!Array.isArray(values) || values.length === 0) throw new Error(`${where} is not a non-empty string enum`);
  return values.map((v: unknown) => {
    if (typeof v !== "string") throw new Error(`${where} is not a non-empty string enum`);
    return v;
  });
}

/** Values of `code` in errors.schema.json. */
export const schemaErrorCodes = (): string[] => schemaEnum("errors", "code");

/** Values of `remedy` in errors.schema.json. */
export const schemaRemedies = (): string[] => schemaEnum("errors", "remedy");

/** Display states that clients derive and the wire never carries. */
export const DERIVED_TELEMETRY_STATES = ["stale", "bridge_unreachable"] as const;

/** Wire states in telemetry.schema.json. None of them may be a client-derived state. */
export const schemaTelemetryWireStates = (): string[] => {
  const wire = schemaEnum("telemetry", "state");
  for (const derived of DERIVED_TELEMETRY_STATES) {
    if (wire.includes(derived)) throw new Error(`telemetry.state must not carry ${derived}`);
  }
  return wire;
};

/** Wire states plus the derived `stale` and `bridge_unreachable`. */
export const schemaTelemetryDisplayStates = (): string[] => [...schemaTelemetryWireStates(), ...DERIVED_TELEMETRY_STATES];

/** The exact key set every client catalog must hold, derived from the schemas. */
export function expectedCatalogKeys(): string[] {
  const keys = [
    ...schemaErrorCodes().map((c) => `error.code.${c}`),
    // The remedy `none` has no label, so it has no catalog key.
    ...schemaRemedies().filter((r) => r !== "none").map((r) => `error.remedy.${r}`),
    "error.supportRef",
  ];
  for (const state of schemaTelemetryDisplayStates()) {
    if (state === "stale") keys.push("telemetry.state.stale.one", "telemetry.state.stale.other");
    else keys.push(`telemetry.state.${state}`);
  }
  return keys.sort();
}

/** Copy kind for the lint. Remedies and telemetry states are labels. Error codes are sentences. */
export function kindOfKey(key: string): "label" | "message" {
  return key.startsWith("error.code.") ? "message" : "label";
}
