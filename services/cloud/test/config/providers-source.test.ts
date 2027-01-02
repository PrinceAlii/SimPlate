import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_STATIONS, UPSTREAM_HOST } from "../../src/providers/config";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [],
  );
}
const read = (file: string): string => readFileSync(file, "utf8");
/** Source without comments, so a sentence in a comment cannot trip or hide a check. */
const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const providerFiles = [...sourceFiles(join(src, "providers")), join(src, "routes", "providers.ts")];
const rel = (files: string[]): string[] => files.map((f) => relative(src, f));

describe("provider proxy source", () => {
  it("names exactly three upstream hosts, all fixed in code", () => {
    expect(UPSTREAM_HOST).toEqual({ weather: "aviationweather.gov", vatsim: "data.vatsim.net", ivao: "api.ivao.aero" });
    expect(MAX_STATIONS).toBe(20);
  });

  it("calls the platform fetch in one place only", () => {
    expect(rel(providerFiles.filter((f) => /globalThis\.fetch|(?<![.\w])fetch\s*\(/.test(read(f))))).toEqual([join("providers", "upstream.ts")]);
  });

  it("reads the client address in client.ts only, and no provider code reads request headers", () => {
    expect(read(join(src, "client.ts"))).toMatch(/cf-connecting-ip/);
    for (const file of providerFiles) {
      expect(code(file), relative(src, file)).not.toMatch(/cf-connecting-ip|request\.headers/i);
    }
  });

  it("keeps the client key and the request away from the object that stores and fetches", () => {
    const behindHandler = providerFiles.filter((f) => !/(handler|routes[\\/]providers)\.ts$/.test(f));
    expect(rel(behindHandler).sort()).toEqual(["providers/config.ts", "providers/gate-object.ts", "providers/gate.ts", "providers/types.ts", "providers/upstream.ts", "providers/validate.ts"].map((p) => join(...p.split("/"))));
    for (const file of behindHandler) expect(code(file), relative(src, file)).not.toMatch(/clientKey|\brequest\b|\bRequest\b|\bconsole\b/);
    // The handler hands the gate validated station ids or a network id and nothing else.
    const handler = code(join(src, "providers", "handler.ts"));
    expect(handler).toMatch(/deps\.gate\("weather"\)\.metar\(ids\)/);
    expect(handler).toMatch(/deps\.gate\(id\)\.network\(id\)/);
    expect(handler).not.toMatch(/\bconsole\b/);
  });
});
