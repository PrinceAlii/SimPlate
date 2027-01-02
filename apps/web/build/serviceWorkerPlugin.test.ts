import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listPrecache, renderServiceWorker, versionOf, writeServiceWorker } from "./serviceWorkerPlugin";

const template = readFileSync(new URL("../sw/sw.js", import.meta.url), "utf8");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "simplate-sw-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<html></html>");
  writeFileSync(join(dir, "assets", "app-1.js"), "console.log(1)");
  writeFileSync(join(dir, "assets", "app-1.js.map"), "{}");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("service worker build", () => {
  it("lists each file once with its hash and leaves out source maps and the worker", () => {
    writeFileSync(join(dir, "sw.js"), "old");
    const entries = listPrecache(dir);
    expect(entries.map(([path]) => path)).toEqual(["assets/app-1.js", "index.html"]);
    expect(entries[1]?.[1]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes the version when a file changes and only then", () => {
    const first = versionOf(listPrecache(dir));
    expect(versionOf(listPrecache(dir))).toBe(first);
    writeFileSync(join(dir, "assets", "app-1.js"), "console.log(2)");
    expect(versionOf(listPrecache(dir))).not.toBe(first);
  });

  it("fills both placeholders and produces parseable code", () => {
    const { version, files } = writeServiceWorker(dir, new URL("../sw/sw.js", import.meta.url).pathname);
    const out = readFileSync(join(dir, "sw.js"), "utf8");
    expect(files).toBe(2);
    expect(out).toContain(`const VERSION = "${version}";`);
    expect(out).not.toContain("__SW_");
    expect(() => new Script(out)).not.toThrow();
  });

  it("refuses a template without placeholders", () => {
    expect(() => renderServiceWorker("self.x = 1;", [])).toThrow();
  });

  it("never calls skipWaiting except through the guarded request", () => {
    const calls = template.match(/skipWaiting\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(template.indexOf("windows.length > 1")).toBeLessThan(template.indexOf("skipWaiting("));
  });
});
