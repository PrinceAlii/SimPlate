import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { catalogEntries, lintCopy } from "../src/index";
import { REPO_ROOT, expectedCatalogKeys, isRecord, kindOfKey, requireRecord } from "./contractDerived";

const IOS_CATALOG = join(REPO_ROOT, "apps/ios/SimPlateCore/Sources/SimPlateCore/Resources/Localizable.xcstrings");
const WINDOWS_CATALOG = join(REPO_ROOT, "apps/simbridge/src/SimPlate.Messages/Resources/Messages.resx");

/** iOS placeholders (%lld, %@) and .NET/TS placeholders ({0}) compare as the same argument. */
const normalize = (text: string) => text.replace(/%lld|%@/g, "{0}");

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match: string, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match: string, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&amp;/g, "&");
}

function stringUnitValue(unit: unknown, where: string): string {
  const value = requireRecord(unit, where)["value"];
  if (typeof value !== "string") throw new Error(`${where} has no string value`);
  return normalize(value);
}

/** Flat key to text from Localizable.xcstrings. Plural variations flatten to `<key>.<category>`. */
export function readXcstrings(json: string): Record<string, string> {
  const parsed: unknown = JSON.parse(json);
  const strings = requireRecord(requireRecord(parsed, "xcstrings")["strings"], "xcstrings.strings");
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(strings)) {
    const localizations = requireRecord(requireRecord(entry, key)["localizations"], `${key}.localizations`);
    const en = requireRecord(localizations["en"], `${key}.en`);
    const variations = en["variations"];
    if (en["stringUnit"] !== undefined) {
      out[key] = stringUnitValue(en["stringUnit"], `${key}.stringUnit`);
    } else if (isRecord(variations) && isRecord(variations["plural"])) {
      for (const [category, form] of Object.entries(variations["plural"])) {
        out[`${key}.${category}`] = stringUnitValue(requireRecord(form, `${key}.${category}`)["stringUnit"], `${key}.${category}`);
      }
    } else throw new Error(`${key} has no English text`);
  }
  return out;
}

/** Flat key to text from Messages.resx. A duplicate key throws. */
export function readResx(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /<data\s+name="([^"]+)"[^>]*>\s*<value>([\s\S]*?)<\/value>\s*<\/data>/g;
  for (const m of xml.matchAll(re)) {
    const key = decodeXml(m[1]);
    if (key in out) throw new Error(`duplicate resx key ${key}`);
    out[key] = decodeXml(m[2]);
  }
  return out;
}

export function diffCatalogs(reference: Record<string, string>, other: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(reference)) {
    if (!(key in other)) problems.push(`missing key ${key}`);
    else if (other[key] !== reference[key]) problems.push(`text differs for ${key}: "${other[key]}" vs "${reference[key]}"`);
  }
  for (const key of Object.keys(other)) if (!(key in reference)) problems.push(`extra key ${key}`);
  return problems;
}

const web = catalogEntries();
const ios = readXcstrings(readFileSync(IOS_CATALOG, "utf8"));
const windows = readResx(readFileSync(WINDOWS_CATALOG, "utf8"));

describe("web, iOS and Windows catalogs carry the same English text (R20.3)", () => {
  it("web map holds exactly the schema-derived keys", () => {
    expect(Object.keys(web).sort()).toEqual(expectedCatalogKeys());
  });

  it("iOS catalog matches the web map in keys and text", () => {
    expect(diffCatalogs(web, ios)).toEqual([]);
  });

  it("Windows resx matches the web map in keys and text", () => {
    expect(diffCatalogs(web, windows)).toEqual([]);
  });

  it("no stack has a string for the remedy none, and the changed telemetry text is identical everywhere", () => {
    for (const [stack, catalog] of Object.entries({ web, ios, windows })) {
      expect(Object.keys(catalog), stack).not.toContain("error.remedy.none");
      expect(Object.values(catalog), stack).not.toContain("No action available");
      expect(catalog["telemetry.state.disconnected"], stack).toBe("Simulator disconnected");
      expect(catalog["telemetry.state.bridge_unreachable"], stack).toBe("SimBridge is unreachable");
    }
  });

  it("every stack's text passes the copy lint", () => {
    for (const [stack, catalog] of Object.entries({ web, ios, windows })) {
      for (const [key, text] of Object.entries(catalog)) {
        expect(lintCopy(text, kindOfKey(key)), `${stack} ${key}: ${text}`).toEqual([]);
      }
    }
  });
});

describe("the cross-stack check detects drift", () => {
  it("reports a missing key, an extra key and changed text", () => {
    const changed: Record<string, string> = { ...web, "error.code.internal": "Changed text" };
    delete changed["error.remedy.retry"];
    changed["error.code.made_up"] = "Made up";
    expect(diffCatalogs(web, changed)).toEqual([
      expect.stringContaining("text differs for error.code.internal"),
      "missing key error.remedy.retry",
      "extra key error.code.made_up",
    ]);
  });

  it("reads resx entities and xcstrings plurals", () => {
    expect(readResx(`<data name="a" xml:space="preserve"><value>A &amp; B &lt;c&gt;</value></data>`)).toEqual({ a: "A & B <c>" });
    expect(readResx(`<data name="a"><value>x</value></data><data name="b"><value>y</value></data>`)).toEqual({ a: "x", b: "y" });
    expect(() => readResx(`<data name="a"><value>x</value></data><data name="a"><value>y</value></data>`)).toThrow();
    const json = JSON.stringify({ strings: { k: { localizations: { en: { variations: { plural: {
      one: { stringUnit: { value: "%lld second" } }, other: { stringUnit: { value: "%lld seconds" } } } } } } } } });
    expect(readXcstrings(json)).toEqual({ "k.one": "{0} second", "k.other": "{0} seconds" });
  });
});
