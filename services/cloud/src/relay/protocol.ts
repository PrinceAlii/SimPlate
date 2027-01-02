/**
 * Relay wire rules that do not depend on the end-to-end protocol (DR-0003).
 *
 * The relay moves binary WebSocket messages. It never reads a payload. The
 * only structure it knows is a routing header on frames that travel between the
 * bridge and the relay:
 *
 *   byte 0        length n of the device id, 0 to 64
 *   bytes 1..n    device id, ASCII
 *   bytes n+1..   payload, at least one byte, opaque
 *
 * Bridge to relay: n = 0 sends the payload to every connected device, n > 0 to
 * that device. Relay to bridge: n is always > 0 and names the sending device.
 * Device sockets carry the payload with no header.
 *
 * Text messages are control notices from the relay (presence only). Clients
 * send no text except the keepalive "ping", which the runtime answers with
 * "pong" without waking the object.
 */
export const SUBPROTOCOL = "simplate-relay.v1";
export const BEARER_PREFIX = "bearer.";

export const MAX_FRAME_BYTES = 64 * 1024;
export const MAX_DEVICES = 16;
export const MAX_TOMBSTONES = 32;

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_CREDENTIAL_TTL_S = 30 * 24 * 60 * 60;
export const MIN_CREDENTIAL_TTL_S = 60;
export const MAX_CREDENTIAL_TTL_S = 90 * 24 * 60 * 60;
/** A pair whose bridge never connected is deleted after this long. */
export const UNCLAIMED_PAIR_TTL_MS = 60 * 60 * 1000;
/** A pair with no bridge activity is deleted after this long. */
export const IDLE_PAIR_TTL_MS = 30 * DAY_MS;
/** A revoked device record stays this long so the device learns it was revoked. */
export const TOMBSTONE_TTL_MS = 30 * DAY_MS;

export const PAIR_ID = /^[A-Za-z0-9_-]{22,64}$/;
export const DEVICE_ID = /^[A-Za-z0-9_-]{6,64}$/;
/** 32 random bytes encode to 43 base64url characters. */
export const TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
export const HASH_HEX = /^[a-f0-9]{64}$/;

/**
 * Application close codes (4000 to 4999 are private use). The reason string is
 * the error code from the errors contract, so a client maps it to authored text.
 */
export const CLOSE = {
  revoked: { code: 4001, reason: "device_revoked" },
  notApproved: { code: 4002, reason: "device_not_approved" },
  rateLimited: { code: 4003, reason: "rate_limited" },
} as const;

export const STANDARD_CLOSE = { normal: 1000, protocol: 1002, unsupported: 1003, tooBig: 1009 } as const;

export type FrameFromBridge = { target: string | null; payload: Uint8Array };

/** Returns undefined when the frame is malformed. */
export function decodeBridgeFrame(data: ArrayBuffer): FrameFromBridge | undefined {
  const bytes = new Uint8Array(data);
  if (bytes.byteLength < 2) return undefined;
  const idLength = bytes[0] ?? 0;
  if (idLength > 64 || bytes.byteLength < 1 + idLength + 1) return undefined;
  const payload = bytes.subarray(1 + idLength);
  if (idLength === 0) return { target: null, payload };
  let target = "";
  for (let i = 1; i <= idLength; i++) target += String.fromCharCode(bytes[i] ?? 0);
  if (!DEVICE_ID.test(target)) return undefined;
  return { target, payload };
}

export function encodeFrameToBridge(deviceId: string, payload: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(1 + deviceId.length + payload.byteLength);
  out[0] = deviceId.length;
  for (let i = 0; i < deviceId.length; i++) out[1 + i] = deviceId.charCodeAt(i);
  out.set(new Uint8Array(payload), 1 + deviceId.length);
  return out.buffer;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares two strings without returning early at the first difference. */
export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/**
 * Reads the credential from a WebSocket upgrade. Browsers cannot set headers
 * on a WebSocket, so the token travels as a subprotocol (`bearer.<token>`)
 * next to `simplate-relay.v1`. Other clients may send `Authorization: Bearer`.
 * Tokens never go in the URL, which proxies and logs record.
 */
export function readCredential(headers: Headers): { token: string | null; offeredSubprotocol: boolean } {
  const offered = (headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  const offeredSubprotocol = offered.includes(SUBPROTOCOL);
  const fromProtocol = offered.find((p) => p.startsWith(BEARER_PREFIX));
  if (fromProtocol !== undefined) return { token: fromProtocol.slice(BEARER_PREFIX.length), offeredSubprotocol };
  const auth = headers.get("authorization");
  const match = auth === null ? null : /^Bearer (\S+)$/.exec(auth);
  return { token: match?.[1] ?? null, offeredSubprotocol };
}
