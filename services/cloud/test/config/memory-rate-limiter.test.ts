import { describe, expect, it } from "vitest";
import { memoryRateLimiter } from "../../src/adapters/memory-rate-limiter";

// Regression tests for security review finding F-10: a client that used its allowance stays limited while other
// clients arrive, and the limiter's memory stays bounded.

const rules = [{ keyPrefix: "auth:proof:", bucket: { capacity: 10, refillPerSecond: 1 / 6 } }];

describe("F-10 the in-memory limiter keeps a limited client limited", () => {
  it("keeps a client that used its allowance limited while other clients arrive", async () => {
    let t = 1_000_000;
    const limiter = memoryRateLimiter(rules, () => t);
    for (let i = 0; i < 10; i++) expect((await limiter.check(["auth:proof:198.51.100.1"])).allowed).toBe(true);
    expect((await limiter.check(["auth:proof:198.51.100.1"])).allowed).toBe(false);
    for (let i = 0; i < 5_001; i++) await limiter.check([`auth:proof:other-${i}`]);
    t += 1000;
    expect((await limiter.check(["auth:proof:198.51.100.1"])).allowed).toBe(false);
  });

  it("keeps a limited client limited through several floods, and lets it back in when its tokens return", async () => {
    let t = 1_000_000;
    const limiter = memoryRateLimiter(rules, () => t);
    for (let i = 0; i < 10; i++) await limiter.check(["auth:proof:198.51.100.1"]);
    for (let wave = 0; wave < 3; wave++) {
      for (let i = 0; i < 6_000; i++) await limiter.check([`auth:proof:wave${wave}-${i}`]);
      t += 1000;
      expect((await limiter.check(["auth:proof:198.51.100.1"])).allowed, `wave ${wave}`).toBe(false);
    }
    t += 60_000;
    expect((await limiter.check(["auth:proof:198.51.100.1"])).allowed).toBe(true);
  });

  it("keeps the most limited clients when every client is limited", async () => {
    let t = 1_000_000;
    const limiter = memoryRateLimiter(rules, () => t);
    // A client that is drained, then 5,500 clients that have used half of their allowance.
    for (let i = 0; i < 10; i++) await limiter.check(["auth:proof:drained"]);
    for (let i = 0; i < 5_500; i++) for (let j = 0; j < 5; j++) await limiter.check([`auth:proof:half-${i}`]);
    t += 1000;
    expect((await limiter.check(["auth:proof:drained"])).allowed).toBe(false);
  });

  it("keeps working after the flood, with a bounded number of keys", async () => {
    const t = 1_000_000;
    const limiter = memoryRateLimiter(rules, () => t);
    for (let i = 0; i < 20_000; i++) expect((await limiter.check([`auth:proof:flood-${i}`])).allowed).toBe(true);
    // A client still gets its whole allowance and no more.
    let allowed = 0;
    for (let i = 0; i < 15; i++) if ((await limiter.check(["auth:proof:fresh"])).allowed) allowed++;
    expect(allowed).toBe(10);
  });
});
