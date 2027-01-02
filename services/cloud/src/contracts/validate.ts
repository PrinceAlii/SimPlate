import accountDelete from "../../../../contracts/schemas/account-delete.schema.json";
import accountLink from "../../../../contracts/schemas/account-link.schema.json";
import accountUnlink from "../../../../contracts/schemas/account-unlink.schema.json";
import account from "../../../../contracts/schemas/account.schema.json";
import annotation from "../../../../contracts/schemas/annotation.schema.json";
import authChallenge from "../../../../contracts/schemas/auth-challenge.schema.json";
import authEmailStart from "../../../../contracts/schemas/auth-email-start.schema.json";
import authSession from "../../../../contracts/schemas/auth-session.schema.json";
import authSignIn from "../../../../contracts/schemas/auth-sign-in.schema.json";
import common from "../../../../contracts/schemas/common.schema.json";
import flight from "../../../../contracts/schemas/flight.schema.json";
import syncChanges from "../../../../contracts/schemas/sync-changes.schema.json";
import syncExport from "../../../../contracts/schemas/sync-export.schema.json";
import syncFlightList from "../../../../contracts/schemas/sync-flight-list.schema.json";
import syncFlight from "../../../../contracts/schemas/sync-flight.schema.json";
import syncPlates from "../../../../contracts/schemas/sync-plates.schema.json";
import syncPushResult from "../../../../contracts/schemas/sync-push-result.schema.json";
import syncPush from "../../../../contracts/schemas/sync-push.schema.json";

/**
 * Validates a document against the contract schema files themselves. Ajv builds validators with generated code,
 * which workerd forbids, so this is a small interpreter for the keywords the schemas use, in the same way as the
 * Swift and C# consumers (DR-0013). The schema files stay the only description of each format. A parity test
 * checks every golden document against Ajv, and another refuses a schema file that uses any other keyword.
 *
 * Results carry no detail a client could show. `errors` names schema paths for tests and operators and is never
 * put in a response.
 */

const DOCUMENTS: Readonly<Record<string, unknown>> = {
  "account-delete.schema.json": accountDelete,
  "account-link.schema.json": accountLink,
  "account-unlink.schema.json": accountUnlink,
  "account.schema.json": account,
  "annotation.schema.json": annotation,
  "auth-challenge.schema.json": authChallenge,
  "auth-email-start.schema.json": authEmailStart,
  "auth-session.schema.json": authSession,
  "auth-sign-in.schema.json": authSignIn,
  "common.schema.json": common,
  "flight.schema.json": flight,
  "sync-changes.schema.json": syncChanges,
  "sync-export.schema.json": syncExport,
  "sync-flight-list.schema.json": syncFlightList,
  "sync-flight.schema.json": syncFlight,
  "sync-plates.schema.json": syncPlates,
  "sync-push-result.schema.json": syncPushResult,
  "sync-push.schema.json": syncPush,
};

export type ContractName =
  | "account-delete" | "account-link" | "account-unlink" | "account" | "auth-challenge" | "auth-email-start" | "auth-session"
  | "auth-sign-in" | "sync-changes" | "sync-export" | "sync-flight-list" | "sync-flight" | "sync-plates"
  | "sync-push-result" | "sync-push";

export const SUPPORTED_MAJOR = 1;

export type Verdict =
  | { ok: true }
  | { ok: false; code: "unsupported_schema_version" | "invalid_document"; errors: string[] };

/** Every keyword the interpreter understands. A schema file that uses another one fails `unsupportedKeywords`. */
export const ANNOTATION_KEYWORDS: ReadonlySet<string> = new Set(["$schema", "$id", "$comment", "title", "description", "default", "$defs"]);
export const ASSERTION_KEYWORDS: ReadonlySet<string> = new Set([
  "$ref", "type", "enum", "const", "required", "properties", "additionalProperties", "minimum", "maximum",
  "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern", "format", "items", "prefixItems",
  "minItems", "maxItems", "allOf", "oneOf", "if", "then",
]);

type Json = unknown;
type Schema = boolean | { [keyword: string]: Json };
interface Scope {
  file: string;
  root: unknown;
}

const patterns = new Map<string, RegExp>();

function regex(source: string): RegExp {
  let re = patterns.get(source);
  if (re === undefined) {
    re = new RegExp(source, "u");
    patterns.set(source, re);
  }
  return re;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolve(ref: string, scope: Scope): { schema: Schema; scope: Scope } {
  const hash = ref.indexOf("#");
  const file = hash === -1 ? ref : ref.slice(0, hash);
  const pointer = hash === -1 ? "" : ref.slice(hash + 1);
  let next = scope;
  if (file !== "") {
    const root = DOCUMENTS[file];
    if (root === undefined) throw new Error(`unresolved schema reference ${ref}`);
    next = { file, root };
  }
  let node: unknown = next.root;
  if (pointer !== "") {
    for (const raw of pointer.slice(1).split("/")) {
      const key = decodeURIComponent(raw).replaceAll("~1", "/").replaceAll("~0", "~");
      if (!isObject(node) || !Object.hasOwn(node, key)) throw new Error(`unresolved schema reference ${ref}`);
      node = node[key];
    }
  }
  return { schema: node as Schema, scope: next };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function typeMatches(type: string, value: unknown): boolean {
  switch (type) {
    case "object": return isObject(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: throw new Error(`unsupported type ${type}`);
  }
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|z|[+-](\d{2}):(\d{2}))$/;

function validDate(text: string): boolean {
  const m = DATE.exec(text);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day <= days;
}

function validDateTime(text: string): boolean {
  const split = /[Tt]/.exec(text);
  if (split === null) return false;
  const time = TIME.exec(text.slice(split.index + 1));
  if (time === null || !validDate(text.slice(0, split.index))) return false;
  if (Number(time[1]) > 23 || Number(time[2]) > 59 || Number(time[3]) > 59) return false;
  return time[6] === undefined || (Number(time[6]) <= 23 && Number(time[7]) <= 59);
}

function codePoints(text: string): number {
  return [...text].length;
}

function check(schema: Schema, value: unknown, scope: Scope, path: string, errors: string[]): boolean {
  if (schema === true) return true;
  if (schema === false) {
    errors.push(`${path || "/"} is not allowed`);
    return false;
  }
  let ok = true;
  const fail = (message: string): void => {
    ok = false;
    if (errors.length < 20) errors.push(`${path || "/"} ${message}`);
  };

  for (const keyword of Object.keys(schema)) {
    if (!ANNOTATION_KEYWORDS.has(keyword) && !ASSERTION_KEYWORDS.has(keyword)) throw new Error(`unsupported keyword ${keyword}`);
  }

  const ref = schema["$ref"];
  if (typeof ref === "string") {
    const target = resolve(ref, scope);
    if (!check(target.schema, value, target.scope, path, errors)) ok = false;
  }

  const type = schema["type"];
  if (type !== undefined) {
    const types = Array.isArray(type) ? (type as string[]) : [type as string];
    if (!types.some((t) => typeMatches(t, value))) fail("has the wrong type");
  }
  if (Object.hasOwn(schema, "enum") && !(schema["enum"] as unknown[]).some((e) => deepEqual(e, value))) fail("is not an allowed value");
  if (Object.hasOwn(schema, "const") && !deepEqual(schema["const"], value)) fail("is not the required value");

  if (typeof value === "number") {
    const minimum = schema["minimum"];
    const maximum = schema["maximum"];
    const exclusiveMinimum = schema["exclusiveMinimum"];
    const exclusiveMaximum = schema["exclusiveMaximum"];
    if (typeof minimum === "number" && value < minimum) fail("is below the minimum");
    if (typeof maximum === "number" && value > maximum) fail("is above the maximum");
    if (typeof exclusiveMinimum === "number" && value <= exclusiveMinimum) fail("is not above the exclusive minimum");
    if (typeof exclusiveMaximum === "number" && value >= exclusiveMaximum) fail("is not below the exclusive maximum");
  }

  if (typeof value === "string") {
    const minLength = schema["minLength"];
    const maxLength = schema["maxLength"];
    if (typeof minLength === "number" || typeof maxLength === "number") {
      const length = codePoints(value);
      if (typeof minLength === "number" && length < minLength) fail("is too short");
      if (typeof maxLength === "number" && length > maxLength) fail("is too long");
    }
    const pattern = schema["pattern"];
    if (typeof pattern === "string" && !regex(pattern).test(value)) fail("does not match the pattern");
    const format = schema["format"];
    if (format === "date" && !validDate(value)) fail("is not a date");
    else if (format === "date-time" && !validDateTime(value)) fail("is not a date and time");
    else if (format !== undefined && format !== "date" && format !== "date-time") throw new Error(`unsupported format ${JSON.stringify(format)}`);
  }

  if (isObject(value)) {
    const required = schema["required"];
    if (Array.isArray(required)) {
      for (const key of required as string[]) if (!Object.hasOwn(value, key)) fail(`is missing ${key}`);
    }
    const properties = isObject(schema["properties"]) ? schema["properties"] : {};
    for (const [key, sub] of Object.entries(properties)) {
      if (Object.hasOwn(value, key) && !check(sub as Schema, value[key], scope, `${path}/${key}`, errors)) ok = false;
    }
    const additional = schema["additionalProperties"];
    if (additional !== undefined) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(properties, key)) continue;
        if (!check(additional as Schema, value[key], scope, `${path}/${key}`, errors)) ok = false;
      }
    }
  }

  if (Array.isArray(value)) {
    const minItems = schema["minItems"];
    const maxItems = schema["maxItems"];
    if (typeof minItems === "number" && value.length < minItems) fail("has too few items");
    if (typeof maxItems === "number" && value.length > maxItems) fail("has too many items");
    const prefix = Array.isArray(schema["prefixItems"]) ? (schema["prefixItems"] as Schema[]) : [];
    prefix.forEach((sub, index) => {
      if (index < value.length && !check(sub, value[index], scope, `${path}/${index}`, errors)) ok = false;
    });
    const items = schema["items"];
    if (items !== undefined) {
      for (let index = prefix.length; index < value.length; index++) {
        if (!check(items as Schema, value[index], scope, `${path}/${index}`, errors)) ok = false;
      }
    }
  }

  const allOf = schema["allOf"];
  if (Array.isArray(allOf)) {
    for (const sub of allOf as Schema[]) if (!check(sub, value, scope, path, errors)) ok = false;
  }
  const oneOf = schema["oneOf"];
  if (Array.isArray(oneOf)) {
    let matches = 0;
    for (const sub of oneOf as Schema[]) if (check(sub, value, scope, path, [])) matches++;
    if (matches !== 1) fail("does not match exactly one alternative");
  }
  if (Object.hasOwn(schema, "if") && check(schema["if"] as Schema, value, scope, path, [])) {
    if (Object.hasOwn(schema, "then") && !check(schema["then"] as Schema, value, scope, path, errors)) ok = false;
  }
  return ok;
}

function majorOf(document: unknown): number | undefined {
  if (!isObject(document)) return undefined;
  const version = document["schemaVersion"];
  if (typeof version !== "string") return undefined;
  const m = /^(\d+)\.\d+$/.exec(version);
  return m === null ? undefined : Number(m[1]);
}

/** An unknown major version is reported before any structural check, as in every consumer of the contracts. */
export function validateContract(name: ContractName, document: unknown): Verdict {
  const major = majorOf(document);
  if (major !== undefined && major !== SUPPORTED_MAJOR) {
    return { ok: false, code: "unsupported_schema_version", errors: [`major ${major}`] };
  }
  const file = `${name}.schema.json`;
  const root = DOCUMENTS[file];
  if (root === undefined) throw new Error(`schema not loaded: ${name}`);
  const errors: string[] = [];
  return check(root as Schema, document, { file, root }, "", errors) ? { ok: true } : { ok: false, code: "invalid_document", errors };
}

/** Validates against a definition inside a schema file, for example `sync-push.schema.json#/$defs/change`. */
export function validateDefinition(ref: string, document: unknown): Verdict {
  const errors: string[] = [];
  const target = resolve(ref, { file: "", root: {} });
  return check(target.schema, document, target.scope, "", errors) ? { ok: true } : { ok: false, code: "invalid_document", errors };
}

/** Keywords in a loaded schema file that the interpreter does not understand. Empty when the file is supported. */
export function unsupportedKeywords(file: string): string[] {
  const root = DOCUMENTS[file];
  if (root === undefined) throw new Error(`schema not loaded: ${file}`);
  const found = new Set<string>();
  const walk = (node: unknown): void => {
    if (!isObject(node)) return;
    for (const [key, child] of Object.entries(node)) {
      if (!ANNOTATION_KEYWORDS.has(key) && !ASSERTION_KEYWORDS.has(key)) found.add(key);
      if (key === "properties" || key === "$defs") {
        if (isObject(child)) Object.values(child).forEach(walk);
      } else if (["allOf", "oneOf", "prefixItems"].includes(key)) {
        if (Array.isArray(child)) child.forEach(walk);
      } else if (["items", "additionalProperties", "if", "then"].includes(key)) {
        walk(child);
      }
    }
  };
  walk(root);
  return [...found].sort();
}

export const loadedSchemaFiles: readonly string[] = Object.keys(DOCUMENTS);
