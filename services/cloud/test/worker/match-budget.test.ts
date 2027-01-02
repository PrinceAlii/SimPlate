import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { matchBudget } from "../../src/adapters/match-budget";
import { relayDeviceAuthorizer } from "../../src/adapters/relay-device-authorizer";
import { createBudget, MATCH_CALLER_CAP, MATCH_DAILY_CAP, type BudgetState, type BudgetStore } from "../../src/match/budget";
import { handleMatchRank } from "../../src/match/handler";
import { claim, enroll, newToken, randomId, sha256Hex } from "../support/relay";
import { MockRanker } from "../support/mock-ranker";

const DAY = Date.UTC(2027, 0, 15, 12, 0, 0);

function memoryStore(): BudgetStore & { state: BudgetState | undefined; writes: number } {
  const store = {
    state: undefined as BudgetState | undefined,
    writes: 0,
    load: () => Promise.resolve(store.state),
    save: (next: BudgetState) => {
      store.state = structuredClone(next);
      store.writes += 1;
      return Promise.resolve();
    },
  };
  return store;
}

describe("daily budget", () => {
  it("has a hard cap that stays below the monthly model budget", () => {
    // 2.25 thousandths of a US dollar a match (docs/HOSTING_AND_OPERATIONS.md) over 31 days, against US$9.74.
    expect(MATCH_DAILY_CAP * 31 * 0.00225).toBeLessThan(9.74);
    expect(MATCH_CALLER_CAP).toBeLessThan(MATCH_DAILY_CAP);
  });

  it("allows the cap, then refuses with the seconds left until midnight UTC", async () => {
    const budget = createBudget({ store: memoryStore(), now: () => DAY, limits: { daily: 3, perCaller: 3 } });
    for (let i = 0; i < 3; i++) expect(await budget.reserve("a")).toEqual({ allowed: true });
    expect(await budget.reserve("a")).toEqual({ allowed: false, retryAfterSeconds: 12 * 3600 });
  });

  it("caps each caller below the shared cap", async () => {
    const budget = createBudget({ store: memoryStore(), now: () => DAY, limits: { daily: 10, perCaller: 2 } });
    expect(await budget.reserve("a")).toEqual({ allowed: true });
    expect(await budget.reserve("a")).toEqual({ allowed: true });
    expect((await budget.reserve("a")).allowed).toBe(false);
    expect(await budget.reserve("b")).toEqual({ allowed: true });
  });

  it("does not spend the shared cap on a call the caller cap refused", async () => {
    const budget = createBudget({ store: memoryStore(), now: () => DAY, limits: { daily: 3, perCaller: 1 } });
    expect(await budget.reserve("a")).toEqual({ allowed: true });
    for (let i = 0; i < 5; i++) expect((await budget.reserve("a")).allowed).toBe(false);
    expect(await budget.reserve("b")).toEqual({ allowed: true });
    expect(await budget.reserve("c")).toEqual({ allowed: true });
    expect((await budget.reserve("d")).allowed).toBe(false);
  });

  it("starts a new count on the next UTC day and keeps nothing from the last one", async () => {
    let now = DAY;
    const store = memoryStore();
    const budget = createBudget({ store, now: () => now, limits: { daily: 1, perCaller: 1 } });
    expect((await budget.reserve("a")).allowed).toBe(true);
    expect((await budget.reserve("a")).allowed).toBe(false);
    now = Date.UTC(2027, 0, 16, 0, 0, 0);
    expect((await budget.reserve("a")).allowed).toBe(true);
    expect(store.state?.day).toBe("2027-01-16");
    expect(store.state?.total).toBe(1);
    expect(Object.keys(store.state?.callers ?? {})).toEqual(["a"]);
  });

  it("does not reset the count when the clock moves back", async () => {
    let now = DAY;
    const budget = createBudget({ store: memoryStore(), now: () => now, limits: { daily: 1, perCaller: 1 } });
    expect((await budget.reserve("a")).allowed).toBe(true);
    now = DAY - 2 * 24 * 3600 * 1000;
    expect((await budget.reserve("b")).allowed).toBe(false);
  });

  it("counts concurrent requests one at a time, so the cap cannot be overshot", async () => {
    const budget = createBudget({ store: memoryStore(), now: () => DAY, limits: { daily: 5, perCaller: 5 } });
    const results = await Promise.all(Array.from({ length: 20 }, () => budget.reserve("a")));
    expect(results.filter((r) => r.allowed).length).toBe(5);
  });

  it("stores a count per hashed caller and nothing else", async () => {
    const store = memoryStore();
    const budget = createBudget({ store, now: () => DAY, limits: { daily: 5, perCaller: 5 } });
    await budget.reserve("caller-hash");
    expect(store.state).toEqual({ day: "2027-01-15", total: 1, callers: { "caller-hash": 1 } });
  });

  it("treats damaged stored state as a spent budget instead of a fresh one", async () => {
    const store = memoryStore();
    store.state = { day: "2027-01-15", total: "many" } as unknown as BudgetState;
    const budget = createBudget({ store, now: () => DAY, limits: { daily: 5, perCaller: 5 } });
    expect((await budget.reserve("a")).allowed).toBe(false);
  });
});

describe("MatchBudget Durable Object", () => {
  const stubFor = (name: string) => env.MATCH_BUDGET.get(env.MATCH_BUDGET.idFromName(name));

  it("is shared by every handle to the same name, so the hard cap holds across isolates", async () => {
    const name = `test-${randomId(6)}`;
    // Each handle stands for one isolate. Enough callers that no single caller cap is the limit.
    const handles = Array.from({ length: 4 }, () => matchBudget(env.MATCH_BUDGET, name));
    let allowed = 0;
    for (let i = 0; i < MATCH_DAILY_CAP + 20; i++) {
      const caller = `caller-${Math.floor(i / MATCH_CALLER_CAP)}`;
      const decision = await (handles[i % handles.length]).reserve(caller);
      if (decision.allowed) allowed += 1;
    }
    expect(allowed).toBe(MATCH_DAILY_CAP);
  });

  it("keeps its counts in storage, so they survive the object being evicted and stores no address", async () => {
    const name = `test-${randomId(6)}`;
    await matchBudget(env.MATCH_BUDGET, name).reserve("hashed-caller");
    const dump = await runInDurableObject(stubFor(name), async (_i, state) => JSON.stringify([...(await state.storage.list())]));
    expect(dump).toContain("hashed-caller");
    expect(dump).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});

describe("Worker adapters end to end", () => {
  it("lets an enrolled device spend the shared budget through the relay credential check, and no more", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const mock = new MockRanker(() => ({ ranked: [{ candidateId: "fx_yssy_ils_34r", rank: 1 }] }));
    const budget = matchBudget(env.MATCH_BUDGET, `e2e-${randomId(6)}`);
    const deps = {
      ranker: mock,
      limiter: { check: () => Promise.resolve({ allowed: true as const }) },
      authorizer: relayDeviceAuthorizer(env.PAIR_RELAY),
      budget,
    };
    const send = (credential: string) =>
      handleMatchRank(
        new Request("https://cloud.test/v1/match/rank", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${credential}`,
            "x-simplate-pair": pair.pairId,
            "x-simplate-device": "phone-0001",
          },
          body: JSON.stringify({ schemaVersion: "1.0", file: { name: "a.pdf" }, candidates: [{ candidateId: "fx_yssy_ils_34r", title: "ILS RWY 34R" }] }),
        }),
        deps,
      );

    expect((await send(newToken())).status).toBe(401);
    let ok = 0;
    for (let i = 0; i < MATCH_CALLER_CAP + 5; i++) if ((await send(token)).status === 200) ok += 1;
    expect(ok).toBe(MATCH_CALLER_CAP);
    expect(mock.calls.length).toBe(MATCH_CALLER_CAP);
  });

  it("names the caller by a hash of the pair, not by the pair id", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    const result = await relayDeviceAuthorizer(env.PAIR_RELAY).authorize(
      new Request("https://cloud.test/v1/match/rank", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "x-simplate-pair": pair.pairId, "x-simplate-device": "phone-0001" },
      }),
    );
    expect(result.ok).toBe(true);
    const caller = result.ok ? result.caller : "";
    expect(caller).toMatch(/^[a-f0-9]{16,64}$/);
    expect(caller).not.toContain(pair.pairId);
    expect(caller).not.toBe(await sha256Hex(pair.pairId));
  });
});
