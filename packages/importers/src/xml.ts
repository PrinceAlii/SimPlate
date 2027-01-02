/**
 * Minimal XML reader for untrusted input (SimBrief OFP, MSFS PLN).
 *
 * It reads elements, attributes, text, CDATA and comments, and nothing else:
 * - Any DOCTYPE or other `<!` declaration is rejected, so no entity or DTD is ever defined or
 *   fetched. Only the five predefined entities and numeric character references expand, and each
 *   expands to a single character. There is no recursive expansion to bound.
 * - Depth, element count, attribute count and name length are capped.
 * - Parsing is iterative, so deep nesting cannot overflow the call stack.
 * - Processing instructions are skipped. Namespaces are not resolved: a prefix stays part of the name.
 */
import { IMPORT_LIMITS } from "./limits";

export interface XmlElement {
  readonly name: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: XmlElement[];
  /** Character data directly inside this element, concatenated. */
  text: string;
}

export type XmlErrorCode =
  | "xml_invalid"
  | "xml_doctype_not_allowed"
  | "xml_entity_not_allowed"
  | "xml_limit_exceeded"
  | "xml_invalid_character";

export type XmlParseResult =
  | { ok: true; root: XmlElement }
  | { ok: false; code: XmlErrorCode; offset: number };

// eslint-disable-next-line no-control-regex
const INVALID_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const NAME = /[A-Za-z_][A-Za-z0-9_.:-]*/y;
const WS = /[ \t\r\n]*/y;
const PREDEFINED: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

class Fail extends Error {
  constructor(readonly code: XmlErrorCode, readonly offset: number) {
    super(code);
  }
}

function isXmlChar(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

/** Expands predefined entities and numeric references. Any other `&name;` is rejected. */
function decode(raw: string, offset: number): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{0,31});|&/g, (m, body: string | undefined) => {
    if (body === undefined) throw new Fail("xml_invalid", offset);
    if (body.startsWith("#")) {
      const cp = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!isXmlChar(cp)) throw new Fail("xml_invalid_character", offset);
      return String.fromCodePoint(cp);
    }
    const v = Object.hasOwn(PREDEFINED, body) ? PREDEFINED[body] : undefined;
    if (v === undefined) throw new Fail("xml_entity_not_allowed", offset);
    return v;
  });
}

export function parseXml(input: string): XmlParseResult {
  try {
    return { ok: true, root: parse(input) };
  } catch (e) {
    if (e instanceof Fail) return { ok: false, code: e.code, offset: e.offset };
    throw e;
  }
}

function parse(input: string): XmlElement {
  const lim = IMPORT_LIMITS.xml;
  if (input.length > IMPORT_LIMITS.maxInputChars) throw new Fail("xml_limit_exceeded", 0);
  if (INVALID_CHARS.test(input)) throw new Fail("xml_invalid_character", 0);

  let pos = input.charCodeAt(0) === 0xfeff ? 1 : 0;
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let elementCount = 0;

  const skipWs = (): void => {
    WS.lastIndex = pos;
    WS.exec(input);
    pos = WS.lastIndex;
  };
  const readName = (): string => {
    NAME.lastIndex = pos;
    const m = NAME.exec(input);
    if (!m) throw new Fail("xml_invalid", pos);
    if (m[0].length > lim.maxNameChars) throw new Fail("xml_limit_exceeded", pos);
    pos += m[0].length;
    return m[0];
  };
  const appendText = (s: string, at: number): void => {
    const top = stack[stack.length - 1];
    if (top) top.text += s;
    else if (s.trim() !== "") throw new Fail("xml_invalid", at);
  };

  // Optional XML declaration, only at the very start.
  if (input.startsWith("<?xml", pos) && /[ \t\r\n?]/.test(input.charAt(pos + 5))) {
    const end = input.indexOf("?>", pos);
    if (end < 0) throw new Fail("xml_invalid", pos);
    pos = end + 2;
  }

  while (pos < input.length) {
    const lt = input.indexOf("<", pos);
    if (lt < 0) {
      appendText(decode(input.slice(pos), pos), pos);
      break;
    }
    if (lt > pos) appendText(decode(input.slice(pos, lt), pos), pos);
    pos = lt;

    if (input.startsWith("<!--", pos)) {
      const end = input.indexOf("-->", pos + 4);
      if (end < 0) throw new Fail("xml_invalid", pos);
      pos = end + 3;
    } else if (input.startsWith("<![CDATA[", pos)) {
      const end = input.indexOf("]]>", pos + 9);
      if (end < 0 || stack.length === 0) throw new Fail("xml_invalid", pos);
      appendText(input.slice(pos + 9, end), pos);
      pos = end + 3;
    } else if (input.startsWith("<!", pos)) {
      throw new Fail("xml_doctype_not_allowed", pos);
    } else if (input.startsWith("<?", pos)) {
      const end = input.indexOf("?>", pos + 2);
      if (end < 0) throw new Fail("xml_invalid", pos);
      pos = end + 2;
    } else if (input.startsWith("</", pos)) {
      pos += 2;
      const at = pos;
      const name = readName();
      skipWs();
      if (input.charAt(pos) !== ">") throw new Fail("xml_invalid", pos);
      pos += 1;
      const top = stack.pop();
      if (!top || top.name !== name) throw new Fail("xml_invalid", at);
    } else {
      pos += 1;
      const at = pos;
      const name = readName();
      const attrs = new Map<string, string>();
      let selfClosing = false;
      for (;;) {
        const before = pos;
        skipWs();
        const c = input.charAt(pos);
        if (c === ">") { pos += 1; break; }
        if (c === "/" && input.charAt(pos + 1) === ">") { pos += 2; selfClosing = true; break; }
        if (pos === before) throw new Fail("xml_invalid", pos); // attributes need leading whitespace
        if (attrs.size >= lim.maxAttributesPerElement) throw new Fail("xml_limit_exceeded", pos);
        const attrName = readName();
        skipWs();
        if (input.charAt(pos) !== "=") throw new Fail("xml_invalid", pos);
        pos += 1;
        skipWs();
        const q = input.charAt(pos);
        if (q !== '"' && q !== "'") throw new Fail("xml_invalid", pos);
        const close = input.indexOf(q, pos + 1);
        if (close < 0) throw new Fail("xml_invalid", pos);
        const rawValue = input.slice(pos + 1, close);
        if (rawValue.includes("<")) throw new Fail("xml_invalid", pos);
        if (attrs.has(attrName)) throw new Fail("xml_invalid", pos);
        attrs.set(attrName, decode(rawValue, pos));
        pos = close + 1;
      }

      elementCount += 1;
      if (elementCount > lim.maxElements) throw new Fail("xml_limit_exceeded", at);
      const el: XmlElement = { name, attrs, children: [], text: "" };
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(el);
      else if (root) throw new Fail("xml_invalid", at); // second root element
      else root = el;
      if (!selfClosing) {
        if (stack.length >= lim.maxDepth) throw new Fail("xml_limit_exceeded", at);
        stack.push(el);
      }
    }
  }

  if (stack.length > 0 || !root) throw new Fail("xml_invalid", pos);
  return root;
}

/** First direct child with this name. */
export function child(el: XmlElement, name: string): XmlElement | undefined {
  return el.children.find((c) => c.name === name);
}

export function childrenNamed(el: XmlElement, name: string): XmlElement[] {
  return el.children.filter((c) => c.name === name);
}

/** Trimmed text of the first direct child with this name. */
export function childText(el: XmlElement, name: string): string | undefined {
  const c = child(el, name);
  return c ? c.text.trim() : undefined;
}
