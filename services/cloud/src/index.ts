import { d1Probe } from "./adapters/d1";
import type { Env } from "./env";
import { health } from "./health";
import { accountsRoute } from "./routes/accounts";
import { matchRoute } from "./routes/match";
import { providersRoute } from "./routes/providers";
import { relayRoute } from "./routes/relay";
import { syncRoute } from "./routes/sync";

export { MatchBudget } from "./match/budget-object";
export { ProviderGate } from "./providers/gate-object";
export { PairRelay } from "./relay/pair-relay";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/health") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
      }
      return health(env.ENVIRONMENT, d1Probe(env.DB));
    }
    if (pathname.startsWith("/relay/v1/")) return relayRoute(request, env);
    if (pathname === "/v1/match/rank") return matchRoute(request, env);
    if (pathname.startsWith("/v1/providers/")) return providersRoute(request, env);
    if (pathname.startsWith("/v1/auth/") || pathname === "/v1/account" || pathname.startsWith("/v1/account/")) return accountsRoute(request, env);
    if (pathname.startsWith("/v1/sync/")) return syncRoute(request, env);
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
