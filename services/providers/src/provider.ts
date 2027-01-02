/** Shared provider contract. Adapters take an injected `fetch` and a clock, and never read globals. */

export type ProviderId = "weather" | "vatsim" | "ivao";

export type ProviderKind = "weather" | "network";

export interface Attribution {
  /** Short label shown with the layer. Provider names are data, not product copy. */
  readonly text: string;
  readonly url: string | null;
}

export interface ProviderDescriptor {
  readonly id: ProviderId;
  readonly kind: ProviderKind;
  /** Provider name as it appears next to its data. */
  readonly name: string;
  readonly attribution: Attribution;
  /** Repository path of the terms record that must exist before the provider is enabled (R15.5). */
  readonly termsRecord: string;
  /** Shortest interval between requests that the provider's published cadence supports. */
  readonly minRefreshIntervalMs: number;
}

/** Closed set. Clients map each code to authored copy. Provider error bodies are never carried. */
export type ProviderErrorCode =
  | "offline"
  | "timeout"
  | "aborted"
  | "rate_limited"
  | "http_error"
  | "invalid_response";

export interface ProviderError {
  readonly code: ProviderErrorCode;
  readonly status?: number;
  /** Seconds, from a numeric Retry-After header. */
  readonly retryAfterSeconds?: number;
}

export type ProviderResult<T> =
  | { readonly ok: true; readonly data: T; readonly receivedAt: number }
  | { readonly ok: false; readonly error: ProviderError; readonly receivedAt: number };

export interface FetchRequestInit {
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export interface FetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/** Structural subset of the WHATWG `fetch`. The global `fetch` is assignable to it. */
export type FetchLike = (url: string, init?: FetchRequestInit) => Promise<FetchResponseLike>;

export interface ProviderRequestOptions {
  signal?: AbortSignal;
}

export interface Provider<Query, Data> {
  readonly descriptor: ProviderDescriptor;
  fetch(query: Query, options?: ProviderRequestOptions): Promise<ProviderResult<Data>>;
}

export interface AdapterOptions {
  readonly fetch: FetchLike;
  /** Milliseconds since the epoch. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Replaces the provider origin, for example with a SimPlate proxy. No trailing slash. */
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  /** Extra request headers. Browsers ignore forbidden names such as User-Agent. */
  readonly headers?: Record<string, string>;
}

export const DEFAULT_TIMEOUT_MS = 10_000;
