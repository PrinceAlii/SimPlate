import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/**
 * Relay stub (WP6.2). One instance per pair. It stores nothing and forwards
 * nothing yet. The Worker has no route to it until the relay is implemented.
 */
export class PairRelay extends DurableObject<Env> {
  override async fetch(_request: Request): Promise<Response> {
    return new Response(null, { status: 501 });
  }
}
