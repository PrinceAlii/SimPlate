import { exports } from "cloudflare:workers";

const platform = exports.default;

/**
 * The Worker as a client would reach it, except that each request gets its own client address unless the test
 * sets one. The pair claim limit counts per client, and tests claim far more pairs than one client may.
 */
export const worker = {
  fetch(input: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has("cf-connecting-ip")) {
      const [a, b, c] = crypto.getRandomValues(new Uint8Array(3));
      headers.set("cf-connecting-ip", `10.${a}.${b}.${c}`);
    }
    return platform.fetch(input, { ...init, headers });
  },
};
export const BASE = "https://cloud.test/relay/v1/pairs";

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function randomId(bytes = 16): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** 32 random bytes, the size of a real relay credential. */
export const newToken = (): string => randomId(32);

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Pair {
  pairId: string;
  bridgeToken: string;
}

export async function claim(pairId = randomId(), bridgeToken = newToken()): Promise<Pair> {
  const res = await worker.fetch(`${BASE}/${pairId}`, {
    method: "PUT",
    body: JSON.stringify({ bridgeCredentialHash: await sha256Hex(bridgeToken) }),
  });
  if (res.status !== 201) throw new Error(`claim failed with ${res.status}`);
  return { pairId, bridgeToken };
}

export async function enroll(pair: Pair, deviceId: string, token = newToken(), ttlSeconds?: number): Promise<string> {
  const res = await worker.fetch(`${BASE}/${pair.pairId}/devices/${deviceId}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${pair.bridgeToken}` },
    body: JSON.stringify({ credentialHash: await sha256Hex(token), ...(ttlSeconds === undefined ? {} : { ttlSeconds }) }),
  });
  if (res.status !== 201 && res.status !== 200) throw new Error(`enroll failed with ${res.status}`);
  return token;
}

export function revoke(pair: Pair, deviceId: string): Promise<Response> {
  return worker.fetch(`${BASE}/${pair.pairId}/devices/${deviceId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${pair.bridgeToken}` },
  });
}

export type Message = string | ArrayBuffer;

/** A connected test client that queues what the relay sends. */
export class Client {
  readonly inbox: Message[] = [];
  closed: { code: number; reason: string } | undefined;
  #waiters: (() => void)[] = [];

  constructor(readonly ws: WebSocket) {
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (event) => {
      this.inbox.push(event.data as Message);
      this.#wake();
    });
    ws.addEventListener("close", (event) => {
      this.closed = { code: event.code, reason: event.reason };
      this.#wake();
    });
    ws.accept();
  }

  #wake(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const w of waiters) w();
  }

  async until(predicate: () => boolean, ms = 2000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("timed out");
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 20);
      });
    }
  }

  async next(): Promise<Message> {
    await this.until(() => this.inbox.length > 0);
    return this.inbox.shift() as Message;
  }

  async nextJson(): Promise<unknown> {
    const message = await this.next();
    if (typeof message !== "string") throw new Error("expected a text message");
    return JSON.parse(message);
  }

  async nextBytes(): Promise<Uint8Array> {
    const message = await this.next();
    if (typeof message === "string") throw new Error("expected a binary message");
    return new Uint8Array(message);
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    this.ws.send(data);
  }

  async waitClosed(): Promise<{ code: number; reason: string }> {
    await this.until(() => this.closed !== undefined);
    return this.closed as { code: number; reason: string };
  }

  /** Waits a short time and reports anything that arrived. */
  async quiet(ms = 80): Promise<Message[]> {
    await new Promise((r) => setTimeout(r, ms));
    return this.inbox.splice(0);
  }
}

export function upgrade(path: string, token: string | null, extra: Record<string, string> = {}): Promise<Response> {
  const protocols = token === null ? "simplate-relay.v1" : `simplate-relay.v1, bearer.${token}`;
  return worker.fetch(`${BASE}/${path}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": protocols, ...extra } });
}

export async function connectBridge(pair: Pair): Promise<Client> {
  const res = await upgrade(`${pair.pairId}/bridge`, pair.bridgeToken);
  if (res.status !== 101 || res.webSocket === null) throw new Error(`bridge connect failed with ${res.status}`);
  return new Client(res.webSocket);
}

export async function connectDevice(pair: Pair, deviceId: string, token: string): Promise<Client> {
  const res = await upgrade(`${pair.pairId}/devices/${deviceId}/channel`, token);
  if (res.status !== 101 || res.webSocket === null) throw new Error(`device connect failed with ${res.status}`);
  return new Client(res.webSocket);
}

/** Builds a bridge frame: one length byte, the device id, then the payload. */
export function bridgeFrame(deviceId: string | null, payload: Uint8Array): Uint8Array {
  const id = new TextEncoder().encode(deviceId ?? "");
  const out = new Uint8Array(1 + id.length + payload.length);
  out[0] = id.length;
  out.set(id, 1);
  out.set(payload, 1 + id.length);
  return out;
}

export function splitFromRelay(frame: Uint8Array): { deviceId: string; payload: Uint8Array } {
  const n = frame[0] ?? 0;
  return { deviceId: new TextDecoder().decode(frame.subarray(1, 1 + n)), payload: frame.subarray(1 + n) };
}
