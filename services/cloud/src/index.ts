import { d1Probe } from "./adapters/d1";
import type { Env } from "./env";
import { health } from "./health";

export { PairRelay } from "./relay";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/health") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
      }
      return health(env.ENVIRONMENT, d1Probe(env.DB));
    }
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
