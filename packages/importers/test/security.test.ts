import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { IMPORT_LIMITS, importPln, importSimbriefJson, importSimbriefXml } from "../src/index";
import { parseXml } from "../src/xml";
import { ctx, errorCodes } from "./helpers";

const OFP_HEAD = "<OFP><origin><icao_code>YSSY</icao_code></origin><destination><icao_code>YMML</icao_code></destination>";

describe("untrusted XML", () => {
  it("rejects a DOCTYPE with an internal entity before anything expands", () => {
    const x = `<?xml version="1.0"?><!DOCTYPE OFP [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]>${OFP_HEAD}<x>&b;</x></OFP>`;
    expect(errorCodes(importSimbriefXml(x, ctx))).toEqual(["xml_doctype_not_allowed"]);
    expect(errorCodes(importPln(x, ctx))).toEqual(["xml_doctype_not_allowed"]);
  });

  it("rejects an external entity declaration and a lone ENTITY or ELEMENT declaration", () => {
    expect(errorCodes(importSimbriefXml('<!DOCTYPE a SYSTEM "file:///etc/passwd"><OFP/>', ctx))).toEqual(["xml_doctype_not_allowed"]);
    expect(errorCodes(importSimbriefXml("<OFP><!ENTITY a 'b'></OFP>", ctx))).toEqual(["xml_doctype_not_allowed"]);
    expect(errorCodes(importSimbriefXml("<!doctype OFP><OFP/>", ctx))).toEqual(["xml_doctype_not_allowed"]);
  });

  it("rejects references to entities that are not predefined", () => {
    expect(errorCodes(importSimbriefXml(`${OFP_HEAD}<x>&xxe;</x></OFP>`, ctx))).toEqual(["xml_entity_not_allowed"]);
    expect(errorCodes(importSimbriefXml(`${OFP_HEAD}<x>&#0;</x></OFP>`, ctx))).toEqual(["xml_invalid_character"]);
    expect(errorCodes(importSimbriefXml(`${OFP_HEAD}<x>&#x110000;</x></OFP>`, ctx))).toEqual(["xml_invalid_character"]);
    expect(errorCodes(importSimbriefXml(`${OFP_HEAD}<x>a & b</x></OFP>`, ctx))).toEqual(["xml_invalid"]);
  });

  it("expands only the predefined entities and numeric references, once", () => {
    const r = parseXml('<a t="&quot;q&quot; &#65;&#x42;">&lt;&amp;lt;&gt;&apos;</a>');
    expect(r.ok && r.root.attrs.get("t")).toBe('"q" AB');
    expect(r.ok && r.root.text).toBe("<&lt;>'");
  });

  it("reads CDATA and skips comments and processing instructions", () => {
    const r = parseXml("<?xml version='1.0'?><!-- c --><a><?pi x?><![CDATA[<raw>&]]><!-- d --></a><!-- e -->");
    expect(r.ok && r.root.text).toBe("<raw>&");
  });

  it("caps nesting depth without overflowing the stack", () => {
    const deep = "<a>".repeat(200_000) + "</a>".repeat(200_000);
    expect(parseXml(deep)).toMatchObject({ ok: false, code: "xml_limit_exceeded" });
    const ok = "<a>".repeat(IMPORT_LIMITS.xml.maxDepth) + "</a>".repeat(IMPORT_LIMITS.xml.maxDepth);
    expect(parseXml(ok).ok).toBe(true);
    expect(parseXml("<a>".repeat(IMPORT_LIMITS.xml.maxDepth + 1) + "</a>".repeat(IMPORT_LIMITS.xml.maxDepth + 1)).ok).toBe(false);
  });

  it("caps element count, attributes and name length", () => {
    expect(parseXml(`<a>${"<b/>".repeat(IMPORT_LIMITS.xml.maxElements + 1)}</a>`)).toMatchObject({ ok: false, code: "xml_limit_exceeded" });
    const attrs = Array.from({ length: IMPORT_LIMITS.xml.maxAttributesPerElement + 1 }, (_, i) => `a${i}="1"`).join(" ");
    expect(parseXml(`<a ${attrs}/>`)).toMatchObject({ ok: false, code: "xml_limit_exceeded" });
    expect(parseXml(`<${"n".repeat(IMPORT_LIMITS.xml.maxNameChars + 1)}/>`)).toMatchObject({ ok: false, code: "xml_limit_exceeded" });
  });

  it("rejects malformed documents", () => {
    for (const bad of [
      "", "   ", "text", "<a>", "<a></b>", "<a/><b/>", "<a/>trailing", "<a b=1/>", "<a b='x' b='y'/>", "<a b='<'/>",
      "<a><!-- open", "<a><![CDATA[ open", "<a b='x'c='y'/>", "<1a/>", "</a>", "<a",
    ]) expect(parseXml(bad).ok, JSON.stringify(bad)).toBe(false);
  });

  it("rejects control characters", () => {
    expect(parseXml("<a>\u0001</a>")).toMatchObject({ ok: false, code: "xml_invalid_character" });
  });

  it("parses a large flat document in linear time", () => {
    const body = "<b>x</b>".repeat(50_000);
    const t = Date.now();
    expect(parseXml(`<a>${body}</a>`).ok).toBe(true);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("size limits", () => {
  it("rejects input over the limit before parsing", () => {
    const big = " ".repeat(IMPORT_LIMITS.maxInputChars + 1);
    expect(errorCodes(importSimbriefJson(big, ctx))).toEqual(["input_too_large"]);
    expect(errorCodes(importSimbriefXml(big, ctx))).toEqual(["input_too_large"]);
    expect(errorCodes(importPln(big, ctx))).toEqual(["input_too_large"]);
  });

  it("rejects non-text input", () => {
    expect(errorCodes(importSimbriefJson(new Uint8Array(4) as unknown as string, ctx))).toEqual(["input_not_text"]);
  });

  it("rejects routes with too many waypoints", () => {
    const fix = Array.from({ length: IMPORT_LIMITS.maxWaypoints + 1 }, (_, i) => ({ ident: `W${i}`, pos_lat: "0", pos_long: "0" }));
    const doc = JSON.stringify({ origin: { icao_code: "YSSY" }, destination: { icao_code: "YMML" }, navlog: { fix } });
    expect(errorCodes(importSimbriefJson(doc, ctx))).toEqual(["too_many_waypoints"]);
  });

  it("handles deeply nested JSON without throwing", () => {
    const deep = "[".repeat(1_000_000) + "]".repeat(1_000_000);
    const r = importSimbriefJson(deep, ctx);
    expect(r.ok).toBe(false);
  });

  it("truncates long labels", () => {
    const ident = "A".repeat(500);
    const doc = JSON.stringify({ origin: { icao_code: "YSSY" }, destination: { icao_code: "YMML" },
      navlog: { fix: [{ ident, pos_lat: "0", pos_long: "0" }] } });
    const r = importSimbriefJson(doc, ctx);
    expect(r.ok && r.flight.route.waypoints?.[0]?.ident.length).toBe(IMPORT_LIMITS.maxLabelChars);
  });
});

describe("purity and browser safety", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = readdirSync(src).filter((f) => f.endsWith(".ts"));

  it("imports nothing outside the package and no Node module", () => {
    for (const f of files) {
      const text = readFileSync(join(src, f), "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        expect(m[1], `${f} imports ${m[1]}`).toMatch(/^\.\//);
      }
    }
  });

  it("uses no network, clock, randomness, timers or global state", () => {
    const banned = /\b(?:fetch\s*\(|XMLHttpRequest|WebSocket|Date\.now|new Date\(|Math\.random|crypto\.|setTimeout|setInterval|process\.|localStorage|document\.|window\.|require\()/;
    for (const f of files) {
      const text = readFileSync(join(src, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(text, f).not.toMatch(banned);
    }
  });
});
