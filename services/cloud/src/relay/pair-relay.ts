import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { errorResponse, type ErrorCode } from "../errors";
import { hasExactKeys, isRecord, parseJson, readBodyLimited } from "../http";
import { FailureTracker, TokenBucket } from "./limits";
import { consoleRelayLog, type RelayLog, type RelayLogEvent, type RelayRole } from "./log";
import {
  CLOSE,
  DEFAULT_CREDENTIAL_TTL_S,
  DEVICE_ID,
  HASH_HEX,
  IDLE_PAIR_TTL_MS,
  MAX_CREDENTIAL_TTL_S,
  MAX_DEVICES,
  MAX_FRAME_BYTES,
  MAX_TOMBSTONES,
  MIN_CREDENTIAL_TTL_S,
  STANDARD_CLOSE,
  SUBPROTOCOL,
  TOKEN,
  TOMBSTONE_TTL_MS,
  UNCLAIMED_PAIR_TTL_MS,
  constantTimeEqual,
  decodeBridgeFrame,
  encodeFrameToBridge,
  readCredential,
  sha256Hex,
} from "./protocol";

interface PairRecord {
  /** Hashed pair reference used in diagnostics. */
  logRef: string;
  /** SHA-256 of the bridge credential. */
  bridgeHash: string;
  claimed: boolean;
  expiresAt: number;
}

/**
 * A revoked record keeps the credential hash, so a device that still holds the revoked credential can learn why
 * it was refused (403) while every other caller gets the same answer as for an unknown device (401). Records
 * written before the hash was kept have none, and answer 401.
 */
type DeviceRecord =
  | { state: "active"; hash: string; expiresAt: number }
  | { state: "revoked"; hash?: string; revokedAt: number; purgeAt: number };

/** Survives hibernation with the socket. Holds routing data only. */
interface Attachment {
  role: RelayRole;
  deviceId?: string;
  /** Credential expiry for a device socket. */
  expiresAt?: number;
  openedAt: number;
}

interface Stats {
  frames: number;
  bytesIn: number;
  bytesOut: number;
  dropped: number;
}

interface Limits {
  frames: TokenBucket;
  bytes: TokenBucket;
}

const PAIR_KEY = "pair";
const DEVICE_PREFIX = "d:";

// Rate limits. Bridge telemetry is the heavier direction.
const BRIDGE_FRAMES = { capacity: 100, perSecond: 50 };
const BRIDGE_BYTES = { capacity: 1024 * 1024, perSecond: 256 * 1024 };
const DEVICE_FRAMES = { capacity: 40, perSecond: 10 };
const DEVICE_BYTES = { capacity: 256 * 1024, perSecond: 32 * 1024 };
const OPERATIONS = { capacity: 20, perSecond: 0.5 };
// Failed credentials are counted per source address (a hash the Worker supplies), never per pair. The
// credentials are 256 bits, so the count cannot help against guessing. It only keeps one noisy source from
// costing the object work. A valid credential is never refused because of it.
const SUBJECT_FAILURES = { max: 5, windowMs: 60_000 };
const SOURCE_FAILURES = { max: 30, windowMs: 60_000 };
// Successful connects per identity. The bucket belongs to the bridge or to the device id, so it holds across
// reconnects. One connect every 6 seconds on average, with a burst of 10.
const CONNECTS = { capacity: 10, perSecond: 1 / 6 };
/** Frame and connect buckets kept per identity. Only enrolled device ids and the bridge get one. */
const MAX_IDENTITIES = 64;
const UNKNOWN_SOURCE = "unknown";
const SOURCE = /^[a-f0-9]{16}$/;
const NO_HASH = "0".repeat(64);
const MAX_CONTROL_BODY_BYTES = 1024;

const ROUTE = /^\/relay\/v1\/pairs\/([A-Za-z0-9_-]+)(?:\/(bridge)|\/devices\/([A-Za-z0-9_-]+)(?:\/(channel))?)?$/;

function sanitizedCloseCode(code: number): number {
  return code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015 ? code : STANDARD_CLOSE.normal;
}

/**
 * One instance per pair (design section 5). It authenticates the bridge and
 * each device, and forwards binary frames between them without reading them.
 *
 * Storage holds the pair record and one record per device, with credential
 * hashes only. It never holds a payload, a plaintext credential or an address.
 * Logs go through `RelayLog`, which has no field for content.
 *
 * Nothing here depends on the end-to-end protocol. A frame is bytes.
 */
export class PairRelay extends DurableObject<Env> {
  #pair: PairRecord | null = null;
  /** Kept after a purge so the closing sockets still log under the same reference. */
  #logRef: string | undefined;
  readonly #log: RelayLog = consoleRelayLog;
  /** Frame budgets per identity ("bridge" or "dev:<id>"), so a reconnect does not start a fresh one. */
  readonly #limits = new Map<string, Limits>();
  readonly #connects = new Map<string, TokenBucket>();
  readonly #stats = new WeakMap<WebSocket, Stats>();
  readonly #finished = new WeakSet<WebSocket>();
  readonly #subjectFailures = new FailureTracker(SUBJECT_FAILURES.max, SUBJECT_FAILURES.windowMs);
  readonly #sourceFailures = new FailureTracker(SOURCE_FAILURES.max, SOURCE_FAILURES.windowMs);
  #operations: TokenBucket | undefined;
  #requestRef: string | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    void ctx.blockConcurrencyWhile(async () => {
      this.#pair = (await ctx.storage.get<PairRecord>(PAIR_KEY)) ?? null;
      this.#logRef = this.#pair?.logRef;
    });
  }

  // ---------------------------------------------------------------- HTTP

  override async fetch(request: Request): Promise<Response> {
    const ref = request.headers.get("x-relay-ref");
    this.#requestRef = ref !== null && /^[a-f0-9]{16}$/.test(ref) ? ref : undefined;
    // Set by the Worker from the client address, which a client cannot override. It is passed down as an
    // argument: requests interleave at every await, so an instance field could belong to another request.
    const source = request.headers.get("x-relay-src");
    try {
      return await this.#route(request, Date.now(), source !== null && SOURCE.test(source) ? source : UNKNOWN_SOURCE);
    } catch {
      this.#emit({ event: "internal_error" });
      return errorResponse(500, "internal");
    }
  }

  /**
   * Whether `token` is the current credential of an enrolled, unexpired device of this pair. Called by the
   * Worker (over RPC) to authorize a caller of the match route. It reads only, and it says nothing about why
   * a credential was refused.
   */
  async verifyDevice(deviceId: string, token: string): Promise<boolean> {
    if (typeof deviceId !== "string" || typeof token !== "string" || !DEVICE_ID.test(deviceId) || !TOKEN.test(token)) return false;
    const presentedHash = await sha256Hex(token);
    await this.#expirePairIfDue(Date.now());
    const record = this.#pair === null ? undefined : await this.ctx.storage.get<DeviceRecord>(DEVICE_PREFIX + deviceId);
    const hashesMatch = constantTimeEqual(record?.hash ?? NO_HASH, presentedHash);
    return hashesMatch && this.#pair !== null && record?.state === "active" && record.expiresAt > Date.now();
  }

  async #route(request: Request, now: number, source: string): Promise<Response> {
    const match = ROUTE.exec(new URL(request.url).pathname);
    if (match === null) return new Response(null, { status: 404 });
    const [, , bridgeSegment, deviceId, channelSegment] = match;
    await this.#expirePairIfDue(now);

    if (bridgeSegment !== undefined) {
      return request.method === "GET" ? this.#connectBridge(request, now, source) : methodNotAllowed("GET");
    }
    if (deviceId !== undefined && channelSegment !== undefined) {
      return request.method === "GET" ? this.#connectDevice(request, deviceId, now, source) : methodNotAllowed("GET");
    }
    if (deviceId !== undefined) {
      if (!DEVICE_ID.test(deviceId)) return new Response(null, { status: 404 });
      if (request.method === "PUT") return this.#enrollDevice(request, deviceId, now, source);
      if (request.method === "DELETE") return this.#revokeDevice(request, deviceId, now, source);
      return methodNotAllowed("PUT, DELETE");
    }
    if (request.method === "PUT") return this.#claimPair(request, now, source);
    if (request.method === "DELETE") return this.#removePair(request, now, source);
    return methodNotAllowed("PUT, DELETE");
  }

  /** First claim of a pair id. Repeating it with the same hash changes nothing. */
  async #claimPair(request: Request, now: number, source: string): Promise<Response> {
    const body = await readJsonBody(request);
    if (body === undefined || !hasExactKeys(body, ["bridgeCredentialHash"])) return errorResponse(400, "internal");
    const hash = body.bridgeCredentialHash;
    if (typeof hash !== "string" || !HASH_HEX.test(hash)) return errorResponse(400, "internal");

    if (this.#pair !== null) {
      if (constantTimeEqual(this.#pair.bridgeHash, hash)) return Response.json({ created: false }, { headers: NO_STORE });
      return this.#deny("permission_denied", 403, "bridge", source, "bridge", now);
    }
    const ref = this.#requestRef;
    if (ref === undefined) return errorResponse(400, "internal");
    this.#pair = { logRef: ref, bridgeHash: hash, claimed: false, expiresAt: now + UNCLAIMED_PAIR_TTL_MS };
    this.#logRef = ref;
    await this.ctx.storage.put(PAIR_KEY, this.#pair);
    await this.#schedule();
    this.#emit({ event: "pair_created" });
    return Response.json({ created: true }, { status: 201, headers: NO_STORE });
  }

  async #removePair(request: Request, now: number, source: string): Promise<Response> {
    const denied = await this.#authorizeBridge(readCredential(request.headers).token, now, true, source);
    if (denied !== null) return denied;
    await this.#purgePair("pair_removed");
    return new Response(null, { status: 204, headers: NO_STORE });
  }

  async #enrollDevice(request: Request, deviceId: string, now: number, source: string): Promise<Response> {
    const denied = await this.#authorizeBridge(readCredential(request.headers).token, now, true, source);
    if (denied !== null) return denied;
    const body = await readJsonBody(request);
    if (body === undefined || !hasExactKeys(body, ["credentialHash"], ["ttlSeconds"])) return errorResponse(400, "internal");
    const { credentialHash, ttlSeconds = DEFAULT_CREDENTIAL_TTL_S } = body;
    if (typeof credentialHash !== "string" || !HASH_HEX.test(credentialHash)) return errorResponse(400, "internal");
    if (
      typeof ttlSeconds !== "number" ||
      !Number.isInteger(ttlSeconds) ||
      ttlSeconds < MIN_CREDENTIAL_TTL_S ||
      ttlSeconds > MAX_CREDENTIAL_TTL_S
    ) {
      return errorResponse(400, "internal");
    }

    const records = await this.#deviceRecords();
    const existing = records.get(deviceId);
    const active = [...records.values()].filter((r) => r.state === "active").length;
    if (existing?.state !== "active" && active >= MAX_DEVICES) return errorResponse(409, "internal");

    const expiresAt = now + ttlSeconds * 1000;
    await this.ctx.storage.put<DeviceRecord>(DEVICE_PREFIX + deviceId, { state: "active", hash: credentialHash, expiresAt });
    if (existing?.state === "active" && !constantTimeEqual(existing.hash, credentialHash)) {
      this.#closeDevice(deviceId, CLOSE.notApproved);
    }
    await this.#schedule();
    this.#emit({ event: "device_enrolled", role: "device" });
    return Response.json({ expiresAt: new Date(expiresAt).toISOString() }, { status: existing?.state === "active" ? 200 : 201, headers: NO_STORE });
  }

  /** Deletes the credential, closes the device's sockets and records the revocation. */
  async #revokeDevice(request: Request, deviceId: string, now: number, source: string): Promise<Response> {
    const denied = await this.#authorizeBridge(readCredential(request.headers).token, now, true, source);
    if (denied !== null) return denied;
    const existing = await this.ctx.storage.get<DeviceRecord>(DEVICE_PREFIX + deviceId);
    if (existing !== undefined) {
      await this.ctx.storage.put<DeviceRecord>(DEVICE_PREFIX + deviceId, {
        state: "revoked",
        ...(existing.hash === undefined ? {} : { hash: existing.hash }),
        revokedAt: now,
        purgeAt: now + TOMBSTONE_TTL_MS,
      });
      await this.#trimTombstones();
    }
    this.#closeDevice(deviceId, CLOSE.revoked);
    await this.#schedule();
    if (existing !== undefined) this.#emit({ event: "device_revoked", role: "device" });
    return new Response(null, { status: 204, headers: NO_STORE });
  }

  // ----------------------------------------------------------- WebSocket

  async #connectBridge(request: Request, now: number, source: string): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const credential = readCredential(request.headers);
    if (!credential.offeredSubprotocol) return errorResponse(400, "internal");
    const denied = await this.#authorizeBridge(credential.token, now, false, source);
    if (denied !== null) return denied;
    const pair = this.#pair;
    if (pair === null) return errorResponse(401, "permission_denied");
    if (!this.#takeConnect("bridge", Date.now())) return this.#rateLimited(this.#connectWait("bridge"), "bridge");

    for (const old of this.ctx.getWebSockets("bridge")) this.#closeSocket(old, STANDARD_CLOSE.normal, "");
    pair.claimed = true;
    pair.expiresAt = now + IDLE_PAIR_TTL_MS;
    await this.ctx.storage.put(PAIR_KEY, pair);
    await this.#schedule();

    const { response, server } = this.#accept(["bridge"], { role: "bridge", openedAt: now });
    for (const peer of this.#openSockets("device")) {
      const id = (peer.deserializeAttachment() as Attachment | null)?.deviceId;
      if (id !== undefined) this.#sendControl(server, { type: "device", deviceId: id, online: true });
    }
    this.#announceBridge();
    return response;
  }

  async #connectDevice(request: Request, deviceId: string, now: number, source: string): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const credential = readCredential(request.headers);
    if (!credential.offeredSubprotocol || !DEVICE_ID.test(deviceId)) return errorResponse(400, "internal");

    const subject = `${source}|device:${deviceId}`;
    const token = credential.token !== null && TOKEN.test(credential.token) ? credential.token : null;
    const presentedHash = await sha256Hex(token ?? "");
    // The record is read after the hash, and nothing below awaits before the socket is accepted. A revoke that
    // ran while the hash was computed is visible here, and one that runs later finds the open socket and closes it.
    const record = this.#pair === null ? undefined : await this.ctx.storage.get<DeviceRecord>(DEVICE_PREFIX + deviceId);
    const current = Date.now();
    const hashesMatch = constantTimeEqual(record?.hash ?? NO_HASH, presentedHash);
    const holdsCredential = token !== null && this.#pair !== null && hashesMatch;
    // Whoever does not hold the credential gets the same answer for a revoked, an expired and an unknown device.
    if (!holdsCredential || record === undefined) return this.#deny("device_not_approved", 401, "device", subject, source, current);
    if (record.state === "revoked") return this.#deny("device_revoked", 403, "device", subject, source, current);
    if (record.expiresAt <= current) return this.#deny("device_not_approved", 401, "device", subject, source, current);
    if (!this.#takeConnect(`dev:${deviceId}`, current)) return this.#rateLimited(this.#connectWait(`dev:${deviceId}`), "device");
    this.#subjectFailures.reset(subject);

    this.#closeDevice(deviceId, { code: STANDARD_CLOSE.normal, reason: "" });
    const { response, server } = this.#accept([`dev:${deviceId}`], { role: "device", deviceId, expiresAt: record.expiresAt, openedAt: current });
    this.#sendControl(server, { type: "bridge", online: this.#openSockets("bridge").length > 0 });
    this.#notifyBridge(deviceId);
    return response;
  }

  #accept(tags: string[], attachment: Attachment): { response: Response; server: WebSocket } {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment(attachment);
    this.#emit({ event: "session_opened", role: attachment.role });
    const response = new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": SUBPROTOCOL } });
    return { response, server };
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const now = Date.now();
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment === null) {
      this.#closeSocket(ws, STANDARD_CLOSE.protocol, "");
      return;
    }
    if (typeof message === "string") {
      this.#protocolError(ws, STANDARD_CLOSE.unsupported);
      return;
    }
    if (message.byteLength > MAX_FRAME_BYTES) {
      this.#protocolError(ws, STANDARD_CLOSE.tooBig);
      return;
    }
    if (attachment.expiresAt !== undefined && attachment.expiresAt <= now) {
      this.#closeSocket(ws, CLOSE.notApproved.code, CLOSE.notApproved.reason);
      return;
    }
    if (!this.#allow(attachment, message.byteLength, now)) {
      this.#emit({ event: "rate_limited", role: attachment.role, code: "rate_limited" });
      this.#closeSocket(ws, CLOSE.rateLimited.code, CLOSE.rateLimited.reason);
      return;
    }
    const stats = this.#statsFor(ws);
    stats.frames += 1;
    stats.bytesIn += message.byteLength;

    if (attachment.role === "device") {
      const id = attachment.deviceId;
      const bridge = this.#openSockets("bridge").at(0);
      if (id === undefined || bridge === undefined) {
        stats.dropped += 1;
        return;
      }
      this.#forward(bridge, encodeFrameToBridge(id, message), stats);
      return;
    }

    const frame = decodeBridgeFrame(message);
    if (frame === undefined) {
      this.#protocolError(ws, STANDARD_CLOSE.protocol);
      return;
    }
    const targets =
      frame.target === null
        ? this.#openSockets("device")
        : this.ctx.getWebSockets(`dev:${frame.target}`).filter((s) => s.readyState === WebSocket.OPEN);
    if (targets.length === 0) stats.dropped += 1;
    for (const target of targets) this.#forward(target, frame.payload.slice(), stats);
  }

  override webSocketClose(ws: WebSocket, code: number): void {
    this.#closeSocket(ws, sanitizedCloseCode(code), "");
  }

  override webSocketError(ws: WebSocket): void {
    this.#closeSocket(ws, STANDARD_CLOSE.normal, "");
  }

  #forward(target: WebSocket, data: ArrayBuffer | Uint8Array, source: Stats): void {
    try {
      target.send(data);
      this.#statsFor(target).bytesOut += data.byteLength;
    } catch {
      source.dropped += 1;
    }
  }

  /** Charges the identity's frame and byte budgets. They outlive the socket, so reconnecting does not refill them. */
  #allow(attachment: Attachment, bytes: number, now: number): boolean {
    const identity = attachment.role === "bridge" ? "bridge" : `dev:${attachment.deviceId ?? ""}`;
    let limits = this.#limits.get(identity);
    if (limits === undefined) {
      const [frames, byteLimit] = attachment.role === "bridge" ? [BRIDGE_FRAMES, BRIDGE_BYTES] : [DEVICE_FRAMES, DEVICE_BYTES];
      limits = {
        frames: new TokenBucket(frames.capacity, frames.perSecond, now),
        bytes: new TokenBucket(byteLimit.capacity, byteLimit.perSecond, now),
      };
      remember(this.#limits, identity, limits);
    }
    return limits.frames.take(1, now) && limits.bytes.take(bytes, now);
  }

  /** Spends one connect for the identity. */
  #takeConnect(identity: string, now: number): boolean {
    let bucket = this.#connects.get(identity);
    if (bucket === undefined) {
      bucket = new TokenBucket(CONNECTS.capacity, CONNECTS.perSecond, now);
      remember(this.#connects, identity, bucket);
    }
    return bucket.take(1, now);
  }

  #connectWait(identity: string): number {
    return this.#connects.get(identity)?.secondsUntilAvailable() ?? 1;
  }

  #protocolError(ws: WebSocket, code: number): void {
    const role = (ws.deserializeAttachment() as Attachment | null)?.role;
    this.#emit({ event: "protocol_error", ...(role === undefined ? {} : { role }) });
    this.#closeSocket(ws, code, "");
  }

  /** Closes once, logs the session totals and updates presence for the other side. */
  #closeSocket(ws: WebSocket, code: number, reason: string): void {
    if (this.#finished.has(ws)) return;
    this.#finished.add(ws);
    const attachment = ws.deserializeAttachment() as Attachment | null;
    try {
      ws.close(code, reason);
    } catch {
      // Already closed by the peer.
    }
    if (attachment === null) return;
    const stats = this.#statsFor(ws);
    this.#emit({
      event: "session_closed",
      role: attachment.role,
      frames: stats.frames,
      bytesIn: stats.bytesIn,
      bytesOut: stats.bytesOut,
      dropped: stats.dropped,
      ms: Math.max(0, Date.now() - attachment.openedAt),
    });
    if (attachment.role === "device" && attachment.deviceId !== undefined) this.#notifyBridge(attachment.deviceId);
    else if (attachment.role === "bridge") {
      this.#announceBridge();
      this.ctx.waitUntil(this.#touchPair());
    }
  }

  /** Restarts the idle clock when the bridge disconnects. */
  async #touchPair(): Promise<void> {
    const pair = this.#pair;
    if (pair === null || !pair.claimed) return;
    pair.expiresAt = Date.now() + IDLE_PAIR_TTL_MS;
    await this.ctx.storage.put(PAIR_KEY, pair);
    await this.#schedule();
  }

  #closeDevice(deviceId: string, close: { code: number; reason: string }): void {
    for (const ws of this.ctx.getWebSockets(`dev:${deviceId}`)) this.#closeSocket(ws, close.code, close.reason);
  }

  #openSockets(role: RelayRole): WebSocket[] {
    const sockets = role === "bridge" ? this.ctx.getWebSockets("bridge") : this.ctx.getWebSockets().filter((ws) => this.ctx.getTags(ws).some((t) => t.startsWith("dev:")));
    return sockets.filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  #notifyBridge(deviceId: string): void {
    const online = this.ctx.getWebSockets(`dev:${deviceId}`).some((ws) => ws.readyState === WebSocket.OPEN);
    for (const bridge of this.#openSockets("bridge")) this.#sendControl(bridge, { type: "device", deviceId, online });
  }

  #announceBridge(): void {
    const online = this.#openSockets("bridge").length > 0;
    for (const device of this.#openSockets("device")) this.#sendControl(device, { type: "bridge", online });
  }

  #sendControl(ws: WebSocket, notice: { type: "bridge"; online: boolean } | { type: "device"; deviceId: string; online: boolean }): void {
    try {
      ws.send(JSON.stringify(notice));
    } catch {
      // The peer is gone. Its close handler runs separately.
    }
  }

  #statsFor(ws: WebSocket): Stats {
    let stats = this.#stats.get(ws);
    if (stats === undefined) {
      stats = { frames: 0, bytesIn: 0, bytesOut: 0, dropped: 0 };
      this.#stats.set(ws, stats);
    }
    return stats;
  }

  // ---------------------------------------------------------------- auth

  /**
   * Returns null when the bridge credential is valid, or the response to send. A valid credential is accepted
   * whatever the source has done before. Only a failure is throttled, and only for its own source.
   */
  async #authorizeBridge(token: string | null, now: number, operation: boolean, source: string): Promise<Response | null> {
    const valid = token !== null && TOKEN.test(token);
    const hash = await sha256Hex(valid ? token : "");
    // Read after the hash, for the same reason as in #connectDevice.
    const pair = this.#pair;
    if (pair === null || !valid || !constantTimeEqual(pair.bridgeHash, hash)) {
      return this.#deny("permission_denied", 401, "bridge", `${source}|bridge`, source, Date.now());
    }
    this.#subjectFailures.reset(`${source}|bridge`);
    if (operation) {
      this.#operations ??= new TokenBucket(OPERATIONS.capacity, OPERATIONS.perSecond, now);
      if (!this.#operations.take(1, now)) return this.#rateLimited(this.#operations.secondsUntilAvailable(), "bridge");
    }
    return null;
  }

  /**
   * Answers a request that did not present a valid credential. The source is blocked for the rest of the window
   * after enough failures, and a blocked source gets 429 instead of the reason.
   */
  #deny(code: ErrorCode, status: number, role: RelayRole, subject: string, source: string, now: number): Response {
    const wait = Math.max(this.#subjectFailures.retryAfterSeconds(subject, now), this.#sourceFailures.retryAfterSeconds(source, now));
    if (wait > 0) return this.#rateLimited(wait, role);
    this.#subjectFailures.record(subject, now);
    this.#sourceFailures.record(source, now);
    this.#emit({ event: "connect_rejected", role, code });
    return errorResponse(status, code);
  }

  #rateLimited(retryAfterSeconds: number, role: RelayRole): Response {
    this.#emit({ event: "rate_limited", role, code: "rate_limited" });
    return errorResponse(429, "rate_limited", { headers: { "retry-after": String(retryAfterSeconds) } });
  }

  // ------------------------------------------------------------- storage

  async #deviceRecords(): Promise<Map<string, DeviceRecord>> {
    const raw = await this.ctx.storage.list<DeviceRecord>({ prefix: DEVICE_PREFIX });
    return new Map([...raw].map(([key, record]) => [key.slice(DEVICE_PREFIX.length), record]));
  }

  async #trimTombstones(): Promise<void> {
    const revoked = [...(await this.#deviceRecords())].filter(
      (entry): entry is [string, Extract<DeviceRecord, { state: "revoked" }>] => entry[1].state === "revoked",
    );
    if (revoked.length <= MAX_TOMBSTONES) return;
    revoked.sort((a, b) => a[1].revokedAt - b[1].revokedAt);
    await this.ctx.storage.delete(revoked.slice(0, revoked.length - MAX_TOMBSTONES).map(([id]) => DEVICE_PREFIX + id));
  }

  async #expirePairIfDue(now: number): Promise<void> {
    if (this.#pair !== null && this.#pair.expiresAt <= now && this.#openSockets("bridge").length === 0) {
      await this.#purgePair("pair_expired");
    }
  }

  /** Closes every socket and deletes everything the pair stored. */
  async #purgePair(event: "pair_expired" | "pair_removed"): Promise<void> {
    this.#pair = null;
    for (const ws of this.ctx.getWebSockets()) {
      const role = (ws.deserializeAttachment() as Attachment | null)?.role;
      if (role === "device") this.#closeSocket(ws, CLOSE.notApproved.code, CLOSE.notApproved.reason);
      else this.#closeSocket(ws, STANDARD_CLOSE.normal, "");
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.#emit({ event });
  }

  /** Sets one alarm for the earliest credential, tombstone or pair expiry. */
  async #schedule(): Promise<void> {
    if (this.#pair === null) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    let next = this.#pair.expiresAt;
    for (const record of (await this.#deviceRecords()).values()) {
      next = Math.min(next, record.state === "active" ? record.expiresAt : record.purgeAt);
    }
    await this.ctx.storage.setAlarm(next);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    if (this.#pair === null) return;
    if (this.#pair.expiresAt <= now) {
      if (this.#openSockets("bridge").length === 0) {
        await this.#purgePair("pair_expired");
        return;
      }
      this.#pair.expiresAt = now + IDLE_PAIR_TTL_MS;
      await this.ctx.storage.put(PAIR_KEY, this.#pair);
    }
    for (const [id, record] of await this.#deviceRecords()) {
      if (record.state === "active" && record.expiresAt <= now) {
        this.#closeDevice(id, CLOSE.notApproved);
        await this.ctx.storage.delete(DEVICE_PREFIX + id);
        this.#emit({ event: "device_expired", role: "device" });
      } else if (record.state === "revoked" && record.purgeAt <= now) {
        await this.ctx.storage.delete(DEVICE_PREFIX + id);
      }
    }
    await this.#schedule();
  }

  #emit(event: Omit<RelayLogEvent, "pair">): void {
    this.#log.emit({ ...event, pair: this.#logRef ?? this.#requestRef ?? "unknown" });
  }
}

const NO_STORE = { "cache-control": "no-store" };

/** Adds an entry to a small map and drops the oldest one past MAX_IDENTITIES. */
function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= MAX_IDENTITIES) break;
    if (oldest !== key) map.delete(oldest);
  }
}

function methodNotAllowed(allow: string): Response {
  return new Response(null, { status: 405, headers: { allow } });
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | undefined> {
  const body = await readBodyLimited(request, MAX_CONTROL_BODY_BYTES);
  if (!body.ok) return undefined;
  const parsed = parseJson(body.bytes);
  return isRecord(parsed) ? parsed : undefined;
}
