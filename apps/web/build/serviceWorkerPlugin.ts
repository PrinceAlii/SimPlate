import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const SERVICE_WORKER_FILE = "sw.js";

export type PrecacheEntry = [path: string, sha256: string];

/** Every file a build produced, as a path relative to the output folder, with its SHA-256. Source maps and the worker itself are left out. */
export function listPrecache(outDir: string): PrecacheEntry[] {
  const entries: PrecacheEntry[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        visit(full);
        continue;
      }
      const path = relative(outDir, full).split(sep).join("/");
      if (path === SERVICE_WORKER_FILE || path.endsWith(".map")) continue;
      entries.push([path, createHash("sha256").update(readFileSync(full)).digest("hex")]);
    }
  };
  visit(outDir);
  return entries;
}

/** The same files give the same version, so a rebuild with no change does not trigger an update. */
export function versionOf(entries: readonly PrecacheEntry[]): string {
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 16);
}

export function renderServiceWorker(template: string, entries: readonly PrecacheEntry[]): string {
  const version = versionOf(entries);
  const list = `[${entries.map((entry) => JSON.stringify(entry)).join(",")}]`;
  const out = template.replace('"__SW_VERSION__"', JSON.stringify(version)).replace('["__SW_PRECACHE__"]', () => list);
  if (out === template || out.includes("__SW_")) throw new Error("The service worker template has no placeholders to fill");
  return out;
}

/** Writes dist/sw.js from the template. Call after every other file is in the output folder. */
export function writeServiceWorker(outDir: string, templatePath: string): { version: string; files: number } {
  const entries = listPrecache(outDir);
  writeFileSync(join(outDir, SERVICE_WORKER_FILE), renderServiceWorker(readFileSync(templatePath, "utf8"), entries));
  return { version: versionOf(entries), files: entries.length };
}
