import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Output } from "./manifest.ts";

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Writes outputs under `root`. The large file is skipped when `includeLarge` is false. */
export function writeAll(root: string, outputs: Output[], opts: { includeLarge: boolean }): string[] {
  const written: string[] = [];
  for (const o of outputs) {
    if (!o.committed && !opts.includeLarge) continue;
    const p = join(root, o.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, o.data);
    written.push(o.path);
  }
  return written;
}

/** Returns problems found comparing `root` with freshly built outputs. An empty list means the tree matches. */
export function checkAll(root: string, outputs: Output[], opts: { includeLarge: boolean }): string[] {
  const problems: string[] = [];
  const expected = new Set(outputs.map((o) => o.path));
  for (const o of outputs) {
    const p = join(root, o.path);
    const must = o.committed || opts.includeLarge;
    if (!existsSync(p)) {
      if (must) problems.push(`missing ${o.path}`);
      continue;
    }
    if (!readFileSync(p).equals(o.data)) problems.push(`differs ${o.path}`);
  }
  for (const f of walk(root)) {
    const rel = relative(root, f).split("\\").join("/");
    if (!expected.has(rel)) problems.push(`unexpected ${rel}`);
  }
  return problems;
}
