import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { RIGHTS_ACTIONS, canDo, checkRights, type RightsAction } from "../src/index";
import { validate } from "../../contracts-ts/src/index";
import { CONTRACTS_DIR } from "./contractDerived";
import { readVectors } from "./vectors";

/** "allowed", or the reason an action is denied. */
type Decision = "allowed" | "no_rights" | "unsupported_schema_version" | "invalid_rights" | "unknown_action" | "denied";
interface RightsFixture {
  vectors: { id: string; asset?: unknown; expected: Decision | Record<RightsAction, Decision> }[];
  unknownActions: { asset: unknown; names: string[] };
}
const fixture = readVectors<RightsFixture>("rights/rights-vectors.synthetic.json");
const toDecision = (decision: Decision) => (decision === "allowed" ? { allowed: true } : { allowed: false, reason: decision });

type Value = "allow" | "deny";
const rights = (values: Record<RightsAction, Value>, extra: Record<string, unknown> = {}) => ({
  schemaVersion: "1.0", ...values, sourceRef: "fixture:test", reviewedOn: "2026-12-30", ...extra,
});

/** Every allow/deny combination of the five actions. */
const combinations: Record<RightsAction, Value>[] = Array.from({ length: 2 ** RIGHTS_ACTIONS.length }, (_unused, mask) =>
  Object.fromEntries(RIGHTS_ACTIONS.map((action, bit) => [action, (mask >> bit) & 1 ? "allow" : "deny"])) as Record<RightsAction, Value>);

describe("asset rights (golden vectors)", () => {
  for (const vector of fixture.vectors) {
    it(vector.id, () => {
      for (const action of RIGHTS_ACTIONS) {
        const expected = typeof vector.expected === "string" ? vector.expected : vector.expected[action];
        expect(checkRights(vector.asset as never, action), `${vector.id} ${action}`).toEqual(toDecision(expected));
        expect(canDo(vector.asset as never, action), `${vector.id} ${action}`).toBe(expected === "allowed");
      }
    });
  }

  it("denies every unknown action name", () => {
    expect(fixture.unknownActions.names.length).toBeGreaterThan(0);
    for (const name of fixture.unknownActions.names) {
      expect(checkRights(fixture.unknownActions.asset as never, name), JSON.stringify(name)).toEqual(toDecision("unknown_action"));
    }
  });
});

describe("canDo (VC-CAT-1)", () => {
  it("allows exactly the actions marked allow, for every permission combination", () => {
    expect(combinations).toHaveLength(32);
    for (const values of combinations) {
      const asset = { rights: rights(values) };
      for (const action of RIGHTS_ACTIONS) {
        expect(canDo(asset, action), `${JSON.stringify(values)} ${action}`).toBe(values[action] === "allow");
        expect(checkRights(asset, action)).toEqual(values[action] === "allow" ? { allowed: true } : { allowed: false, reason: "denied" });
      }
    }
  });

  it("denies by default", () => {
    for (const action of RIGHTS_ACTIONS) {
      expect(canDo(undefined, action)).toBe(false);
      expect(canDo(null, action)).toBe(false);
      expect(canDo({}, action)).toBe(false);
      expect(canDo({ rights: null }, action)).toBe(false);
      expect(canDo({ rights: "allow" }, action)).toBe(false);
      expect(canDo({ rights: [] }, action)).toBe(false);
    }
    expect(checkRights({}, "host")).toEqual({ allowed: false, reason: "no_rights" });
  });

  it("denies an unknown action, including names that exist on every object", () => {
    const asset = { rights: rights({ host: "allow", offlineDownload: "allow", transfer: "allow", transform: "allow", export: "allow" }) };
    for (const action of ["view", "Host", "", "__proto__", "constructor", "toString", "hasOwnProperty", 1, null, undefined, {}]) {
      expect(canDo(asset, action), JSON.stringify(action) ?? "undefined").toBe(false);
    }
    expect(checkRights(asset, "view")).toEqual({ allowed: false, reason: "unknown_action" });
  });

  it("denies an incomplete, unreviewed or malformed record even when the action says allow", () => {
    const all = { host: "allow", offlineDownload: "allow", transfer: "allow", transform: "allow", export: "allow" } as const;
    const good = rights(all);
    expect(canDo({ rights: good }, "export")).toBe(true);

    const without = (key: string) => Object.fromEntries(Object.entries(good).filter(([name]) => name !== key));
    for (const key of [...RIGHTS_ACTIONS, "sourceRef", "reviewedOn", "schemaVersion"]) {
      expect(canDo({ rights: without(key) }, "host"), `missing ${key}`).toBe(false);
    }
    for (const bad of [{ sourceRef: "" }, { sourceRef: "   " }, { sourceRef: 7 }, { reviewedOn: "yesterday" }, { reviewedOn: "2026-12-30T00:00:00Z" }, { reviewedOn: null }]) {
      expect(canDo({ rights: { ...good, ...bad } }, "host"), JSON.stringify(bad)).toBe(false);
    }
    for (const value of ["Allow", "ALLOW", "yes", true, 1, null, undefined, ["allow"], { allow: true }]) {
      expect(canDo({ rights: { ...good, export: value } }, "export"), JSON.stringify(value) ?? "undefined").toBe(false);
      expect(canDo({ rights: { ...good, export: value } }, "host"), `${JSON.stringify(value) ?? "undefined"} poisons the record`).toBe(false);
    }
    expect(checkRights({ rights: without("export") }, "host")).toEqual({ allowed: false, reason: "invalid_rights" });
  });

  it("denies every action for an unsupported schema major and accepts a newer minor", () => {
    const all = { host: "allow", offlineDownload: "allow", transfer: "allow", transform: "allow", export: "allow" } as const;
    expect(canDo({ rights: rights(all, { schemaVersion: "1.7" }) }, "host")).toBe(true);
    for (const version of ["2.0", "0.9", "10.0"]) {
      expect(checkRights({ rights: rights(all, { schemaVersion: version }) }, "host")).toEqual({ allowed: false, reason: "unsupported_schema_version" });
    }
    for (const version of ["1", "v1.0", 1, null]) {
      expect(checkRights({ rights: rights(all, { schemaVersion: version }) }, "host")).toEqual({ allowed: false, reason: "invalid_rights" });
    }
  });

  it("does not inherit allow from the prototype chain", () => {
    const inherited = Object.create({ rights: rights({ host: "allow", offlineDownload: "allow", transfer: "allow", transform: "allow", export: "allow" }) }) as object;
    expect(canDo(inherited, "host")).toBe(false);
    const record = Object.create({ host: "allow" }) as Record<string, unknown>;
    Object.assign(record, rights({ host: "deny", offlineDownload: "deny", transfer: "deny", transform: "deny", export: "deny" }));
    delete record["host"];
    expect(canDo({ rights: record }, "host")).toBe(false);
  });

  it("agrees with every golden rights document and catalog entry", () => {
    const validDir = join(CONTRACTS_DIR, "golden/rights/valid");
    for (const file of readdirSync(validDir)) {
      const doc = JSON.parse(readFileSync(join(validDir, file), "utf8")) as Record<string, unknown>;
      expect(validate("rights", doc).ok, file).toBe(true);
      for (const action of RIGHTS_ACTIONS) expect(canDo({ rights: doc }, action), `${file} ${action}`).toBe(doc[action] === "allow");
    }
    const invalidDir = join(CONTRACTS_DIR, "golden/rights/invalid");
    for (const file of readdirSync(invalidDir)) {
      const doc = JSON.parse(readFileSync(join(invalidDir, file), "utf8")) as Record<string, unknown>;
      expect(validate("rights", doc).ok, file).toBe(false);
      for (const action of RIGHTS_ACTIONS) expect(canDo({ rights: doc }, action), `${file} ${action}`).toBe(false);
    }
  });
});
