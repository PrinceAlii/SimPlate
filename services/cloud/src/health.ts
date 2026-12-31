import type { EnvironmentName } from "./env";
import type { DatabaseProbe } from "./ports";

export interface HealthBody {
  status: "ok" | "unavailable";
  service: "simplate-cloud";
  environment: EnvironmentName;
  checks: { database: "ok" | "unavailable" };
}

/** Operator-facing JSON. It carries no user content and no error detail. */
export async function health(environment: EnvironmentName, db: DatabaseProbe): Promise<Response> {
  const databaseOk = await db.ping();
  const body: HealthBody = {
    status: databaseOk ? "ok" : "unavailable",
    service: "simplate-cloud",
    environment,
    checks: { database: databaseOk ? "ok" : "unavailable" },
  };
  return Response.json(body, {
    status: databaseOk ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
