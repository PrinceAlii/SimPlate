import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const names = ["dev", "staging", "production"] as const;
const read = (env?: string) => unstable_readConfig({ config: join(root, "wrangler.jsonc"), env }, {});

describe("wrangler environments", () => {
  const configs = names.map((n) => ({ n, c: read(n) }));

  it("top level declares no bindings, so a deploy without --env reaches no data", () => {
    const c = read();
    expect(c.d1_databases).toEqual([]);
    expect(c.r2_buckets).toEqual([]);
    expect(c.durable_objects.bindings).toEqual([]);
  });

  it.each(configs)("$n has the same binding names and its own ENVIRONMENT value", ({ n, c }) => {
    expect(c.vars).toEqual({ ENVIRONMENT: n });
    expect(c.d1_databases.map((d) => d.binding)).toEqual(["DB"]);
    expect(c.r2_buckets.map((b) => b.binding)).toEqual(["PACKS"]);
    expect(c.durable_objects.bindings.map((b) => [b.name, b.class_name])).toEqual([
      ["PAIR_RELAY", "PairRelay"],
      ["PROVIDER_GATE", "ProviderGate"],
      ["MATCH_BUDGET", "MatchBudget"],
    ]);
    expect(c.migrations.flatMap((m) => m.new_sqlite_classes ?? [])).toEqual(["PairRelay", "ProviderGate", "MatchBudget"]);
    expect(c.migrations.map((m) => m.tag)).toEqual(["v1", "v2", "v3"]);
  });

  it("gives each environment a distinct worker, D1 database, D1 id and R2 bucket", () => {
    const field = (pick: (c: (typeof configs)[number]["c"]) => string | undefined) => configs.map(({ c }) => pick(c));
    for (const values of [
      field((c) => c.name),
      field((c) => c.d1_databases[0].database_name),
      field((c) => c.d1_databases[0].database_id),
      field((c) => c.r2_buckets[0].bucket_name),
    ]) {
      expect(values.every(Boolean)).toBe(true);
      expect(new Set(values).size).toBe(names.length);
    }
    for (const { n, c } of configs) expect(c.name).toContain(n);
  });

  it("keeps Durable Objects in the environment's own worker script", () => {
    for (const { c } of configs) for (const binding of c.durable_objects.bindings) expect(binding.script_name).toBeUndefined();
  });

  it("keeps secrets and token-like values out of the package", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === ".wrangler") continue;
        const p = join(dir, entry);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(root);
    expect(files.some((f) => /(^|\/)\.(dev\.vars|env)[^/]*$/.test(f))).toBe(false);
    const self = fileURLToPath(import.meta.url);
    const pattern = /(api[_-]?token|secret[_-]?key|BEGIN [A-Z ]*PRIVATE KEY|AKIA[0-9A-Z]{16}|cloudflare_api)/i;
    for (const f of files.filter((p) => p !== self && /\.(ts|json|jsonc|sql|md)$/.test(p) && !p.endsWith("package.json"))) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(pattern);
    }
    for (const { c } of configs) expect(Object.keys(c.vars)).toEqual(["ENVIRONMENT"]);
  });

  it("imports nothing from apps/simbridge", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === ".wrangler") continue;
        const p = join(dir, entry);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts") && !p.endsWith("environments.test.ts") && /simbridge/i.test(readFileSync(p, "utf8"))) hits.push(p);
      }
    };
    walk(join(root, "src"));
    expect(hits).toEqual([]);
  });
});
