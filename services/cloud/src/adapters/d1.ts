import type { DatabaseProbe } from "../ports";

export function d1Probe(db: D1Database): DatabaseProbe {
  return {
    async ping() {
      try {
        const row = await db.prepare("SELECT 1 AS ok").first<{ ok: number }>();
        return row?.ok === 1;
      } catch {
        return false;
      }
    },
  };
}
