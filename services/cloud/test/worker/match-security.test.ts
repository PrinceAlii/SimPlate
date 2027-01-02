import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { memoryRateLimiter } from "../../src/adapters/memory-rate-limiter";
import { errorBody } from "../../src/errors";
import { handleMatchRank, type MatchDeps } from "../../src/match/handler";
import type { BudgetDecision, CallerAuthorizer, MatchBudgetPort } from "../../src/match/ports";
import { errorContractViolations } from "../support/contract";
import { MockRanker } from "../support/mock-ranker";
import { claim, enroll, newToken, randomId, revoke } from "../support/relay";

// Regression tests for M5 of the R3/R4/R13 security review: the match endpoint needs an authorized caller, a
// limiter keyed on the IPv6 /64, and a shared hard cap on model calls.

const URL_ = "https://cloud.test/v1/match/rank";
const body = () => ({
  schemaVersion: "1.0",
  file: { name: "YSSY ILS RWY 34R.pdf" },
  candidates: [
    { candidateId: "fx_yssy_ils_34l", title: "ILS RWY 34L" },
    { candidateId: "fx_yssy_ils_34r", title: "ILS RWY 34R" },
  ],
});

const allowAll: MatchDeps["limiter"] = { check: () => Promise.resolve({ allowed: true }) };
const knownCaller: CallerAuthorizer = { authorize: () => Promise.resolve({ ok: true, caller: "pair-a" }) };
const unlimited: MatchBudgetPort = { reserve: () => Promise.resolve({ allowed: true }) };

/** A budget that allows `daily` calls in total, shared by every caller of this object. */
function cappedBudget(daily: number, retryAfterSeconds = 3600): MatchBudgetPort & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    reserve(caller): Promise<BudgetDecision> {
      if (calls.length >= daily) return Promise.resolve({ allowed: false, retryAfterSeconds });
      calls.push(caller);
      return Promise.resolve({ allowed: true });
    },
  };
}

function post(deps: Partial<MatchDeps> & Pick<MatchDeps, "ranker">, headers: Record<string, string> = {}, payload: unknown = body()): Promise<Response> {
  return handleMatchRank(
    new Request(URL_, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload) }),
    { limiter: allowAll, authorizer: knownCaller, budget: unlimited, ...deps },
  );
}

const ranker = () => new MockRanker(() => ({ ranked: [{ candidateId: "fx_yssy_ils_34r", rank: 1 }] }));

describe("M5: the caller must be authorized", () => {
  it("answers permission_denied and never calls the model for an unknown caller", async () => {
    const mock = ranker();
    const authorizer: CallerAuthorizer = { authorize: () => Promise.resolve({ ok: false }) };
    const res = await post({ ranker: mock, authorizer });
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json).toEqual(errorBody("permission_denied", "link_manually"));
    expect(errorContractViolations(json)).toEqual([]);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mock.calls).toEqual([]);
  });

  it("authorizes before it reads the body and before it spends any budget", async () => {
    const mock = ranker();
    const budget = cappedBudget(10);
    const authorizer: CallerAuthorizer = { authorize: () => Promise.resolve({ ok: false }) };
    expect((await post({ ranker: mock, authorizer, budget }, {}, "{")).status).toBe(401);
    expect(budget.calls).toEqual([]);
  });

  it("answers match_service_unavailable, without a model call, when authorization cannot be checked", async () => {
    const mock = ranker();
    const authorizer: CallerAuthorizer = { authorize: () => Promise.reject(new Error("SENTINELSTORE unavailable")) };
    const res = await post({ ranker: mock, authorizer });
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("SENTINELSTORE");
    expect(JSON.parse(text)).toEqual(errorBody("match_service_unavailable"));
    expect(mock.calls).toEqual([]);
  });

  it("hands the request to the authorizer so it can read the credential headers", async () => {
    const seen: string[] = [];
    const authorizer: CallerAuthorizer = {
      authorize(request) {
        seen.push(request.headers.get("authorization") ?? "");
        return Promise.resolve({ ok: true, caller: "pair-a" });
      },
    };
    await post({ ranker: ranker(), authorizer }, { authorization: "Bearer abc" });
    expect(seen).toEqual(["Bearer abc"]);
  });
});

describe("M5: limiter key", () => {
  it("groups one IPv6 /64, so rotating addresses inside it does not refill the allowance", async () => {
    const mock = ranker();
    const limiter = memoryRateLimiter([{ keyPrefix: "match:client:", bucket: { capacity: 5, refillPerSecond: 1 / 6 } }]);
    const prefix = `2001:db8:${(crypto.getRandomValues(new Uint16Array(1))[0] ?? 0).toString(16)}:1`;
    let limited = 0;
    for (let i = 0; i < 100; i++) {
      const res = await post({ ranker: mock, limiter }, { "cf-connecting-ip": `${prefix}::${(i + 1).toString(16)}` });
      if (res.status === 429) limited += 1;
    }
    expect(mock.calls.length).toBe(5);
    expect(limited).toBe(95);
  });

  it("counts an unauthorized request against the client, so guessing is limited", async () => {
    const limiter = memoryRateLimiter([{ keyPrefix: "match:client:", bucket: { capacity: 3, refillPerSecond: 0.001 } }]);
    const authorizer: CallerAuthorizer = { authorize: () => Promise.resolve({ ok: false }) };
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await post({ ranker: ranker(), limiter, authorizer }, { "cf-connecting-ip": "203.0.113.77" })).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });

  it("does not let unauthorized requests drain what authorized callers share", async () => {
    const seen: (readonly string[])[] = [];
    const limiter: MatchDeps["limiter"] = { check: (keys) => (seen.push(keys), Promise.resolve({ allowed: true })) };
    const authorizer: CallerAuthorizer = { authorize: () => Promise.resolve({ ok: false }) };
    await post({ ranker: ranker(), limiter, authorizer }, { "cf-connecting-ip": "203.0.113.5" });
    expect(seen).toEqual([["match:client:203.0.113.5"]]);
  });
});

describe("M5: shared hard cap on model calls", () => {
  it("stops calling the model once the daily cap is spent, whichever isolate or caller asks", async () => {
    const mock = ranker();
    const budget = cappedBudget(3);
    // Two isolates: each has its own limiter and nothing else in common except the budget.
    const isolates = [0, 1].map(() => ({ limiter: memoryRateLimiter([{ keyPrefix: "match:client:", bucket: { capacity: 50, refillPerSecond: 1 } }]) }));
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const isolate = isolates[i % 2];
      statuses.push((await post({ ranker: mock, budget, limiter: isolate?.limiter }, { "cf-connecting-ip": `192.0.2.${i + 1}` })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 429, 429, 429, 429, 429]);
    expect(mock.calls.length).toBe(3);
  });

  it("answers rate_limited with Retry-After and a manual-link remedy when the cap is spent", async () => {
    const res = await post({ ranker: ranker(), budget: cappedBudget(0, 7200) });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7200");
    const json = await res.json();
    expect(json).toEqual(errorBody("rate_limited", "link_manually"));
    expect(errorContractViolations(json)).toEqual([]);
  });

  it("names the caller to the budget so one pair cannot spend the whole cap", async () => {
    const budget = cappedBudget(10);
    await post({ ranker: ranker(), budget, authorizer: { authorize: () => Promise.resolve({ ok: true, caller: "pair-z" }) } });
    expect(budget.calls).toEqual(["pair-z"]);
  });

  it("spends nothing on a request that the validation rejects", async () => {
    const mock = ranker();
    const budget = cappedBudget(10);
    expect((await post({ ranker: mock, budget }, {}, { ...body(), extra: true })).status).toBe(400);
    const wrongType = await handleMatchRank(
      new Request(URL_, { method: "POST", headers: { "content-type": "text/plain" }, body: "x" }),
      { ranker: mock, limiter: allowAll, authorizer: knownCaller, budget },
    );
    expect(wrongType.status).toBe(415);
    expect(budget.calls).toEqual([]);
    expect(mock.calls).toEqual([]);
  });

  it("does not refund a call whose model result was unusable or timed out", async () => {
    const budget = cappedBudget(10);
    await post({ ranker: new MockRanker(() => ({ ranked: "bad" })), budget });
    await post({ ranker: new MockRanker(() => new Promise(() => undefined)), budget, timeoutMs: 20 });
    expect(budget.calls.length).toBe(2);
  });

  it("fails closed, with no model call, when the budget cannot be read", async () => {
    const mock = ranker();
    const budget: MatchBudgetPort = { reserve: () => Promise.reject(new Error("SENTINELBUDGET storage error")) };
    const res = await post({ ranker: mock, budget });
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("SENTINELBUDGET");
    expect(JSON.parse(text)).toEqual(errorBody("match_service_unavailable"));
    expect(mock.calls).toEqual([]);
  });
});

describe("M5: the Worker route", () => {
  const platform = exports.default;
  const headersFor = (pairId: string, deviceId: string, token: string) => ({
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
    "x-simplate-pair": pairId,
    "x-simplate-device": deviceId,
    "cf-connecting-ip": `10.${[...crypto.getRandomValues(new Uint8Array(3))].join(".")}`,
  });
  const rank = (headers: Record<string, string>) =>
    platform.fetch(URL_, { method: "POST", headers: { "cf-connecting-ip": `10.${[...crypto.getRandomValues(new Uint8Array(3))].join(".")}`, ...headers }, body: JSON.stringify(body()) });

  it("refuses a request with no credential before any model call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await rank({ "content-type": "application/json" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(errorBody("permission_denied", "link_manually"));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("refuses a wrong credential, an unknown pair, a malformed id and a credential for another device", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    await enroll(pair, "laptop-0001");
    const other = await claim();
    const cases: Record<string, string>[] = [
      headersFor(pair.pairId, "phone-0001", newToken()),
      headersFor(randomId(), "phone-0001", token),
      headersFor(other.pairId, "phone-0001", token),
      headersFor(pair.pairId, "laptop-0001", token),
      headersFor("short", "phone-0001", token),
      headersFor(pair.pairId, "no", token),
      headersFor(pair.pairId, "phone-0001", "short"),
      headersFor(pair.pairId, "phone-0001", pair.bridgeToken),
    ];
    for (const headers of cases) expect((await rank(headers)).status).toBe(401);
  });

  it("accepts an enrolled device and then refuses it after revocation", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001");
    // The Worker binds no model adapter yet, so an authorized caller reaches the model port and gets 503.
    const allowed = await rank(headersFor(pair.pairId, "phone-0001", token));
    expect(allowed.status).toBe(503);
    expect(await allowed.json()).toEqual(errorBody("match_service_unavailable"));

    expect((await revoke(pair, "phone-0001")).status).toBe(204);
    expect((await rank(headersFor(pair.pairId, "phone-0001", token))).status).toBe(401);
  });

  it("refuses a device whose credential has expired", async () => {
    const pair = await claim();
    const token = await enroll(pair, "phone-0001", newToken(), 120);
    expect((await rank(headersFor(pair.pairId, "phone-0001", token))).status).toBe(503);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 121_000);
      expect((await rank(headersFor(pair.pairId, "phone-0001", token))).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });
});
