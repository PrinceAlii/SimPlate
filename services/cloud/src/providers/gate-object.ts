import { DurableObject } from "cloudflare:workers";
import type { NetworkId } from "@simplate/providers";
import type { Env } from "../env";
import { createGate, type KvStore } from "./gate";
import type { MetarOutcome, NetworkOutcome, ProviderGatePort } from "./types";

export function kvStore(storage: DurableObjectStorage): KvStore {
  return {
    getMany: <T>(keys: readonly string[]) => storage.get<T>([...keys]),
    putMany: (entries) => storage.put(entries),
    deleteMany: async (keys) => {
      // delete() takes at most 128 keys per call.
      for (let i = 0; i < keys.length; i += 128) await storage.delete(keys.slice(i, i + 128));
    },
    listPrefix: <T>(prefix: string) => storage.list<T>({ prefix }),
  };
}

/**
 * One object per provider id (`idFromName("weather" | "vatsim" | "ivao")`). Every Worker isolate and
 * region reaches the same object, so its cache and upstream budget are shared by all clients. Its
 * storage holds cached provider data and a request counter. Callers never send it a client address,
 * a header or a URL, and it writes no diagnostics.
 */
export class ProviderGate extends DurableObject<Env> implements ProviderGatePort {
  readonly #gate: ProviderGatePort;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#gate = createGate({ storage: kvStore(ctx.storage) });
  }

  metar(icaoIds: string[]): Promise<MetarOutcome> {
    return this.#gate.metar(icaoIds);
  }

  network(id: NetworkId): Promise<NetworkOutcome> {
    return this.#gate.network(id);
  }
}
