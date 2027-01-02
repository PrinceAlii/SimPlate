import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020, { type SchemaObject } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const SUPPORTED_MAJOR = 1;

export const SCHEMA_NAMES = [
  "telemetry", "pairing", "catalog", "rights", "flight",
  "annotation", "manifest", "calibration", "errors",
  "pair-redeem", "pair-ticket", "pair-collect", "pair-credential",
  "telemetry-control", "folder-list", "folder-entries",
  "provider-weather", "provider-network",
  "auth-email-start", "auth-challenge", "auth-sign-in", "auth-session", "account", "account-link", "account-unlink", "account-delete",
  "sync-push", "sync-push-result", "sync-changes", "sync-flight", "sync-flight-list", "sync-plates", "sync-export",
] as const;
export type SchemaName = (typeof SCHEMA_NAMES)[number];

export type ErrorCode = "unsupported_schema_version" | "invalid_document";
export type Result =
  | { ok: true }
  | { ok: false; code: ErrorCode; errors: string[] };

const here = dirname(fileURLToPath(import.meta.url));
export const CONTRACTS_DIR = join(here, "..", "..", "..", "contracts");

function build() {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
  addFormats(ajv);
  const dir = join(CONTRACTS_DIR, "schemas");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".schema.json"))) {
    ajv.addSchema(JSON.parse(readFileSync(join(dir, f), "utf8")) as SchemaObject);
  }
  return ajv;
}

const ajv = build();

function majorOf(doc: unknown): number | undefined {
  if (typeof doc !== "object" || doc === null) return undefined;
  const v = (doc as Record<string, unknown>)["schemaVersion"];
  if (typeof v !== "string") return undefined;
  const m = /^(\d+)\.\d+$/.exec(v);
  return m ? Number(m[1]) : undefined;
}

/** Validates a document. An unknown major version is reported before any structural check. */
export function validate(name: SchemaName, doc: unknown): Result {
  const major = majorOf(doc);
  if (major !== undefined && major !== SUPPORTED_MAJOR) {
    return { ok: false, code: "unsupported_schema_version", errors: [`major ${major}`] };
  }
  const fn = ajv.getSchema(`https://simplate.app/contracts/${name}.schema.json`);
  if (!fn) throw new Error(`schema not loaded: ${name}`);
  if (fn(doc)) return { ok: true };
  return {
    ok: false,
    code: "invalid_document",
    errors: (fn.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? ""}`.trim()),
  };
}

export * from "./sync";
