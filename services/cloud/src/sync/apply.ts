import { first, SqlConstraintError, type SqlDatabase, type SqlStatement } from "../sql";
import {
  clientOpIdOf,
  flightIdOf,
  type AnnotationChange,
  type Change,
  type ChangeResult,
  type FlightChoiceChange,
  type FlightChoiceRestoreChange,
  type FlightDeleteChange,
  type FlightFieldChange,
  type RejectReason,
  type StoredOutcome,
  type StoredReason,
} from "./types";

export const SYNC_LIMITS = {
  changesPerPush: 50,
  bodyBytes: 256 * 1024,
  /** Bytes one account may keep. See `storedSize` for what counts. */
  bytesPerAccount: 20 * 1024 * 1024,
  /** Room above the limit that only a change that frees space may use, so a full account can still delete. */
  freeingReserveBytes: 1024 * 1024,
  /** Counted for every stored log row, with or without a body: the row and its index entries. */
  rowBytes: 256,
  activeFlights: 200,
  /**
   * Live annotation elements. A removed element and a deleted flight keep a marker that does not count here.
   * Markers cost log bytes (`rowBytes` for each log row of the element or flight), so the byte limit bounds them.
   */
  elementRows: 50_000,
  /** How often one change is retried when another write to the account got in first. */
  retries: 16,
} as const;

/** Thrown when a change could not be stored after repeated races. Nothing from that change was written. */
export class SyncBusyError extends Error {}

/** Thrown when the account no longer exists, for example because it was deleted during the request. */
export class AccountGoneError extends Error {}

export interface ApplyContext {
  sql: SqlDatabase;
  accountId: string;
  /** The device of the session. A change can only be made as this device. */
  deviceId: string;
}

interface Plan {
  outcome: StoredOutcome;
  reason?: StoredReason;
  appliedRev?: number;
  /** Keep the change body in the log. It is kept when the change applied or is a retained conflict. */
  keepBody: boolean;
  /** Bytes of the copy that the change's further statements store (a version value or an element document). */
  copyBytes?: number;
  /** The change deletes content, so it may use the reserve above the limit. Set only when it applies. */
  frees?: boolean;
  /** Further statements, run after the log row in the same atomic unit. `rev` is the change's server revision. */
  extra?: (rev: number) => SqlStatement[];
}

type Decision = Plan | { reject: RejectReason };

const ignored = (reason: StoredReason): Plan => ({ outcome: "ignored", reason, keepBody: false });

interface FlightRow {
  created_rev: number;
  updated_rev: number;
  deleted_rev: number | null;
}

interface VersionRow {
  rev: number;
  value: string;
  at: string;
  restored_from_rev: number | null;
}

function loadFlight(ctx: ApplyContext, flightId: string): Promise<FlightRow | null> {
  return first<FlightRow>(ctx.sql, "SELECT created_rev, updated_rev, deleted_rev FROM flights WHERE account_id = ? AND flight_id = ?", [
    ctx.accountId,
    flightId,
  ]);
}

function insertVersion(
  ctx: ApplyContext,
  flightId: string,
  field: string,
  rev: number,
  value: unknown,
  at: string,
  serverRev: number,
  restoredFromRev: number | null,
): SqlStatement {
  return {
    sql: "INSERT INTO flight_versions (account_id, flight_id, field, rev, value, device_id, at, server_rev, restored_from_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    params: [ctx.accountId, flightId, field, rev, JSON.stringify(value), ctx.deviceId, at, serverRev, restoredFromRev],
  };
}

const touchFlight = (ctx: ApplyContext, flightId: string, rev: number): SqlStatement => ({
  sql: "UPDATE flights SET updated_rev = ? WHERE account_id = ? AND flight_id = ?",
  params: [rev, ctx.accountId, flightId],
});

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Bytes a stored change counts against the account. Every log row counts `rowBytes`. A row that keeps its body
 * adds the body in UTF-8 bytes, and a change that stores a copy of its content (a version or an element
 * document) adds the copy. Removing content sets the row back to `rowBytes`.
 */
const storedSize = (body: string | null, copyBytes: number): number => SYNC_LIMITS.rowBytes + (body === null ? 0 : utf8Bytes(body)) + copyBytes;

const recomputeBytes = (ctx: ApplyContext): SqlStatement => ({
  sql: "UPDATE accounts SET bytes_used = (SELECT COALESCE(SUM(size), 0) FROM sync_log WHERE account_id = ?) WHERE id = ?",
  params: [ctx.accountId, ctx.accountId],
});

async function decideFlightField(ctx: ApplyContext, change: FlightFieldChange): Promise<Decision> {
  const flight = await loadFlight(ctx, change.flightId);
  if (flight === null) {
    if (change.field !== "route" || change.baseRev !== 0) return { reject: "unknown_flight" };
    const active = await first<{ n: number }>(ctx.sql, "SELECT COUNT(*) AS n FROM flights WHERE account_id = ? AND deleted_rev IS NULL", [ctx.accountId]);
    if ((active?.n ?? 0) >= SYNC_LIMITS.activeFlights) return { reject: "limit_reached" };
    return {
      outcome: "applied",
      appliedRev: 1,
      keepBody: true,
      copyBytes: utf8Bytes(JSON.stringify(change.value)),
      extra: (rev) => [
        {
          sql: "INSERT INTO flights (account_id, flight_id, created_rev, updated_rev, deleted_rev) VALUES (?, ?, ?, ?, NULL)",
          params: [ctx.accountId, change.flightId, rev, rev],
        },
        insertVersion(ctx, change.flightId, "route", 1, change.value, change.at, rev, null),
      ],
    };
  }
  if (flight.deleted_rev !== null) return ignored("flight_deleted");

  const current = await first<{ rev: number }>(
    ctx.sql,
    "SELECT COALESCE(MAX(rev), 0) AS rev FROM flight_versions WHERE account_id = ? AND flight_id = ? AND field = ?",
    [ctx.accountId, change.flightId, change.field],
  );
  const currentRev = current?.rev ?? 0;
  if (change.baseRev !== currentRev) {
    // Stored and not applied. The change stays in the log until a later write to the field is applied.
    return { outcome: "conflict", reason: change.field === "route" && change.baseRev === 0 ? "flight_exists" : "base_rev_mismatch", keepBody: true };
  }
  const appliedRev = currentRev + 1;
  return {
    outcome: "applied",
    appliedRev,
    keepBody: true,
    copyBytes: utf8Bytes(JSON.stringify(change.value)),
    extra: (rev) => [
      insertVersion(ctx, change.flightId, change.field, appliedRev, change.value, change.at, rev, null),
      touchFlight(ctx, change.flightId, rev),
      ...settle(ctx, change, rev),
    ],
  };
}

/**
 * Marks the conflicts this change names as settled. Only an applied write to the same field of the same flight
 * can settle a conflict, and only a conflict that is still open and was stored before it. Another write to the
 * field does not settle a conflict the pilot did not look at.
 */
function settle(ctx: ApplyContext, change: FlightFieldChange, rev: number): SqlStatement[] {
  const named = [...new Set(change.resolves ?? [])];
  if (named.length === 0) return [];
  return [
    {
      sql: `UPDATE sync_log SET resolved_rev = ? WHERE account_id = ? AND flight_id = ? AND field = ? AND kind = 'flight_field'
            AND outcome = 'conflict' AND resolved_rev IS NULL AND server_rev < ? AND server_rev IN (${named.map(() => "?").join(", ")})`,
      params: [rev, ctx.accountId, change.flightId, change.field, rev, ...named],
    },
  ];
}

/** The records that count as history: every earlier revision, and the current one when it restored an earlier value. */
function historyOf(versions: readonly VersionRow[]): VersionRow[] {
  const current = versions[versions.length - 1];
  if (current === undefined) return [];
  return versions.filter((v) => v.rev < current.rev || v.restored_from_rev !== null);
}

async function decideChoice(ctx: ApplyContext, change: FlightChoiceChange | FlightChoiceRestoreChange): Promise<Decision> {
  const flight = await loadFlight(ctx, change.flightId);
  if (flight === null) return { reject: "unknown_flight" };
  if (flight.deleted_rev !== null) return ignored("flight_deleted");

  const versions = await ctx.sql.all<VersionRow>(
    "SELECT rev, value, at, restored_from_rev FROM flight_versions WHERE account_id = ? AND flight_id = ? AND field = ? ORDER BY rev",
    [ctx.accountId, change.flightId, change.field],
  );
  const current = versions[versions.length - 1];
  const history = historyOf(versions);

  let value: string;
  let restoredFromRev: number | null = null;
  if (change.kind === "flight_choice_restore") {
    const source = history.find((v) => v.rev === change.restoreRev);
    if (source === undefined) return { reject: "unknown_revision" };
    value = source.value;
    restoredFromRev = source.rev;
  } else {
    value = JSON.stringify(change.value);
  }

  // The same rules as `applyChoiceEdit` in packages/domain-ts, so that a client applying the log gets the same revisions.
  if (current !== undefined) {
    if (current.value === value) return ignored("no_change");
    if (history.some((v) => v.value === value && v.at === change.at)) return ignored("no_change");
  }
  const appliedRev = (current?.rev ?? 0) + 1;
  return {
    outcome: "applied",
    appliedRev,
    keepBody: true,
    copyBytes: utf8Bytes(value),
    extra: (rev) => [
      insertVersion(ctx, change.flightId, change.field, appliedRev, JSON.parse(value) as unknown, change.at, rev, restoredFromRev),
      touchFlight(ctx, change.flightId, rev),
    ],
  };
}

async function decideFlightDelete(ctx: ApplyContext, change: FlightDeleteChange): Promise<Decision> {
  const flight = await loadFlight(ctx, change.flightId);
  if (flight === null) return { reject: "unknown_flight" };
  if (flight.deleted_rev !== null) return ignored("flight_deleted");
  return {
    outcome: "applied",
    keepBody: true,
    frees: true,
    // The flight keeps a marker, and so does each of its elements, so that an id is never used twice. Their
    // content goes: versions, element documents, and the stored bodies of every change that names the flight
    // or one of its elements.
    extra: (rev) => [
      {
        sql: `UPDATE sync_log SET body = NULL, size = ? WHERE account_id = ? AND kind <> 'flight_delete'
              AND (flight_id = ? OR target_id IN (SELECT element_id FROM annotation_elements WHERE account_id = ? AND flight_id = ?))`,
        params: [SYNC_LIMITS.rowBytes, ctx.accountId, change.flightId, ctx.accountId, change.flightId],
      },
      { sql: "DELETE FROM flight_versions WHERE account_id = ? AND flight_id = ?", params: [ctx.accountId, change.flightId] },
      {
        sql: "UPDATE annotation_elements SET doc = NULL, asset_sha256 = '', edition = '', deleted_rev = COALESCE(deleted_rev, ?), updated_rev = ? WHERE account_id = ? AND flight_id = ?",
        params: [rev, rev, ctx.accountId, change.flightId],
      },
      { sql: "UPDATE flights SET deleted_rev = ?, updated_rev = ? WHERE account_id = ? AND flight_id = ?", params: [rev, rev, ctx.accountId, change.flightId] },
      recomputeBytes(ctx),
    ],
  };
}

async function decideAnnotation(ctx: ApplyContext, change: AnnotationChange): Promise<Decision> {
  const doc = change.annotation;
  if (doc.deviceId !== ctx.deviceId) return { reject: "device_mismatch" };
  const flight = await loadFlight(ctx, doc.flightId);
  if (flight === null) return { reject: "unknown_flight" };
  if (flight.deleted_rev !== null) return ignored("flight_deleted");

  const elementId = doc.op === "add" ? doc.opId : (doc.targetId ?? "");
  const element = await first<{ doc: string | null; deleted_rev: number | null; flight_id: string }>(
    ctx.sql,
    "SELECT doc, deleted_rev, flight_id FROM annotation_elements WHERE account_id = ? AND element_id = ?",
    [ctx.accountId, elementId],
  );

  if (doc.op === "add") {
    if (element !== null) return { reject: "element_exists" };
    const count = await first<{ n: number }>(ctx.sql, "SELECT COUNT(*) AS n FROM annotation_elements WHERE account_id = ? AND deleted_rev IS NULL", [ctx.accountId]);
    if ((count?.n ?? 0) >= SYNC_LIMITS.elementRows) return { reject: "limit_reached" };
    return {
      outcome: "applied",
      keepBody: true,
      copyBytes: utf8Bytes(JSON.stringify(doc)),
      extra: (rev) => [
        {
          sql: "INSERT INTO annotation_elements (account_id, element_id, flight_id, asset_sha256, edition, doc, created_rev, updated_rev, deleted_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)",
          params: [ctx.accountId, elementId, doc.flightId, doc.assetSha256, doc.edition, JSON.stringify(doc), rev, rev],
        },
      ],
    };
  }

  // The element is looked up by its id, so the change must name the flight the element belongs to. Otherwise a
  // change could be logged under another flight and outlive the deletion of the element's own flight.
  if (element === null || element.flight_id !== doc.flightId) return { reject: "unknown_element" };
  // A removed element stays removed. The change is stored so that it is not applied twice, and it has no effect.
  if (element.deleted_rev !== null || element.doc === null) return ignored("element_deleted");

  if (doc.op === "update") {
    // An update replaces the whole element. Set, page, edition, rotation and crop stay as created.
    const stored = JSON.parse(element.doc) as Record<string, unknown>;
    if (stored["assetSha256"] !== doc.assetSha256 || stored["edition"] !== doc.edition || stored["page"] !== doc.page || stored["setId"] !== doc.setId) {
      return { reject: "unknown_element" };
    }
    const next = JSON.stringify({ ...stored, element: doc.element });
    return {
      outcome: "applied",
      keepBody: true,
      copyBytes: utf8Bytes(next),
      extra: (rev) => [
        { sql: "UPDATE annotation_elements SET doc = ?, updated_rev = ? WHERE account_id = ? AND element_id = ?", params: [next, rev, ctx.accountId, elementId] },
      ],
    };
  }

  // Remove: the element and the earlier changes that drew it lose their content. Only the marker stays.
  return {
    outcome: "applied",
    keepBody: true,
    frees: true,
    extra: (rev) => [
      { sql: "UPDATE sync_log SET body = NULL, size = ? WHERE account_id = ? AND target_id = ? AND server_rev < ?", params: [SYNC_LIMITS.rowBytes, ctx.accountId, elementId, rev] },
      { sql: "UPDATE annotation_elements SET doc = NULL, deleted_rev = ?, updated_rev = ? WHERE account_id = ? AND element_id = ?", params: [rev, rev, ctx.accountId, elementId] },
      recomputeBytes(ctx),
    ],
  };
}

function decide(ctx: ApplyContext, change: Change): Promise<Decision> {
  switch (change.kind) {
    case "annotation": return decideAnnotation(ctx, change);
    case "flight_field": return decideFlightField(ctx, change);
    case "flight_choice":
    case "flight_choice_restore": return decideChoice(ctx, change);
    case "flight_delete": return decideFlightDelete(ctx, change);
  }
}

function logTargets(change: Change): { field: string | null; targetId: string | null } {
  switch (change.kind) {
    case "annotation": return { field: null, targetId: change.annotation.op === "add" ? change.annotation.opId : (change.annotation.targetId ?? null) };
    case "flight_field":
    case "flight_choice":
    case "flight_choice_restore": return { field: change.field, targetId: null };
    case "flight_delete": return { field: null, targetId: null };
  }
}

/**
 * Stores one change, or says why not. The decision reads the current state. The write is one atomic batch that
 * starts with a guard: it fails when the account's head moved after the reads, and the change is decided again
 * on the new state. So concurrent writers are ordered one after another, and a change is never decided on
 * state that another change has replaced. A change with the same device and `clientOpId` is stored once.
 */
export async function applyChange(ctx: ApplyContext, change: Change): Promise<ChangeResult> {
  const clientOpId = clientOpIdOf(change);
  const body = JSON.stringify(change);

  for (let attempt = 0; attempt < SYNC_LIMITS.retries; attempt++) {
    const head = await first<{ sync_rev: number; bytes_used: number }>(ctx.sql, "SELECT sync_rev, bytes_used FROM accounts WHERE id = ?", [ctx.accountId]);
    if (head === null) throw new AccountGoneError("account not found");

    const earlier = await first<{ server_rev: number; outcome: StoredOutcome }>(
      ctx.sql,
      "SELECT server_rev, outcome FROM sync_log WHERE account_id = ? AND device_id = ? AND client_op_id = ?",
      [ctx.accountId, ctx.deviceId, clientOpId],
    );
    if (earlier !== null) return { clientOpId, outcome: "duplicate", serverRev: earlier.server_rev, originalOutcome: earlier.outcome };

    const decision = await decide(ctx, change);
    if ("reject" in decision) return { clientOpId, outcome: "rejected", reason: decision.reject };
    // Every stored change costs bytes, even one that is ignored, so a change cannot be stored for free. A change
    // that deletes content may use the reserve, so an account at its limit can still free space.
    const size = storedSize(decision.keepBody ? body : null, decision.copyBytes ?? 0);
    const ceiling = SYNC_LIMITS.bytesPerAccount + (decision.frees === true ? SYNC_LIMITS.freeingReserveBytes : 0);
    if (head.bytes_used + size > ceiling) return { clientOpId, outcome: "rejected", reason: "limit_reached" };

    const rev = head.sync_rev + 1;
    const { field, targetId } = logTargets(change);
    try {
      await ctx.sql.batch([
        // Fails, and rolls the batch back, when another write moved the head since it was read.
        {
          sql: "INSERT INTO sync_guard (ok) SELECT NULL WHERE (SELECT sync_rev FROM accounts WHERE id = ?) <> ?",
          params: [ctx.accountId, head.sync_rev],
        },
        { sql: "UPDATE accounts SET sync_rev = ?, bytes_used = bytes_used + ? WHERE id = ?", params: [rev, size, ctx.accountId] },
        {
          sql: "INSERT INTO sync_log (account_id, server_rev, device_id, client_op_id, kind, flight_id, field, target_id, outcome, reason, applied_rev, body, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          params: [
            ctx.accountId, rev, ctx.deviceId, clientOpId, change.kind, flightIdOf(change), field, targetId,
            decision.outcome, decision.reason ?? null, decision.appliedRev ?? null, decision.keepBody ? body : null, size,
          ],
        },
        ...(decision.extra?.(rev) ?? []),
      ]);
    } catch (error) {
      if (error instanceof SqlConstraintError) continue; // raced, or the same change was stored meanwhile: decide again
      throw error;
    }
    return {
      clientOpId,
      outcome: decision.outcome,
      serverRev: rev,
      ...(decision.reason === undefined ? {} : { reason: decision.reason }),
    };
  }
  throw new SyncBusyError("too many concurrent writes");
}
