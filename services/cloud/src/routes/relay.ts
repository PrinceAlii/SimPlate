import { memoryRateLimiter } from "../adapters/memory-rate-limiter";
import { clientKey } from "../client";
import type { Env } from "../env";
import { errorResponse } from "../errors";
import type { RateLimiter } from "../match/ports";
import { DEVICE_ID, PAIR_ID, sha256Hex } from "../relay/protocol";

const ROUTE = /^\/relay\/v1\/pairs\/([^/]+)(?:\/(bridge)|\/devices\/([^/]+)(?:\/(channel))?)?$/;

// Claiming a pair needs no credential, and each new pair id creates a Durable Object. The limit is per client:
// a burst of 5, then one claim a minute. A repeated claim of an existing pair counts too, because the Worker
// cannot tell it apart before the object answers. One isolate counts on its own (see the README).
//
// Every other relay request also starts a Durable Object for any well-formed pair id, even though it stores
// nothing, and the Worker cannot tell a valid credential from a random one. They share a second, larger limit
// per client: a burst of 60, then one a second. It is sized for a bridge and 16 devices behind one address
// reconnecting together. A flood from one address can therefore delay that address's own requests, and no other.
const defaultLimiter = memoryRateLimiter([
  { keyPrefix: "pair-create:client:", bucket: { capacity: 5, refillPerSecond: 1 / 60 } },
  { keyPrefix: "relay:client:", bucket: { capacity: 60, refillPerSecond: 1 } },
]);

/**
 * Forwards /relay/v1/... to the pair's Durable Object. The Worker checks only
 * the shape of the path, the method and the per-client limits. Authentication
 * is the object's job.
 *
 *   PUT    /relay/v1/pairs/{pairId}                        claim a pair (limited per client, tighter)
 *   DELETE /relay/v1/pairs/{pairId}                        remove the pair
 *   GET    /relay/v1/pairs/{pairId}/bridge                 bridge uplink (WebSocket)
 *   PUT    /relay/v1/pairs/{pairId}/devices/{deviceId}     enroll or renew a device
 *   DELETE /relay/v1/pairs/{pairId}/devices/{deviceId}     revoke a device
 *   GET    /relay/v1/pairs/{pairId}/devices/{deviceId}/channel   device channel (WebSocket)
 *
 * A path that cannot name a pair never reaches a Durable Object. A request over
 * its client's limit never reaches one either. The object is told which client
 * sent the request by a hash of the pair id and the client address in
 * `x-relay-src`, which replaces any value the client sent. The object uses it to
 * throttle failed credentials per source and never stores or logs it.
 */
export async function relayRoute(request: Request, env: Env, limiter: RateLimiter = defaultLimiter): Promise<Response> {
  const match = ROUTE.exec(new URL(request.url).pathname);
  const pairId = match?.[1];
  const deviceId = match?.[3];
  if (match === null || pairId === undefined || !PAIR_ID.test(pairId)) return new Response(null, { status: 404 });
  if (deviceId !== undefined && !DEVICE_ID.test(deviceId)) return new Response(null, { status: 404 });

  const isClaim = request.method === "PUT" && match[2] === undefined && deviceId === undefined;
  const client = clientKey(request);
  const decision = await limiter.check([isClaim ? `pair-create:client:${client}` : `relay:client:${client}`]);
  if (!decision.allowed) {
    return errorResponse(429, "rate_limited", { headers: { "retry-after": String(Math.max(1, decision.retryAfterSeconds)) } });
  }

  const headers = new Headers(request.headers);
  headers.set("x-relay-ref", (await sha256Hex(`simplate-relay-log:${pairId}`)).slice(0, 16));
  headers.set("x-relay-src", (await sha256Hex(`simplate-relay-src:${pairId}:${client}`)).slice(0, 16));
  const stub = env.PAIR_RELAY.get(env.PAIR_RELAY.idFromName(pairId));
  return stub.fetch(new Request(request, { headers }));
}
