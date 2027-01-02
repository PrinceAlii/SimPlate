import type { Clock, RandomSource } from "../runtime";
import { isoTime, newId, newToken, sha256Hex } from "../runtime";
import { first, SqlConstraintError, type SqlDatabase, type SqlStatement } from "../sql";
import type { IdentityMethod, VerifiedIdentity } from "./identity";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
export const MAX_DEVICES = 10;

export interface SessionContext {
  accountId: string;
  deviceId: string;
  tokenHash: string;
}

export interface DeviceInput {
  deviceId: string;
  name?: string;
}

export type SignInResult =
  | { ok: true; accountId: string; sessionToken: string; expiresAt: string; newAccount: boolean }
  | { ok: false; reason: "device_limit" };

export interface AccountView {
  accountId: string;
  createdAt: string;
  identities: { method: IdentityMethod; subject: string; linkedAt: string }[];
  devices: { deviceId: string; name?: string; createdAt: string; lastSeenAt: string; current: boolean }[];
}

export type LinkResult = "linked" | "in_use" | "method_taken";
export type UnlinkResult = "unlinked" | "not_linked" | "last_identity";
export type DeleteResult = "deleted" | "not_owner";

/**
 * Accounts, identities, devices and sessions. Every read and write is scoped by the account id that came from
 * a verified session or a verified identity, never from the request. There are no passwords. A session is a
 * random 256-bit token that belongs to one device, and only its hash is stored.
 */
export interface AccountService {
  authenticate(token: string): Promise<SessionContext | null>;
  signIn(identity: VerifiedIdentity, device: DeviceInput): Promise<SignInResult>;
  signOut(session: SessionContext): Promise<void>;
  describe(session: SessionContext): Promise<AccountView | null>;
  /** Whether the identity belongs to the session's account. */
  owns(session: SessionContext, identity: VerifiedIdentity): Promise<boolean>;
  link(session: SessionContext, identity: VerifiedIdentity): Promise<LinkResult>;
  /** Removes the identity of one method. The last identity of an account cannot be removed. */
  unlink(session: SessionContext, method: IdentityMethod): Promise<UnlinkResult>;
  deleteAccount(session: SessionContext, identity: VerifiedIdentity): Promise<DeleteResult>;
  revokeDevice(session: SessionContext, deviceId: string): Promise<boolean>;
  touchDevice(session: SessionContext): Promise<void>;
}

export function createAccountService(deps: { sql: SqlDatabase; clock: Clock; random: RandomSource }): AccountService {
  const { sql, clock, random } = deps;

  async function accountOf(identity: VerifiedIdentity): Promise<string | null> {
    const row = await first<{ account_id: string }>(sql, "SELECT account_id FROM identities WHERE method = ? AND subject = ?", [
      identity.method,
      identity.subject,
    ]);
    return row?.account_id ?? null;
  }

  return {
    async authenticate(token) {
      const tokenHash = await sha256Hex(token);
      const row = await first<{ account_id: string; device_id: string }>(
        sql,
        "SELECT account_id, device_id FROM sessions WHERE token_hash = ? AND expires_at > ?",
        [tokenHash, isoTime(clock.now())],
      );
      return row === null ? null : { accountId: row.account_id, deviceId: row.device_id, tokenHash };
    },

    async signIn(identity, device) {
      const now = isoTime(clock.now());
      let accountId = await accountOf(identity);
      let newAccount = false;
      if (accountId === null) {
        const created = newId(random);
        try {
          await sql.batch([
            { sql: "INSERT INTO accounts (id, created_at) VALUES (?, ?)", params: [created, now] },
            {
              sql: "INSERT INTO identities (method, subject, account_id, linked_at) VALUES (?, ?, ?, ?)",
              params: [identity.method, identity.subject, created, now],
            },
          ]);
          accountId = created;
          newAccount = true;
        } catch (error) {
          if (!(error instanceof SqlConstraintError)) throw error;
          accountId = await accountOf(identity); // another request created it first
          if (accountId === null) throw error;
        }
      }

      // A device counts against the limit while one of its sessions is live. At the limit, devices whose sessions
      // have all expired cannot be used to sign in, and no device can revoke them, so their slots are freed.
      const devices = await first<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM devices WHERE account_id = ?", [accountId]);
      const sessionToken = newToken(random);
      const expiresAt = isoTime(clock.now() + SESSION_TTL_MS);
      const session = await sha256Hex(sessionToken);
      const statements: SqlStatement[] = [
        ...((devices?.n ?? 0) >= MAX_DEVICES
          ? [
              {
                sql: "DELETE FROM devices WHERE account_id = ? AND device_id <> ? AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.account_id = devices.account_id AND s.device_id = devices.device_id AND s.expires_at > ?)",
                params: [accountId, device.deviceId, now],
              },
            ]
          : []),
        // The limit is checked in the same unit that adds the device, so overlapping sign-ins cannot pass it together.
        // A statement that inserts NULL into the guard fails the batch and rolls it back.
        {
          sql: "INSERT INTO sync_guard (ok) SELECT NULL WHERE (SELECT COUNT(*) FROM devices WHERE account_id = ?) >= ? AND NOT EXISTS (SELECT 1 FROM devices WHERE account_id = ? AND device_id = ?)",
          params: [accountId, MAX_DEVICES, accountId, device.deviceId],
        },
        {
          sql: "INSERT INTO devices (account_id, device_id, name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (account_id, device_id) DO UPDATE SET name = COALESCE(excluded.name, devices.name), last_seen_at = excluded.last_seen_at",
          params: [accountId, device.deviceId, device.name ?? null, now, now],
        },
        // One live session per device. Expired sessions of the account go too.
        { sql: "DELETE FROM sessions WHERE account_id = ? AND (device_id = ? OR expires_at <= ?)", params: [accountId, device.deviceId, now] },
        {
          sql: "INSERT INTO sessions (token_hash, account_id, device_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
          params: [session, accountId, device.deviceId, now, expiresAt],
        },
      ];
      try {
        await sql.batch(statements);
      } catch (error) {
        if (!(error instanceof SqlConstraintError)) throw error;
        const held = await first<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND device_id <> ?", [accountId, device.deviceId]);
        if ((held?.n ?? 0) >= MAX_DEVICES) return { ok: false, reason: "device_limit" };
        throw error;
      }
      return { ok: true, accountId, sessionToken, expiresAt, newAccount };
    },

    async signOut(session) {
      await sql.run("DELETE FROM sessions WHERE token_hash = ?", [session.tokenHash]);
    },

    async describe(session) {
      const account = await first<{ created_at: string }>(sql, "SELECT created_at FROM accounts WHERE id = ?", [session.accountId]);
      if (account === null) return null;
      const identities = await sql.all<{ method: IdentityMethod; subject: string; linked_at: string }>(
        "SELECT method, subject, linked_at FROM identities WHERE account_id = ? ORDER BY method",
        [session.accountId],
      );
      const devices = await sql.all<{ device_id: string; name: string | null; created_at: string; last_seen_at: string }>(
        "SELECT device_id, name, created_at, last_seen_at FROM devices WHERE account_id = ? ORDER BY created_at, device_id",
        [session.accountId],
      );
      return {
        accountId: session.accountId,
        createdAt: account.created_at,
        identities: identities.map((i) => ({ method: i.method, subject: i.subject, linkedAt: i.linked_at })),
        devices: devices.map((d) => ({
          deviceId: d.device_id,
          ...(d.name === null ? {} : { name: d.name }),
          createdAt: d.created_at,
          lastSeenAt: d.last_seen_at,
          current: d.device_id === session.deviceId,
        })),
      };
    },

    async owns(session, identity) {
      return (await accountOf(identity)) === session.accountId;
    },

    async link(session, identity) {
      const owner = await accountOf(identity);
      if (owner === session.accountId) return "linked";
      if (owner !== null) return "in_use";
      const taken = await first<{ method: string }>(sql, "SELECT method FROM identities WHERE account_id = ? AND method = ?", [
        session.accountId,
        identity.method,
      ]);
      if (taken !== null) return "method_taken";
      try {
        await sql.run("INSERT INTO identities (method, subject, account_id, linked_at) VALUES (?, ?, ?, ?)", [
          identity.method,
          identity.subject,
          session.accountId,
          isoTime(clock.now()),
        ]);
      } catch (error) {
        if (!(error instanceof SqlConstraintError)) throw error;
        // Raced. Either another account took the identity (PRIMARY KEY), or this account took the method (UNIQUE).
        const now = await accountOf(identity);
        if (now === session.accountId) return "linked";
        return now === null ? "method_taken" : "in_use";
      }
      return "linked";
    },

    async unlink(session, method) {
      // One statement: the identity goes only while another one is left, even when two unlinks overlap.
      const removed = await sql.run(
        "DELETE FROM identities WHERE account_id = ? AND method = ? AND (SELECT COUNT(*) FROM identities WHERE account_id = ?) > 1",
        [session.accountId, method, session.accountId],
      );
      if (removed === 1) return "unlinked";
      const present = await first<{ method: string }>(sql, "SELECT method FROM identities WHERE account_id = ? AND method = ?", [session.accountId, method]);
      return present === null ? "not_linked" : "last_identity";
    },

    async deleteAccount(session, identity) {
      if ((await accountOf(identity)) !== session.accountId) return "not_owner";
      // Deleting the account row removes every row that belongs to it (ON DELETE CASCADE), in one unit.
      await sql.batch([
        {
          sql: "DELETE FROM otp_challenges WHERE email IN (SELECT subject FROM identities WHERE account_id = ? AND method = 'email_otp')",
          params: [session.accountId],
        },
        { sql: "DELETE FROM accounts WHERE id = ?", params: [session.accountId] },
      ]);
      return "deleted";
    },

    async revokeDevice(session, deviceId) {
      // The count can include the sessions that the delete cascades to, so any positive count means it existed.
      return (await sql.run("DELETE FROM devices WHERE account_id = ? AND device_id = ?", [session.accountId, deviceId])) > 0;
    },

    async touchDevice(session) {
      const now = clock.now();
      await sql.run("UPDATE devices SET last_seen_at = ? WHERE account_id = ? AND device_id = ? AND last_seen_at < ?", [
        isoTime(now),
        session.accountId,
        session.deviceId,
        isoTime(now - 60 * 60_000),
      ]);
    },
  };
}
