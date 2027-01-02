/**
 * Read-only access to untrusted parsed data (JSON.parse output or converted XML).
 * Only own properties are read, so keys such as `__proto__` or `constructor` in a file cannot reach inherited values.
 */
import type { XmlElement } from "./xml";

export type Rec = Record<string, unknown>;

export function rec(v: unknown): Rec | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : undefined;
}

export function prop(v: unknown, key: string): unknown {
  const r = rec(v);
  return r && Object.hasOwn(r, key) ? r[key] : undefined;
}

/** An array as-is, a lone value as a one-item list, and nothing or an empty element as an empty list. */
export function list(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (v === undefined || v === null || v === "") return [];
  return [v];
}

/**
 * Converts an XML element to the shape JSON consumers expect: an element with children becomes an
 * object (a repeated child name becomes an array) and a leaf becomes its trimmed text.
 * Attributes and mixed text are dropped. Depth is already bounded by the XML parser.
 */
export function xmlToValue(el: XmlElement): unknown {
  if (el.children.length === 0) return el.text.trim();
  const out: Rec = Object.create(null) as Rec;
  for (const c of el.children) {
    const v = xmlToValue(c);
    const prev = out[c.name];
    if (prev === undefined) out[c.name] = v;
    else if (Array.isArray(prev)) prev.push(v);
    else out[c.name] = [prev, v];
  }
  return out;
}
