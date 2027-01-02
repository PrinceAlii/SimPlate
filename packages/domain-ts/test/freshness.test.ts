import { describe, expect, it } from "vitest";
import {
  DATA_FRESHNESS_STATES,
  TELEMETRY_FRESHNESS_POLICY,
  classifyDataFreshness,
  isValidFreshnessPolicy,
  parseInstantMs,
  readDataFreshness,
  readDataFreshnessFromAge,
  type DataFreshnessPolicy,
  type DataFreshnessReading,
} from "../src/index";
import { readVectors } from "./vectors";

interface Fixture {
  policies: Record<string, DataFreshnessPolicy>;
  ageVectors: { id: string; policy: string; ageMs: number | string; expected: DataFreshnessReading }[];
  instantVectors: { id: string; observedAt: string; nowMs: number; policy: string; expected: DataFreshnessReading }[];
}
const fixture = readVectors<Fixture>("freshness/freshness-vectors.synthetic.json");

const policyNamed = (name: string): DataFreshnessPolicy => {
  const policy = fixture.policies[name];
  if (policy === undefined) throw new Error(`missing policy ${name}`);
  return policy;
};
const numberOf = (value: number | string): number => {
  if (typeof value === "number") return value;
  if (value === "NaN") return Number.NaN;
  if (value === "Infinity") return Number.POSITIVE_INFINITY;
  if (value === "-Infinity") return Number.NEGATIVE_INFINITY;
  throw new Error(`unknown number ${value}`);
};

describe("data freshness (golden vectors)", () => {
  for (const vector of fixture.ageVectors) {
    it(`age ${vector.id}`, () => {
      expect(readDataFreshnessFromAge(numberOf(vector.ageMs), policyNamed(vector.policy))).toEqual(vector.expected);
    });
  }
  for (const vector of fixture.instantVectors) {
    it(`instant ${vector.id}`, () => {
      expect(readDataFreshness(vector.observedAt, vector.nowMs, policyNamed(vector.policy))).toEqual(vector.expected);
    });
  }

  it("uses the indicative R5 telemetry defaults", () => {
    expect(TELEMETRY_FRESHNESS_POLICY).toEqual(policyNamed("telemetry"));
  });

  it("classifies on the boundaries and reports unusable inputs as expired", () => {
    const policy = TELEMETRY_FRESHNESS_POLICY;
    expect([1999, 2000, 9999, 10000].map((age) => classifyDataFreshness(age, policy))).toEqual(["fresh", "stale", "stale", "expired"]);
    expect(classifyDataFreshness(Number.NaN, policy)).toBe("expired");
    expect(classifyDataFreshness(Number.NEGATIVE_INFINITY, policy)).toBe("expired");
    expect(classifyDataFreshness(Number.POSITIVE_INFINITY, policy)).toBe("expired");
    expect(DATA_FRESHNESS_STATES).toEqual(["fresh", "stale", "expired"]);
  });

  it("validates policies", () => {
    expect(isValidFreshnessPolicy({ staleAfterMs: 1, expiredAfterMs: 1 })).toBe(true);
    expect(isValidFreshnessPolicy({ staleAfterMs: 0, expiredAfterMs: 1 })).toBe(false);
    expect(isValidFreshnessPolicy({ staleAfterMs: 2, expiredAfterMs: 1 })).toBe(false);
    expect(isValidFreshnessPolicy({ staleAfterMs: Number.NaN, expiredAfterMs: 1 })).toBe(false);
    expect(isValidFreshnessPolicy({ staleAfterMs: 1, expiredAfterMs: Number.POSITIVE_INFINITY })).toBe(false);
  });

  it("parses only RFC 3339 instants with an explicit offset", () => {
    expect(parseInstantMs("2026-12-30T00:00:00Z")).toBe(1798588800000);
    expect(parseInstantMs("2026-12-30T10:00:00+10:00")).toBe(1798588800000);
    expect(parseInstantMs("2026-12-29T14:30:00-09:30")).toBe(1798588800000);
    for (const text of ["2026-12-30", "2026-12-30T00:00:00", "2026-12-30 00:00:00Z", "2026-13-30T00:00:00Z", " 2026-12-30T00:00:00Z"]) {
      expect(parseInstantMs(text), text).toBeNull();
    }
  });

  it("requires a real calendar date, a 00 to 23 hour and 00 to 59 minutes, seconds and offset", () => {
    for (const text of [
      "2026-02-30T00:00:00Z", "2026-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-12-00T00:00:00Z",
      "2026-00-10T00:00:00Z", "2026-12-30T24:00:00Z", "2026-12-30T25:00:00Z", "2026-12-30T00:60:00Z", "2026-12-30T00:00:60Z",
      "2026-12-30T00:00:00+24:00", "2026-12-30T00:00:00+00:60", "2026-12-30T00:00:00z", "2026-12-30T00:00:00.Z",
      "2026-12-30T00:00:00Z\n", "\uFF12\uFF10\uFF12\uFF16-12-30T00:00:00Z",
    ]) {
      expect(parseInstantMs(text), text).toBeNull();
    }
    expect(parseInstantMs("2024-02-29T00:00:00Z")).toBe(1709164800000);
    expect(parseInstantMs("2000-02-29T00:00:00Z")).toBe(951782400000);
  });

  it("matches the Swift parser on fractions, the epoch and years below 0100", () => {
    expect(parseInstantMs("1970-01-01T00:00:00Z")).toBe(0);
    expect(parseInstantMs("1969-12-31T23:59:59.999Z")).toBe(-1);
    expect(parseInstantMs("1969-12-31T23:59:59.5Z")).toBe(-500);
    expect(parseInstantMs("2026-12-30T00:00:00.123456Z")).toBe(1798588800123);
    expect(parseInstantMs("2026-12-30T00:00:00.9999Z")).toBe(1798588800999);
    expect(parseInstantMs("9999-12-31T23:59:59Z")).toBe(253402300799000);
    // Years 0000 and 0099 are proleptic Gregorian years, not 1900 and 1999. Year 0000 is a leap year.
    expect(parseInstantMs("0000-01-01T00:00:00Z")).toBe(-62167219200000);
    expect(parseInstantMs("0099-01-01T00:00:00Z")).toBe(-59042995200000);
    expect(parseInstantMs("0000-02-29T00:00:00Z")).toBe(-62162121600000);
  });
});
