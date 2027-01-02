/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- response bodies are untyped JSON, and each test checks them against a contract or an exact value */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import scenarioFile from "../../../../contracts/testdata/sync/sync-scenarios.synthetic.json";
import { applyChoiceEdit, type RevisionedChoice } from "../../../../packages/domain-ts/src/flight";
import { validateContract } from "../../src/contracts/validate";
import type { Change } from "../../src/sync/types";
import { makeHarness, resetDatabase, type Session } from "../support/accounts";

// VC-SYNC-2 to VC-SYNC-5: two devices that work offline and push in turn, driven by the shared scenarios in
// contracts/testdata/sync. The expected revisions are part of the vectors, so every stack can check that the
// service orders changes the same way.

interface Step {
  device: "A" | "B";
  push: Change[];
  expect: Record<string, unknown>[];
}
interface Scenario {
  id: string;
  description: string;
  steps: Step[];
  expectFlights: Record<string, unknown>;
  expectPlates: unknown[];
  expectPulledRevs: number[];
  expectServerRev: number;
}

const scenarios = (scenarioFile as unknown as { scenarios: Scenario[] }).scenarios;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(resetDatabase);

describe("shared sync scenarios", () => {
  it("has the scenarios the acceptance cases name", () => {
    expect(scenarios.map((s) => s.id)).toEqual([
      "choice-conflict-and-restore", "ink-merge-and-tombstone", "retry-dedup-and-recovery", "document-field-conflict", "conflict-stays-until-named", "deletion-wins",
    ]);
  });

  for (const scenario of scenarios) {
    it(`${scenario.id}`, async () => {
      const h = makeHarness();
      const a = await h.signInVatsim("1000001", "dev_A_0001");
      const b = await h.signInVatsim("1000001", "dev_B_0001");
      const sessions: Record<"A" | "B", Session> = { A: a, B: b };

      for (const step of scenario.steps) {
        const res = await h.push(sessions[step.device], step.push);
        expect(res.status).toBe(200);
        expect(validateContract("sync-push-result", res.json)).toEqual({ ok: true });
        const results = (res.json.results as Record<string, unknown>[]).map((result) => Object.fromEntries(Object.entries(result).filter(([key]) => key !== "clientOpId")));
        expect(results).toEqual(step.expect);
      }

      for (const [flightId, expected] of Object.entries(scenario.expectFlights)) {
        const flight = await h.sync("GET", `/v1/sync/flights/${flightId}`, undefined, a.token);
        expect(flight.status).toBe(200);
        expect(validateContract("sync-flight", flight.json)).toEqual({ ok: true });
        expect(flight.json).toEqual(expected);
      }
      const plates = await h.sync("GET", "/v1/sync/plates", undefined, b.token);
      expect(validateContract("sync-plates", plates.json)).toEqual({ ok: true });
      expect(plates.json.plates).toEqual(scenario.expectPlates);

      // Both devices read the same log.
      const pulledA = await h.pull(a);
      const pulledB = await h.pull(b);
      expect(validateContract("sync-changes", pulledA.json)).toEqual({ ok: true });
      expect(pulledA.json).toEqual(pulledB.json);
      expect(pulledA.json.entries.map((e: { serverRev: number }) => e.serverRev)).toEqual(scenario.expectPulledRevs);
      expect(pulledA.json.serverRev).toBe(scenario.expectServerRev);

      // A client that applies the pulled log with the shared choice rules ends with the service's choices.
      const choices: Record<string, RevisionedChoice | undefined> = {};
      for (const entry of pulledA.json.entries as { outcome: string; deviceId: string; change: Change }[]) {
        const change = entry.change;
        if (entry.outcome !== "applied" || (change.kind !== "flight_choice" && change.kind !== "flight_choice_restore")) continue;
        const edit =
          change.kind === "flight_choice"
            ? { value: change.value, at: change.at, deviceId: entry.deviceId }
            : { value: "", at: change.at, deviceId: entry.deviceId, restoreFromRev: change.restoreRev };
        const next = applyChoiceEdit(choices[change.field], edit);
        if (next.ok) choices[change.field] = next.choice;
      }
      for (const [flightId, expected] of Object.entries(scenario.expectFlights)) {
        const serverChoices = (expected as { choices?: Record<string, unknown> }).choices ?? {};
        expect(choices, flightId).toEqual(serverChoices);
      }
    });
  }
});
