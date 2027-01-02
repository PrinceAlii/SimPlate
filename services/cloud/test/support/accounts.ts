/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- response bodies are untyped JSON, and each test checks them against a contract or an exact value */
import { env } from "cloudflare:workers";
import { createEmailOtp, type OtpMailer } from "../../src/accounts/email-otp";
import { handleAccounts, type AccountsDeps } from "../../src/accounts/handler";
import type { IdentityVerifier, VatsimProof } from "../../src/accounts/identity";
import type { OtpMessage } from "../../src/accounts/otp-message";
import { createAccountService } from "../../src/accounts/service";
import { d1Sql } from "../../src/adapters/d1-sql";
import type { RateLimiter } from "../../src/match/ports";
import { cryptoRandom, type Clock, type RandomSource } from "../../src/runtime";
import { handleSync, type SyncDeps } from "../../src/sync/handler";
import type { Change } from "../../src/sync/types";

/**
 * The test implementation of identity verification. It lives here and not in `src`, so a deployed Worker cannot
 * contain it (test/config/deployed-identity.test.ts checks the import graph and the bundle inputs). A proof
 * `test-vatsim-<cid>` is accepted as that VATSIM CID. Nothing else is.
 */
export const TEST_IDENTITY_MARKER = "SIMPLATE_TEST_IDENTITY_VERIFIER";

export const testVatsimVerifier: IdentityVerifier<VatsimProof> = {
  verify(proof) {
    const m = /^test-vatsim-([0-9]{4,9})$/.exec(proof.authorizationCode);
    return Promise.resolve(m?.[1] === undefined ? null : { method: "vatsim_connect", subject: m[1] });
  },
};

export class RecordingMailer implements OtpMailer {
  readonly sent: OtpMessage[] = [];
  fail = false;
  send(message: OtpMessage): Promise<void> {
    if (this.fail) return Promise.reject(new Error("mail down"));
    this.sent.push(message);
    return Promise.resolve();
  }
  /** The code in the most recent message to an address. */
  codeFor(to: string): string {
    const message = [...this.sent].reverse().find((m) => m.to === to);
    const code = message === undefined ? undefined : /is (\d{8})\./.exec(message.text)?.[1];
    if (code === undefined) throw new Error(`no code sent to ${to}`);
    return code;
  }
}

export class TestClock implements Clock {
  constructor(private t = Date.parse("2027-01-10T00:00:00Z")) {}
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

/**
 * Response bodies are untyped JSON. Every test that reads a body first checks it against its contract, or asserts
 * the exact value, so the fields it reads are the ones the contract defines.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export interface Reply {
  status: number;
  json: Json;
  headers: Headers;
}

export const allow: RateLimiter = { check: () => Promise.resolve({ allowed: true }) };
export const SECRET = "test-secret-test-secret-test-secret-0123";
export const BASE = "https://cloud.test";

export interface Session {
  accountId: string;
  token: string;
  deviceId: string;
}

let counter = 0;
/** A fresh, well-formed id with a readable prefix. */
export function uid(prefix: string): string {
  counter += 1;
  return `${prefix}_${String(Date.now() % 1_000_000).padStart(6, "0")}${String(counter).padStart(5, "0")}`;
}

export function makeHarness(options: { random?: RandomSource; limiter?: RateLimiter } = {}) {
  const sql = d1Sql(env.DB);
  const clock = new TestClock();
  const mailer = new RecordingMailer();
  const random = options.random ?? cryptoRandom;
  const emailOtp = createEmailOtp({ sql, mailer, clock, random, secret: SECRET });
  const limiter = options.limiter ?? allow;
  const accountDeps: AccountsDeps = {
    sql, clock, random, limiter, emailOtp,
    verifiers: { email_otp: emailOtp.verifier, vatsim_connect: testVatsimVerifier },
  };
  const accounts = createAccountService({ sql, clock, random });
  const syncDeps: SyncDeps = { sql, clock, accounts, limiter };

  const request = (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}): Request =>
    new Request(`${BASE}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });

  /** `headers` can carry `cf-connecting-ip`, to send a request as another client. */
  const account = async (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}): Promise<Reply> => {
    const res = await handleAccounts(request(method, path, body, token, headers), accountDeps);
    const text = await res.text();
    return { status: res.status, json: text === "" ? null : JSON.parse(text), headers: res.headers };
  };
  const sync = async (method: string, path: string, body?: unknown, token?: string): Promise<Reply> => {
    const res = await handleSync(request(method, path, body, token), syncDeps);
    const text = await res.text();
    return { status: res.status, json: text === "" ? null : JSON.parse(text), headers: res.headers };
  };

  const device = (deviceId = uid("dev")) => ({ deviceId, name: "Test device" });

  async function signInVatsim(cid: string, deviceId = uid("dev")): Promise<Session> {
    const res = await account("POST", "/v1/auth/sign-in", {
      schemaVersion: "1.0",
      proof: { method: "vatsim_connect", authorizationCode: `test-vatsim-${cid}`, redirectUri: "simplate://signin" },
      device: device(deviceId),
    });
    if (res.status !== 200) throw new Error(`sign-in failed ${res.status}`);
    return { accountId: res.json.accountId, token: res.json.sessionToken, deviceId };
  }

  /** A fresh emailed code for a purpose, as the proof that goes in a request. A purpose other than sign_in needs the session. */
  async function emailProof(address: string, purpose: "sign_in" | "link" | "unlink" | "delete" = "sign_in", token?: string) {
    const start = await account("POST", "/v1/auth/email/start", { schemaVersion: "1.0", purpose, email: address }, token);
    if (start.status !== 200) throw new Error(`start failed ${start.status}`);
    return { method: "email_otp", challengeId: start.json.challengeId as string, code: mailer.codeFor(address.toLowerCase()) };
  }

  /** The test VATSIM proof for a CID. */
  const vatsimProof = (cid: string) => ({ method: "vatsim_connect", authorizationCode: `test-vatsim-${cid}`, redirectUri: "simplate://signin" });

  async function signInEmail(address: string, deviceId = uid("dev")): Promise<Session> {
    const res = await account("POST", "/v1/auth/sign-in", {
      schemaVersion: "1.0",
      proof: await emailProof(address),
      device: device(deviceId),
    });
    if (res.status !== 200) throw new Error(`sign-in failed ${res.status}`);
    return { accountId: res.json.accountId, token: res.json.sessionToken, deviceId };
  }

  const push = (session: Session, changes: Change[], extra: Record<string, unknown> = {}) =>
    sync("POST", "/v1/sync/push", { schemaVersion: "1.0", replicaAccountId: session.accountId, changes, ...extra }, session.token);

  const pull = (session: Session, since = 0, limit?: number) =>
    sync("GET", `/v1/sync/changes?since=${since}${limit === undefined ? "" : `&limit=${limit}`}`, undefined, session.token);

  return { sql, clock, mailer, emailOtp, accountDeps, syncDeps, accounts, request, account, sync, signInVatsim, signInEmail, emailProof, vatsimProof, push, pull, device };
}

export type Harness = ReturnType<typeof makeHarness>;

/** Removes every account, code and rights row, so each test starts empty. */
export async function resetDatabase(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM accounts"),
    env.DB.prepare("DELETE FROM otp_challenges"),
    env.DB.prepare("DELETE FROM asset_rights"),
  ]);
}

// ---- builders for changes

const T = "2026-12-30T00:20:00Z";
export const SHA = "a".repeat(64);

export const route = { source: "manual", departure: "YSSY", destination: "YMML" } as const;

export function createFlight(flightId: string, overrides: Partial<Extract<Change, { kind: "flight_field" }>> = {}): Change {
  return { kind: "flight_field", clientOpId: uid("cop"), flightId, at: T, field: "route", baseRev: 0, value: route, ...overrides };
}

export function field(flightId: string, name: "title" | "pins" | "notes" | "route", value: unknown, baseRev: number, at = T): Change {
  return { kind: "flight_field", clientOpId: uid("cop"), flightId, at, field: name, baseRev, value };
}

/** A document field change that also names the stored conflicts it settles. */
export function resolving(change: Change, resolves: number[]): Change {
  if (change.kind !== "flight_field") throw new Error("only a document field change can settle a conflict");
  return { ...change, resolves };
}

export function choose(flightId: string, name: "departureRunway" | "departureProcedure" | "arrivalRunway" | "arrivalProcedure" | "approach", value: string, at = T): Change {
  return { kind: "flight_choice", clientOpId: uid("cop"), flightId, at, field: name, value };
}

export function restore(flightId: string, name: "arrivalRunway" | "approach", restoreRev: number, at = T): Change {
  return { kind: "flight_choice_restore", clientOpId: uid("cop"), flightId, at, field: name, restoreRev };
}

export function deleteFlight(flightId: string): Change {
  return { kind: "flight_delete", clientOpId: uid("cop"), flightId, at: T };
}

export function ink(session: Session, flightId: string, over: Record<string, unknown> = {}): Change {
  const opId = uid("el");
  return {
    kind: "annotation",
    annotation: {
      schemaVersion: "1.0", opId, clientOpId: uid("cop"), deviceId: session.deviceId, flightId, setId: "set_000001",
      assetSha256: SHA, edition: "2026-A", page: 1, rotation: 0, at: T, op: "add",
      element: { kind: "pen", points: [[0.1, 0.1], [0.2, 0.2]], color: "#ff0000", width: 2 },
      ...over,
    },
  };
}

export function inkOp(session: Session, flightId: string, op: "update" | "remove", targetId: string, over: Record<string, unknown> = {}): Change {
  return {
    kind: "annotation",
    annotation: {
      schemaVersion: "1.0", opId: uid("op"), clientOpId: uid("cop"), deviceId: session.deviceId, flightId, setId: "set_000001",
      assetSha256: SHA, edition: "2026-A", page: 1, rotation: 0, at: T, op, targetId,
      ...(op === "update" ? { element: { kind: "label", points: [[0.5, 0.5]], text: "Changed" } } : {}),
      ...over,
    },
  };
}
