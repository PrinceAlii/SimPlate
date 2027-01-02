import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseIvaoFeed,
  parseMetarEntry,
  parseVatsimFeed,
  type MetarReport,
  type NetworkSnapshot,
} from "@simplate/providers";
import { describe, expect, it } from "vitest";
import { CONTRACTS_DIR, validate } from "../../../../packages/contracts-ts/src/index";
import { handleProviders, PROVIDER_SCHEMA_VERSION, type ProviderDeps } from "../../src/providers/handler";
import type { RateLimiter } from "../../src/match/ports";
import { MAX_STATIONS } from "../../src/providers/config";
import type { MetarOutcome, NetworkOutcome, ProviderGatePort } from "../../src/providers/types";
import { ivaoFeed, metarEntry, T0, vatsimFeed } from "../support/providers";

// The success bodies of the provider proxy against contracts/schemas/provider-weather and provider-network.
// Ajv generates code at run time, which workerd forbids, so these run in the Node project. The handler is the
// production one. Its gate is a fake that hands back what the real adapters parse from the invented feeds.

const BASE = "https://cloud.test/v1/providers";
const FETCHED = T0 + 2_000;
const allow: RateLimiter = { check: () => Promise.resolve({ allowed: true }) };

class FakeGate implements ProviderGatePort {
  constructor(
    private readonly metarOutcome: MetarOutcome,
    private readonly networkOutcome: NetworkOutcome,
  ) {}
  metar(): Promise<MetarOutcome> {
    return Promise.resolve(this.metarOutcome);
  }
  network(): Promise<NetworkOutcome> {
    return Promise.resolve(this.networkOutcome);
  }
}

async function body(path: string, gate: ProviderGatePort): Promise<{ status: number; json: unknown }> {
  const deps: ProviderDeps = { limiter: allow, gate: () => gate };
  const res = await handleProviders(new Request(`${BASE}${path}`), deps);
  return { status: res.status, json: await res.json() };
}

const failed: NetworkOutcome = { ok: false, reason: "internal", retryAfterSeconds: null };
const noStations: MetarOutcome = { ok: true, stations: [], maxAgeSeconds: 1 };

function report(icao: string): MetarReport {
  const parsed = parseMetarEntry(metarEntry(icao));
  if (parsed === null) throw new Error("the invented METAR entry must parse");
  return parsed;
}

function snapshot(network: "vatsim" | "ivao"): NetworkSnapshot {
  const parsed = network === "vatsim" ? parseVatsimFeed(vatsimFeed(T0), FETCHED) : parseIvaoFeed(ivaoFeed(T0), FETCHED);
  if (parsed === null) throw new Error("the invented feed must parse");
  return parsed;
}

describe("provider proxy success bodies", () => {
  it("a weather body satisfies provider-weather, with and without a report", async () => {
    const gate = new FakeGate(
      {
        ok: true,
        maxAgeSeconds: 30,
        stations: [
          { icao: "YMML", fetchedAt: FETCHED, report: null },
          { icao: "YSSY", fetchedAt: FETCHED, report: report("YSSY") },
        ],
      },
      failed,
    );

    const { status, json } = await body("/weather/metar?ids=YSSY,YMML", gate);

    expect(status).toBe(200);
    expect((json as { schemaVersion: string }).schemaVersion).toBe(PROVIDER_SCHEMA_VERSION);
    expect(validate("provider-weather", json)).toEqual({ ok: true });
  });

  it.each(["vatsim", "ivao"] as const)("a %s body satisfies provider-network", async (network) => {
    const gate = new FakeGate(noStations, { ok: true, maxAgeSeconds: 10, snapshot: snapshot(network) });

    const { status, json } = await body(`/network/${network}`, gate);

    expect(status).toBe(200);
    expect(validate("provider-network", json)).toEqual({ ok: true });
    const parsed = json as { provider: { id: string }; snapshot: { pilots: unknown[]; controllers: unknown[] } };
    expect(parsed.provider.id).toBe(network);
    expect(parsed.snapshot.pilots.length).toBeGreaterThan(0);
    expect(parsed.snapshot.controllers.length).toBeGreaterThan(0);
  });

  it("refuses a body that carries the provider's own document or member identity", async () => {
    const gate = new FakeGate(noStations, { ok: true, maxAgeSeconds: 10, snapshot: snapshot("vatsim") });
    const { json } = await body("/network/vatsim", gate);
    const leaked = structuredClone(json) as { snapshot: { pilots: Record<string, unknown>[] } };
    leaked.snapshot.pilots[0] = { ...leaked.snapshot.pilots[0], cid: 1000001, name: "Invented Pilot One" };

    const result = validate("provider-network", leaked);

    expect(result.ok).toBe(false);
    expect(validate("provider-network", vatsimFeed(T0)).ok).toBe(false);
    expect(validate("provider-weather", metarEntry("YSSY")).ok).toBe(false);
  });

  it("refuses a weather body for a network route and the reverse", async () => {
    const gate = new FakeGate(
      { ok: true, maxAgeSeconds: 30, stations: [{ icao: "YSSY", fetchedAt: FETCHED, report: null }] },
      { ok: true, maxAgeSeconds: 10, snapshot: snapshot("ivao") },
    );
    const weather = await body("/weather/metar?ids=YSSY", gate);
    const network = await body("/network/ivao", gate);

    expect(validate("provider-network", weather.json).ok).toBe(false);
    expect(validate("provider-weather", network.json).ok).toBe(false);
  });

  it("caps stations at the number the route accepts", () => {
    const schema = JSON.parse(readFileSync(join(CONTRACTS_DIR, "schemas", "provider-weather.schema.json"), "utf8")) as {
      properties: { stations: { minItems: number; maxItems: number } };
    };

    expect(schema.properties.stations.maxItems).toBe(MAX_STATIONS);
    expect(schema.properties.stations.minItems).toBe(1);
  });
});
