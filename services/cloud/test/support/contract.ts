import errorsSchema from "../../../../contracts/schemas/errors.schema.json";
import commonSchema from "../../../../contracts/schemas/common.schema.json";

/**
 * Checks a value against contracts/schemas/errors.schema.json. Ajv generates
 * code at run time, which workerd forbids, so this reads the same schema file
 * and applies the keywords that schema uses: type, enum, pattern, required and
 * additionalProperties. A schema that starts using another keyword fails here.
 */
const SUPPORTED = new Set(["$schema", "$id", "title", "description", "type", "properties", "required", "additionalProperties"]);
const PROPERTY_KEYWORDS = new Set(["enum", "type", "pattern", "$ref"]);

export function errorContractViolations(value: unknown): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(errorsSchema)) if (!SUPPORTED.has(key)) problems.push(`unsupported schema keyword ${key}`);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [...problems, "not an object"];
  const record = value as Record<string, unknown>;
  const properties = errorsSchema.properties as Record<string, Record<string, unknown>>;
  for (const key of errorsSchema.required) if (!(key in record)) problems.push(`missing ${key}`);
  for (const [key, entry] of Object.entries(record)) {
    const rule = properties[key];
    if (rule === undefined) {
      if (errorsSchema.additionalProperties !== false) continue;
      problems.push(`unexpected ${key}`);
      continue;
    }
    for (const keyword of Object.keys(rule)) if (!PROPERTY_KEYWORDS.has(keyword)) problems.push(`unsupported keyword ${keyword}`);
    let pattern = rule.pattern as string | undefined;
    if (typeof rule.$ref === "string") {
      pattern = commonSchema.$defs.schemaVersion.pattern;
    }
    if (Array.isArray(rule.enum) && !rule.enum.includes(entry)) problems.push(`${key} not in enum`);
    if (rule.type === "string" && typeof entry !== "string") problems.push(`${key} not a string`);
    if (pattern !== undefined && !(typeof entry === "string" && new RegExp(pattern).test(entry))) problems.push(`${key} pattern`);
  }
  return problems;
}

export const errorSchemaCodes: readonly string[] = errorsSchema.properties.code.enum;
export const errorSchemaRemedies: readonly string[] = errorsSchema.properties.remedy.enum;
