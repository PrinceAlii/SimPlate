import { applyD1Migrations, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { HealthBody } from "../../src/health";

const worker = exports.default;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("health route", () => {
  it("reports ok with the environment this project runs", async () => {
    const res = await worker.fetch("https://cloud.test/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as HealthBody;
    expect(body).toEqual({
      status: "ok",
      service: "simplate-cloud",
      environment: env.EXPECTED_ENVIRONMENT,
      checks: { database: "ok" },
    });
  });

  it("answers HEAD and rejects other methods", async () => {
    expect((await worker.fetch("https://cloud.test/health", { method: "HEAD" })).status).toBe(200);
    const post = await worker.fetch("https://cloud.test/health", { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("returns 404 with no body for any other path", async () => {
    const res = await worker.fetch("https://cloud.test/relay/abc");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
  });

  it("returns 503 without error detail when the database fails", async () => {
    const { health } = await import("../../src/health");
    const res = await health("dev", { ping: async () => false });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      status: "unavailable",
      service: "simplate-cloud",
      environment: "dev",
      checks: { database: "unavailable" },
    });
  });
});

describe("bindings", () => {
  it("applies the D1 migration stub", async () => {
    const row = await env.DB.prepare("SELECT value FROM schema_meta WHERE key = 'migration_stub'").first<{ value: string }>();
    expect(row?.value).toBe("1");
  });

  it("reports unavailable when the D1 query fails", async () => {
    const { d1Probe } = await import("../../src/adapters/d1");
    const broken = { prepare: () => { throw new Error("boom"); } } as unknown as D1Database;
    expect(await d1Probe(broken).ping()).toBe(false);
  });

  it("binds an R2 bucket", async () => {
    await env.PACKS.put("probe", "x");
    expect(await (await env.PACKS.get("probe"))?.text()).toBe("x");
  });
});

describe("PairRelay stub", () => {
  it("answers 501 and stores nothing", async () => {
    const stub = env.PAIR_RELAY.get(env.PAIR_RELAY.idFromName("pair-hash-test"));
    const res = await stub.fetch("https://relay.test/");
    expect(res.status).toBe(501);
    const keys = await runInDurableObject(stub, async (_instance, state) => [...(await state.storage.list()).keys()]);
    expect(keys).toEqual([]);
  });
});
