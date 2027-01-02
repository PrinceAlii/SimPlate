import { sha256Hex } from "../runtime";
import { first, type SqlDatabase } from "../sql";
import { CHOICE_FIELDS, DOCUMENT_FIELDS, SYNC_SCHEMA_VERSION, type AnnotationDocument, type Change, type ChoiceField, type DocumentField } from "./types";

export const PULL_LIMIT = { default: 100, max: 200 } as const;
/** Entries in one page of the flight list and of the plate list. A longer list continues with `after`. */
export const LIST_PAGE = 1000;

/** Appends to the list of a key. Copying the list for every row would make a long history quadratic. */
function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

const DOCUMENT_FIELD_LIST = DOCUMENT_FIELDS.map((f) => `'${f}'`).join(", ");

/**
 * The versions a reader needs: every revision of a choice (its history is shown), and only the current
 * revision of a document field. A note edited 100,000 times is read as one row. `alias` is the versions table.
 */
const NEEDED_VERSIONS = (alias: string): string =>
  `(${alias}.field NOT IN (${DOCUMENT_FIELD_LIST}) OR ${alias}.rev = (SELECT MAX(m.rev) FROM flight_versions m WHERE m.account_id = ${alias}.account_id AND m.flight_id = ${alias}.flight_id AND m.field = ${alias}.field))`;

type Json = Record<string, unknown>;

async function headOf(sql: SqlDatabase, accountId: string): Promise<number> {
  return (await first<{ sync_rev: number }>(sql, "SELECT sync_rev FROM accounts WHERE id = ?", [accountId]))?.sync_rev ?? 0;
}

/** Stored changes after `since`, in server revision order. Entries whose content is gone are left out. */
export async function pullChanges(sql: SqlDatabase, accountId: string, since: number, limit: number): Promise<Json> {
  const head = await headOf(sql, accountId);
  const rows = await sql.all<{ server_rev: number; device_id: string; outcome: string; reason: string | null; applied_rev: number | null; body: string }>(
    "SELECT server_rev, device_id, outcome, reason, applied_rev, body FROM sync_log WHERE account_id = ? AND server_rev > ? AND server_rev <= ? AND body IS NOT NULL ORDER BY server_rev LIMIT ?",
    [accountId, since, head, limit + 1],
  );
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    accountId,
    serverRev: head,
    nextSince: hasMore && last !== undefined ? last.server_rev : head,
    hasMore,
    entries: page.map((row) => ({
      serverRev: row.server_rev,
      outcome: row.outcome,
      ...(row.reason === null ? {} : { reason: row.reason }),
      deviceId: row.device_id,
      ...(row.applied_rev === null ? {} : { appliedRev: row.applied_rev }),
      change: JSON.parse(row.body) as Change,
    })),
  };
}

/** Flights in creation order, `LIST_PAGE` at a time. `after` is the `createdRev` of the last flight already read. */
export async function listFlights(sql: SqlDatabase, accountId: string, after: number): Promise<Json> {
  const rows = await sql.all<{ flight_id: string; created_rev: number; deleted_rev: number | null; updated_rev: number; title: string | null }>(
    `SELECT f.flight_id, f.created_rev, f.deleted_rev, f.updated_rev,
       (SELECT v.value FROM flight_versions v WHERE v.account_id = f.account_id AND v.flight_id = f.flight_id AND v.field = 'title' ORDER BY v.rev DESC LIMIT 1) AS title
     FROM flights f WHERE f.account_id = ? AND f.created_rev > ? ORDER BY f.created_rev LIMIT ?`,
    [accountId, after, LIST_PAGE + 1],
  );
  const hasMore = rows.length > LIST_PAGE;
  const page = rows.slice(0, LIST_PAGE);
  const last = page[page.length - 1];
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    serverRev: await headOf(sql, accountId),
    hasMore,
    ...(hasMore && last !== undefined ? { nextAfter: last.created_rev } : {}),
    flights: page.map((r) => ({
      flightId: r.flight_id,
      deleted: r.deleted_rev !== null,
      updatedRev: r.updated_rev,
      ...(r.deleted_rev === null && r.title !== null ? { title: JSON.parse(r.title) as string } : {}),
    })),
  };
}

interface VersionRow {
  field: string;
  rev: number;
  value: string;
  device_id: string;
  at: string;
  restored_from_rev: number | null;
}

/** One flight as the service holds it, or null when the account has no such flight. */
export async function getFlight(sql: SqlDatabase, accountId: string, flightId: string): Promise<Json | null> {
  const flight = await first<{ created_rev: number; updated_rev: number; deleted_rev: number | null }>(
    sql,
    "SELECT created_rev, updated_rev, deleted_rev FROM flights WHERE account_id = ? AND flight_id = ?",
    [accountId, flightId],
  );
  if (flight === null) return null;
  const base: Json = { schemaVersion: SYNC_SCHEMA_VERSION, flightId, deleted: flight.deleted_rev !== null, createdRev: flight.created_rev, updatedRev: flight.updated_rev };
  if (flight.deleted_rev !== null) return { ...base, deletedRev: flight.deleted_rev };

  const versions = await sql.all<VersionRow>(
    `SELECT v.field, v.rev, v.value, v.device_id, v.at, v.restored_from_rev FROM flight_versions v
     WHERE v.account_id = ? AND v.flight_id = ? AND ${NEEDED_VERSIONS("v")} ORDER BY v.field, v.rev`,
    [accountId, flightId],
  );
  const byField = new Map<string, VersionRow[]>();
  for (const v of versions) push(byField, v.field, v);

  const out: Json = base;
  for (const field of DOCUMENT_FIELDS) {
    const current = byField.get(field)?.at(-1);
    if (current !== undefined) out[field] = { value: JSON.parse(current.value) as unknown, rev: current.rev, at: current.at, deviceId: current.device_id };
  }
  const choices: Json = {};
  for (const field of CHOICE_FIELDS) {
    const rows = byField.get(field);
    const current = rows?.at(-1);
    if (rows === undefined || current === undefined) continue;
    const history = rows
      .filter((v) => v.rev < current.rev || v.restored_from_rev !== null)
      .map((v) => ({ value: JSON.parse(v.value) as string, rev: v.rev, at: v.at, ...(v.restored_from_rev === null ? {} : { restoredFromRev: v.restored_from_rev }) }));
    choices[field] = { value: JSON.parse(current.value) as string, rev: current.rev, at: current.at, deviceId: current.device_id, ...(history.length === 0 ? {} : { history }) };
  }
  if (Object.keys(choices).length > 0) out["choices"] = choices;

  const conflicts = await unresolvedConflicts(sql, accountId, flightId);
  if (conflicts.length > 0) out["conflicts"] = conflicts.map((c) => ({ serverRev: c.server_rev, field: c.field, deviceId: c.device_id }));
  return out;
}

interface ConflictRow {
  server_rev: number;
  field: DocumentField;
  device_id: string;
  body: string;
}

/**
 * Conflicts stored for a flight that no write has settled. A write settles a conflict only by naming it
 * (`resolves`), so an unrelated write to the same field does not make the text in the conflict disappear.
 */
function unresolvedConflicts(sql: SqlDatabase, accountId: string, flightId: string): Promise<ConflictRow[]> {
  return sql.all<ConflictRow>(
    `SELECT c.server_rev, c.field, c.device_id, c.body FROM sync_log c
     WHERE c.account_id = ? AND c.flight_id = ? AND c.outcome = 'conflict' AND c.body IS NOT NULL AND c.resolved_rev IS NULL
     ORDER BY c.server_rev`,
    [accountId, flightId],
  );
}

/** A position in the plate list: the last entry already read. */
export interface PlateCursor {
  flightId: string;
  assetSha256: string;
  edition: string;
}

/** Flights, document hashes and editions that have live annotations, so a device without the PDF can say so. */
export async function listPlates(sql: SqlDatabase, accountId: string, after: PlateCursor | null): Promise<Json> {
  const rows = await sql.all<{ flight_id: string; asset_sha256: string; edition: string; n: number; updated_rev: number }>(
    `SELECT flight_id, asset_sha256, edition, COUNT(*) AS n, MAX(updated_rev) AS updated_rev FROM annotation_elements
     WHERE account_id = ? AND deleted_rev IS NULL AND (? = 0 OR (flight_id, asset_sha256, edition) > (?, ?, ?))
     GROUP BY flight_id, asset_sha256, edition ORDER BY flight_id, asset_sha256, edition LIMIT ?`,
    [accountId, after === null ? 0 : 1, after?.flightId ?? "", after?.assetSha256 ?? "", after?.edition ?? "", LIST_PAGE + 1],
  );
  const hasMore = rows.length > LIST_PAGE;
  const page = rows.slice(0, LIST_PAGE);
  const last = page[page.length - 1];
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    serverRev: await headOf(sql, accountId),
    hasMore,
    ...(hasMore && last !== undefined ? { nextAfter: `${last.flight_id}|${last.asset_sha256}|${last.edition}` } : {}),
    plates: page.map((r) => ({ flightId: r.flight_id, assetSha256: r.asset_sha256, edition: r.edition, noteCount: r.n, updatedRev: r.updated_rev })),
  };
}

async function exportClientOpId(accountId: string, flightId: string, field: string, rev: number): Promise<string> {
  return `xp_${(await sha256Hex(`${accountId}|${flightId}|${field}|${rev}`)).slice(0, 24)}`;
}

/**
 * The account's own content as changes that rebuild it. It holds no chart file and no chart composite. Removed
 * annotations and deleted flights are gone from the service, so they are not here. Annotations on an asset that
 * the catalog marks `export: deny` are counted and left out. An asset with no rights row is a private import.
 */
export async function exportAccount(sql: SqlDatabase, accountId: string, exportedAt: string): Promise<Json> {
  const serverRev = await headOf(sql, accountId);
  const flights = await sql.all<{ flight_id: string }>(
    "SELECT flight_id FROM flights WHERE account_id = ? AND deleted_rev IS NULL ORDER BY created_rev",
    [accountId],
  );
  const versions = await sql.all<VersionRow & { flight_id: string }>(
    `SELECT v.flight_id, v.field, v.rev, v.value, v.device_id, v.at, v.restored_from_rev FROM flight_versions v
     JOIN flights f ON f.account_id = v.account_id AND f.flight_id = v.flight_id
     WHERE v.account_id = ? AND f.deleted_rev IS NULL AND ${NEEDED_VERSIONS("v")} ORDER BY v.flight_id, v.field, v.rev`,
    [accountId],
  );
  const grouped = new Map<string, VersionRow[]>();
  for (const v of versions) push(grouped, `${v.flight_id}|${v.field}`, v);

  const changes: Change[] = [];
  for (const { flight_id: flightId } of flights) {
    for (const field of ["route", "title", "pins", "notes"] as const satisfies readonly DocumentField[]) {
      const current = grouped.get(`${flightId}|${field}`)?.at(-1);
      if (current === undefined) continue;
      changes.push({
        kind: "flight_field",
        clientOpId: await exportClientOpId(accountId, flightId, field, current.rev),
        flightId,
        at: current.at,
        field,
        baseRev: 0,
        value: JSON.parse(current.value) as unknown,
      });
    }
    for (const field of CHOICE_FIELDS satisfies readonly ChoiceField[]) {
      // Every kept revision, oldest first, so that importing rebuilds the history.
      for (const v of grouped.get(`${flightId}|${field}`) ?? []) {
        changes.push({
          kind: "flight_choice",
          clientOpId: await exportClientOpId(accountId, flightId, field, v.rev),
          flightId,
          at: v.at,
          field,
          value: JSON.parse(v.value) as string,
        });
      }
    }
  }

  const elements = await sql.all<{ doc: string; asset_sha256: string; denied: number }>(
    `SELECT e.doc, e.asset_sha256, (r.export = 'deny') AS denied FROM annotation_elements e
     LEFT JOIN asset_rights r ON r.asset_sha256 = e.asset_sha256
     WHERE e.account_id = ? AND e.deleted_rev IS NULL AND e.doc IS NOT NULL ORDER BY e.created_rev`,
    [accountId],
  );
  const withheld = new Map<string, number>();
  for (const e of elements) {
    if (e.denied === 1) {
      withheld.set(e.asset_sha256, (withheld.get(e.asset_sha256) ?? 0) + 1);
      continue;
    }
    changes.push({ kind: "annotation", annotation: JSON.parse(e.doc) as AnnotationDocument });
  }

  const retainedConflicts: Json[] = [];
  for (const { flight_id: flightId } of flights) {
    for (const c of await unresolvedConflicts(sql, accountId, flightId)) {
      const change = JSON.parse(c.body) as { at: string; baseRev: number; value: unknown };
      retainedConflicts.push({ flightId, field: c.field, deviceId: c.device_id, at: change.at, baseRev: change.baseRev, value: change.value });
    }
  }

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    kind: "simplate_sync_export",
    exportedAt,
    accountId,
    serverRev,
    changes,
    retainedConflicts,
    withheld: [...withheld].map(([assetSha256, elementCount]) => ({ assetSha256, reason: "export_denied", elementCount })),
  };
}
