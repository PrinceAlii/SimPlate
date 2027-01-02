/**
 * Provider-neutral SQL port for accounts and sync. Statements use the SQLite dialect. D1 implements it in
 * `adapters/d1-sql.ts`. A move to Postgres (DR-0008) replaces the adapter and translates the statements.
 */
export type SqlValue = string | number | null;

export interface SqlStatement {
  readonly sql: string;
  readonly params?: readonly SqlValue[];
}

/** A statement broke a constraint: a duplicate key, a NOT NULL or a foreign key. Nothing was written. */
export class SqlConstraintError extends Error {}

export interface SqlDatabase {
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  /** Runs one statement and returns the number of rows it changed. */
  run(sql: string, params?: readonly SqlValue[]): Promise<number>;
  /** Runs the statements in order as one atomic unit. Rejects, with nothing written, when any statement fails. */
  batch(statements: readonly SqlStatement[]): Promise<void>;
}

export async function first<T>(db: SqlDatabase, sql: string, params?: readonly SqlValue[]): Promise<T | null> {
  return (await db.all<T>(sql, params))[0] ?? null;
}
