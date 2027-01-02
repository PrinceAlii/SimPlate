import { SqlConstraintError, type SqlDatabase, type SqlStatement } from "../sql";

function rethrow(error: unknown): never {
  if (error instanceof Error && /constraint failed|SQLITE_CONSTRAINT/i.test(`${error.message} ${error.cause instanceof Error ? error.cause.message : ""}`)) {
    throw new SqlConstraintError("constraint");
  }
  throw error;
}

export function d1Sql(db: D1Database): SqlDatabase {
  const prepare = (statement: SqlStatement): D1PreparedStatement => db.prepare(statement.sql).bind(...(statement.params ?? []));
  return {
    async all<T>(sql: string, params: readonly (string | number | null)[] = []): Promise<T[]> {
      try {
        return (await prepare({ sql, params }).all<T>()).results;
      } catch (error) {
        return rethrow(error);
      }
    },
    async run(sql: string, params: readonly (string | number | null)[] = []): Promise<number> {
      try {
        return (await prepare({ sql, params }).run()).meta.changes;
      } catch (error) {
        return rethrow(error);
      }
    },
    async batch(statements: readonly SqlStatement[]): Promise<void> {
      if (statements.length === 0) return;
      try {
        await db.batch(statements.map(prepare));
      } catch (error) {
        rethrow(error);
      }
    },
  };
}
