// Spike 1.8 test page. Runs in the browser under test and reports what that
// browser did. It makes no claim about why: a page cannot see permission
// prompts, mixed-content decisions or certificate errors, only their effect.
import { checksum, describeError, makeBytes } from "./data.js";

const MIB = 1024 * 1024;
const DB_NAME = "simplate-spike";
const STORE = "blobs";
const CACHE_NAME = "simplate-spike";
const OPFS_DIR = "simplate-spike";
const MARKER_KEY = "simplate-spike-marker";
const SCHEMA = "simplate-browser-lan-spike/1";
const PROBE_TIMEOUT_MS = 20_000;
const PERMISSION_NAMES = ["local-network-access", "local-network", "loopback-network", "persistent-storage"];

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @returns {any} */
function emptyResults() {
  return { schema: SCHEMA, startedAt: null, page: null, permissions: [], transport: [], storage: [], fill: [], marker: [], serverLog: [] };
}

let results = emptyResults();
let infoPromise = null;

function loadInfo() {
  infoPromise ??= fetch("/api/info", { cache: "no-store" }).then((r) => r.json());
  return infoPromise;
}

/** @param {number} n */
const mib = (n) => Math.round((n / MIB) * 10) / 10;
const now = () => performance.now();
const ms = (/** @type {number} */ t0) => Math.round(now() - t0);
const sleep = (/** @type {number} */ t) => new Promise((r) => setTimeout(r, t));

const OUTCOME_LABEL = {
  connected: "Connected",
  blocked: "Blocked by browser",
  failed: "Failed",
  timeout: "Timed out",
  pass: "Pass",
  fail: "Fail",
  unsupported: "Unsupported",
  reported: "Reported",
  skipped: "Skipped",
  intact: "Intact",
  missing: "Missing",
  corrupt: "Corrupt",
  none: "No marker",
};

/* ---------- rendering ---------- */

function renderJson() {
  /** @type {HTMLTextAreaElement} */ ($("json")).value = JSON.stringify(results, null, 2);
}

/**
 * @param {string} tableId
 * @param {{ name: string, outcome: string, detail?: string }[]} rows
 */
function renderTable(tableId, rows, twoColumns = false) {
  const body = $(tableId).querySelector("tbody");
  if (!body) return;
  const section = $(tableId).closest("section");
  if (section) section.hidden = rows.length === 0;
  body.replaceChildren(
    ...rows.map((row) => {
      const tr = document.createElement("tr");
      const name = document.createElement("td");
      const outcome = document.createElement("td");
      const detail = document.createElement("td");
      name.textContent = row.name;
      outcome.textContent = OUTCOME_LABEL[/** @type {keyof typeof OUTCOME_LABEL} */ (row.outcome)] ?? row.outcome;
      outcome.className = `outcome ${row.outcome}`;
      detail.textContent = row.detail ?? "";
      if (twoColumns) tr.append(name, detail);
      else tr.append(name, outcome, detail);
      return tr;
    }),
  );
}

/** @param {any} page */
function renderContext(page) {
  const list = $("context");
  const entries = [
    ["Origin", page.origin],
    ["Secure context", String(page.isSecureContext)],
    ["Online flag", String(page.online)],
    ["LAN binding", page.lanBinding ? "on" : "off"],
    ["APIs", Object.entries(page.apis).map(([k, v]) => `${k}: ${v}`).join(", ")],
    ["User agent", page.userAgent],
  ];
  list.replaceChildren(
    ...entries.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = k ?? "";
      dd.textContent = v ?? "";
      return [dt, dd];
    }),
  );
}

function refresh() {
  renderTable("transport", results.transport);
  renderTable("storage", results.storage);
  renderTable("fill", results.fill);
  renderTable("marker", results.marker);
  renderTable(
    "permissions",
    results.permissions.map((/** @type {any} */ p) => ({ name: p.name, outcome: "reported", detail: p.state ?? p.error })),
    true,
  );
  renderJson();
}

/* ---------- context and permissions ---------- */

async function collectContext() {
  const info = await loadInfo();
  const fileHandle = /** @type {any} */ (globalThis).FileSystemFileHandle;
  return {
    origin: location.origin,
    isSecureContext: globalThis.isSecureContext,
    crossOriginIsolated: globalThis.crossOriginIsolated,
    online: navigator.onLine,
    userAgent: navigator.userAgent,
    lanBinding: info.lan,
    apis: {
      indexedDB: "indexedDB" in globalThis,
      cacheStorage: "caches" in globalThis,
      opfs: Boolean(navigator.storage && "getDirectory" in navigator.storage),
      createWritable: Boolean(fileHandle && fileHandle.prototype && "createWritable" in fileHandle.prototype),
      serviceWorker: "serviceWorker" in navigator,
      subtleCrypto: Boolean(globalThis.crypto && globalThis.crypto.subtle),
    },
  };
}

async function collectPermissions() {
  const out = [];
  for (const name of PERMISSION_NAMES) {
    try {
      const status = await navigator.permissions.query(/** @type {any} */ ({ name }));
      out.push({ name, state: status.state });
    } catch (error) {
      out.push({ name, error: describeError(error).name });
    }
  }
  return out;
}

/* ---------- transport ---------- */

/** @param {any} info */
function transportTargets(info) {
  const hosts = ["localhost", "127.0.0.1", "[::1]", ...info.addresses, ...(info.mdnsName ? [info.mdnsName] : [])];
  const targets = [];
  for (const host of hosts) {
    const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    targets.push({ kind: "ws", url: `ws://${host}:${info.ports.ws}/bridge`, space: loopback ? "loopback" : "local" });
    targets.push({ kind: "ws", url: `wss://${host}:${info.ports.wss}/bridge`, space: loopback ? "loopback" : "local" });
    targets.push({ kind: "fetch", url: `http://${host}:${info.ports.ws}/ping`, space: loopback ? "loopback" : "local", annotate: false });
    targets.push({ kind: "fetch", url: `https://${host}:${info.ports.wss}/ping`, space: loopback ? "loopback" : "local", annotate: false });
    targets.push({ kind: "fetch", url: `http://${host}:${info.ports.ws}/ping`, space: loopback ? "loopback" : "local", annotate: true });
  }
  return targets;
}

/**
 * @param {string} url
 * @param {number} timeoutMs
 */
function probeWebSocket(url, timeoutMs) {
  const t0 = now();
  /** @type {WebSocket} */
  let ws;
  try {
    ws = new WebSocket(url);
  } catch (error) {
    const e = describeError(error);
    return Promise.resolve({ outcome: "blocked", ms: ms(t0), exception: e });
  }
  return new Promise((resolve) => {
    let opened = false;
    let hello = null;
    let done = false;
    const finish = (/** @type {any} */ extra) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      resolve({ ms: ms(t0), opened, serverSaw: hello ? { origin: hello.origin, host: hello.host, remote: hello.remote } : null, ...extra });
    };
    const timer = setTimeout(() => finish({ outcome: "timeout", timeoutMs }), timeoutMs);
    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify({ type: "echo", payload: "probe" }));
    };
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data));
        if (message.type === "hello") hello = message;
        if (message.type === "echo") finish({ outcome: "connected", echo: message.payload === "probe" });
      } catch {
        finish({ outcome: "failed", reason: "unreadable message" });
      }
    };
    ws.onerror = () => {
      // The page gets an opaque event. Wait for close to read the code.
    };
    ws.onclose = (event) => {
      finish(opened ? { outcome: "failed", reason: "closed before echo", closeCode: event.code } : { outcome: "failed", reason: "never opened", closeCode: event.code });
    };
  });
}

/**
 * @param {string} url
 * @param {boolean} annotate
 * @param {string} space
 * @param {number} timeoutMs
 */
async function probeFetch(url, annotate, space, timeoutMs) {
  const t0 = now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    /** @type {any} */
    const init = { cache: "no-store", signal: controller.signal };
    if (annotate) init.targetAddressSpace = space;
    const response = await fetch(url, init);
    const body = /** @type {any} */ (await response.json());
    return { outcome: response.ok && body.ok ? "connected" : "failed", ms: ms(t0), status: response.status };
  } catch (error) {
    const e = describeError(error);
    return controller.signal.aborted ? { outcome: "timeout", ms: ms(t0), timeoutMs } : { outcome: "failed", ms: ms(t0), exception: e };
  } finally {
    clearTimeout(timer);
  }
}

/** @param {any} r */
function transportDetail(r) {
  const parts = [`${r.ms} ms`];
  if (r.exception) parts.push(`${r.exception.name}: ${r.exception.message}`);
  if (r.reason) parts.push(r.reason);
  if (r.closeCode !== undefined) parts.push(`close code ${r.closeCode}`);
  if (r.status) parts.push(`status ${r.status}`);
  if (r.serverSaw) parts.push(`server saw Origin ${r.serverSaw.origin ?? "none"}`);
  if (r.outcome === "timeout") parts.push(`no response after ${Math.round(r.timeoutMs / 1000)} s`);
  return parts.join("; ");
}

/** @param {{ timeoutMs?: number }} [options] */
async function runTransport(options = {}) {
  const timeoutMs = options.timeoutMs ?? Number(/** @type {HTMLInputElement} */ ($("timeout")).value) * 1000;
  const info = await loadInfo();
  results.transport = [];
  for (const target of transportTargets(info)) {
    const label = target.kind === "ws" ? `WebSocket ${target.url}` : `fetch ${target.url}${target.annotate ? ` (targetAddressSpace ${target.space})` : ""}`;
    const result = target.kind === "ws" ? await probeWebSocket(target.url, timeoutMs) : await probeFetch(target.url, Boolean(target.annotate), target.space, timeoutMs);
    results.transport.push({ name: label, target: target.url, kind: target.kind, addressSpace: target.space, ...result, detail: transportDetail(result) });
    refresh();
  }
  return results.transport;
}

/* ---------- storage ---------- */

function idbOpen() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(/** @type {IDBDatabase} */ (request.result));
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("blocked"));
  });
}

/**
 * @param {(store: IDBObjectStore) => IDBRequest} action
 * @param {IDBTransactionMode} mode
 * @param {(value: any) => Promise<any>} [after] Runs before the connection closes. Firefox can abort a Blob read once its database is closed.
 */
async function idbRun(action, mode, after) {
  const db = /** @type {IDBDatabase} */ (await idbOpen());
  try {
    const value = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error ?? request.error);
      tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    });
    return after ? await after(value) : value;
  } finally {
    db.close();
  }
}

/** @param {Blob | ArrayBuffer} value @param {string} key */
const idbPut = (key, value) => idbRun((s) => s.put(value, key), "readwrite");
const idbGet = (/** @type {string} */ key) => idbRun((s) => s.get(key), "readonly");
const idbGetBytes = (/** @type {string} */ key) => idbRun((s) => s.get(key), "readonly", async (v) => (v ? bytesOf(v) : null));
const idbDelete = (/** @type {string} */ key) => idbRun((s) => s.delete(key), "readwrite");

/** @param {Blob | ArrayBuffer} value */
async function bytesOf(value) {
  return new Uint8Array(value instanceof Blob ? await value.arrayBuffer() : value);
}

/** @param {unknown} condition @param {string} message */
function need(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { unsupported: true });
}

const openCache = () => {
  need("caches" in globalThis, "Cache Storage is not exposed");
  return caches.open(CACHE_NAME);
};

async function opfsDir() {
  need(navigator.storage && navigator.storage.getDirectory, "navigator.storage.getDirectory is missing");
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR, { create: true });
}

/**
 * @param {FileSystemDirectoryHandle} dir
 * @param {string} name
 * @param {Uint8Array} data
 */
async function opfsWrite(dir, name, data) {
  const handle = /** @type {any} */ (await dir.getFileHandle(name, { create: true }));
  need(typeof handle.createWritable === "function", "createWritable is missing");
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

const cacheUrl = (/** @type {string} */ key) => `/simplate-spike/${key}`;

/**
 * @param {string} name
 * @param {() => Promise<{ outcome: string, detail?: string }>} fn
 */
async function probe(name, fn, timeoutMs = PROBE_TIMEOUT_MS) {
  const t0 = now();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ outcome: "timeout", detail: `no answer after ${Math.round(timeoutMs / 1000)} s` }), timeoutMs);
  });
  try {
    const r = await Promise.race([fn(), limit]);
    return { name, ms: ms(t0), ...r };
  } catch (error) {
    const e = describeError(error);
    const unsupported = /** @type {any} */ (error)?.unsupported === true;
    return { name, ms: ms(t0), outcome: unsupported ? "unsupported" : "fail", error: e, detail: `${e.name}: ${e.message}` };
  } finally {
    clearTimeout(timer);
  }
}

async function estimate() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  const e = /** @type {any} */ (await navigator.storage.estimate());
  return { quotaMiB: mib(e.quota ?? 0), usageMiB: mib(e.usage ?? 0), usageDetails: e.usageDetails ?? null };
}

/** @param {number} bytes */
function storageProbes(bytes) {
  const data = makeBytes(bytes, 3);
  const expected = checksum(data);
  const size = `${mib(data.byteLength)} MiB`;
  /** @param {Uint8Array} back */
  const verify = (back) => ({ outcome: back.byteLength === data.byteLength && checksum(back) === expected ? "pass" : "fail", detail: `${size}, checksum ${back.byteLength === data.byteLength && checksum(back) === expected ? "matches" : "differs"}` });

  return [
    ["IndexedDB Blob", async () => {
      await idbPut("blob", new Blob([data]));
      const back = await idbGetBytes("blob");
      await idbDelete("blob");
      if (!back) return { outcome: "fail", detail: "value missing" };
      return verify(back);
    }],
    ["IndexedDB ArrayBuffer", async () => {
      await idbPut("buffer", data.slice().buffer);
      const back = await idbGet("buffer");
      await idbDelete("buffer");
      if (!back) return { outcome: "fail", detail: "value missing" };
      return verify(await bytesOf(/** @type {ArrayBuffer} */ (back)));
    }],
    ["Cache Storage", async () => {
      const cache = await openCache();
      await cache.put(new Request(cacheUrl("probe")), new Response(new Blob([data]), { headers: { "content-type": "application/octet-stream" } }));
      const response = await cache.match(new Request(cacheUrl("probe")));
      if (!response) return { outcome: "fail", detail: "entry missing" };
      const back = new Uint8Array(await response.arrayBuffer());
      await cache.delete(new Request(cacheUrl("probe")));
      return verify(back);
    }],
    ["OPFS main thread (createWritable)", async () => {
      const dir = await opfsDir();
      await opfsWrite(dir, "probe.bin", data);
      const file = await (await dir.getFileHandle("probe.bin")).getFile();
      const back = new Uint8Array(await file.arrayBuffer());
      await dir.removeEntry("probe.bin");
      return verify(back);
    }],
    ["OPFS worker (createSyncAccessHandle)", () =>
      new Promise((resolve, reject) => {
        const worker = new Worker("/storage-worker.js", { type: "module" });
        const timer = setTimeout(() => {
          worker.terminate();
          reject(new Error("worker did not answer"));
        }, 30000);
        worker.onmessage = (event) => {
          clearTimeout(timer);
          worker.terminate();
          const m = event.data;
          if (m.error) resolve({ outcome: "fail", detail: `${m.error.name}: ${m.error.message}` });
          else resolve({ outcome: m.outcome, detail: m.detail });
        };
        worker.onerror = (event) => {
          clearTimeout(timer);
          worker.terminate();
          reject(new Error(event.message || "worker failed to start"));
        };
        worker.postMessage({ bytes, name: "worker-probe.bin" });
      })],
  ];
}

/** @param {{ sizeMiB?: number }} [options] */
async function runStorage(options = {}) {
  const sizeMiB = options.sizeMiB ?? Number(/** @type {HTMLInputElement} */ ($("size")).value);
  results.storage = [];
  const push = (/** @type {any} */ row) => {
    results.storage.push(row);
    refresh();
  };

  const before = await probe("Quota estimate", async () => {
    const e = await estimate();
    need(e, "navigator.storage.estimate is missing");
    return { outcome: "reported", detail: `quota ${e.quotaMiB} MiB, usage ${e.usageMiB} MiB`, estimate: e };
  });
  push(before);

  push(
    await probe("Persistent storage", async () => {
      need(navigator.storage && navigator.storage.persisted, "navigator.storage.persisted is missing");
      const was = await navigator.storage.persisted();
      const asked = navigator.storage.persist ? await navigator.storage.persist() : null;
      return { outcome: "reported", detail: `persisted before ${was}, persist() returned ${asked}`, persistedBefore: was, persistRequest: asked };
    }),
  );

  for (const [name, fn] of storageProbes(sizeMiB * MIB)) push(await probe(/** @type {string} */ (name), /** @type {any} */ (fn)));

  push(
    await probe("Quota estimate after writes", async () => {
      const e = await estimate();
      need(e, "navigator.storage.estimate is missing");
      return { outcome: "reported", detail: `quota ${e.quotaMiB} MiB, usage ${e.usageMiB} MiB`, estimate: e };
    }),
  );
  return results.storage;
}

const FILL_CHUNK_MIB = 32;

/**
 * @param {string} name
 * @param {(index: number, data: Uint8Array) => Promise<void>} write
 * @param {() => Promise<void>} cleanup
 * @param {number} limitMiB
 * @param {Uint8Array} data
 */
async function fillStore(name, write, cleanup, limitMiB, data) {
  const before = await estimate();
  let writtenMiB = 0;
  /** @type {any} */
  let stopped = { by: "limit" };
  try {
    for (let i = 0; writtenMiB < limitMiB; i++) {
      await write(i, data);
      writtenMiB += FILL_CHUNK_MIB;
    }
  } catch (error) {
    const e = describeError(error);
    stopped = { by: "error", error: e };
    if (/** @type {any} */ (error)?.unsupported) stopped.unsupported = true;
  }
  const after = await estimate();
  await cleanup().catch(() => {});
  const detail = stopped.by === "limit" ? `wrote ${writtenMiB} MiB, stopped at the limit` : `wrote ${writtenMiB} MiB, stopped by ${stopped.error.name}: ${stopped.error.message}`;
  return {
    name,
    outcome: stopped.unsupported ? "unsupported" : "reported",
    detail,
    writtenMiB,
    stopped,
    estimateBefore: before,
    estimateAfter: after,
  };
}

/** @param {{ limitMiB?: number }} [options] */
async function runFill(options = {}) {
  const limitMiB = options.limitMiB ?? Number(/** @type {HTMLInputElement} */ ($("fill-limit")).value);
  const data = makeBytes(FILL_CHUNK_MIB * MIB, 11);
  results.fill = [];
  const push = (/** @type {any} */ row) => {
    results.fill.push(row);
    refresh();
  };
  push(
    await fillStore("IndexedDB Blob", (i, d) => idbPut(`fill-${i}`, new Blob([d])).then(() => {}), () => idbRun((s) => s.clear(), "readwrite").then(() => {}), limitMiB, data),
  );
  push(
    await fillStore(
      "Cache Storage",
      async (i, d) => {
        const cache = await openCache();
        await cache.put(new Request(cacheUrl(`fill-${i}`)), new Response(new Blob([d])));
      },
      () => ("caches" in globalThis ? caches.delete(CACHE_NAME).then(() => {}) : Promise.resolve()),
      limitMiB,
      data,
    ),
  );
  push(
    await fillStore(
      "OPFS createWritable",
      async (i, d) => opfsWrite(await opfsDir(), `fill-${i}.bin`, d),
      async () => {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry(OPFS_DIR, { recursive: true });
      },
      limitMiB,
      data,
    ),
  );
  return results.fill;
}

/* ---------- marker (eviction check across restarts) ---------- */

const MARKER_BYTES = 4 * MIB;

async function writeMarker() {
  const id = Math.random().toString(36).slice(2, 10);
  const seed = parseInt(id, 36) >>> 0 || 5;
  const data = makeBytes(MARKER_BYTES, seed);
  const meta = { id, seed, bytes: data.byteLength, checksum: checksum(data), writtenAt: new Date().toISOString() };
  const rows = [];
  rows.push(await probe("IndexedDB", async () => {
    await idbPut("marker", new Blob([data]));
    return { outcome: "pass", detail: "written" };
  }));
  rows.push(await probe("Cache Storage", async () => {
    const cache = await openCache();
    await cache.put(new Request(cacheUrl("marker")), new Response(new Blob([data])));
    return { outcome: "pass", detail: "written" };
  }));
  rows.push(await probe("OPFS", async () => {
    await opfsWrite(await opfsDir(), "marker.bin", data);
    return { outcome: "pass", detail: "written" };
  }));
  localStorage.setItem(MARKER_KEY, JSON.stringify(meta));
  rows.push({ name: "localStorage", outcome: "pass", detail: `marker ${id}` });
  results.marker = rows;
  refresh();
  return results.marker;
}

async function checkMarker() {
  const raw = localStorage.getItem(MARKER_KEY);
  /** @type {any} */
  const meta = raw ? JSON.parse(raw) : null;
  if (!meta) {
    results.marker = [{ name: "localStorage", outcome: "none", detail: "No marker found. Write one first." }];
    refresh();
    return results.marker;
  }
  /** @param {Uint8Array | null} back */
  const judge = (back) => (!back ? { outcome: "missing", detail: "not found" } : back.byteLength === meta.bytes && checksum(back) === meta.checksum ? { outcome: "intact", detail: `marker ${meta.id}` } : { outcome: "corrupt", detail: "size or checksum differs" });
  const rows = [];
  rows.push(await probe("IndexedDB", async () => {
    return judge(await idbGetBytes("marker"));
  }));
  rows.push(await probe("Cache Storage", async () => {
    const cache = await openCache();
    const r = await cache.match(new Request(cacheUrl("marker")));
    return judge(r ? new Uint8Array(await r.arrayBuffer()) : null);
  }));
  rows.push(await probe("OPFS", async () => {
    const dir = await opfsDir();
    const file = await dir.getFileHandle("marker.bin").then((h) => h.getFile()).catch((e) => (e.name === "NotFoundError" ? null : Promise.reject(e)));
    return judge(file ? new Uint8Array(await file.arrayBuffer()) : null);
  }));
  rows.push({ name: "localStorage", outcome: "intact", detail: `written ${meta.writtenAt}` });
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
  rows.push({ name: "Persistent storage", outcome: "reported", detail: `persisted ${persisted}` });
  results.marker = rows;
  refresh();
  return results.marker;
}

async function clearAll() {
  /** @type {string[]} */
  const notes = [];
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = request.onerror = request.onblocked = () => resolve(undefined);
  });
  if ("caches" in globalThis) await caches.delete(CACHE_NAME).catch(() => notes.push("cache"));
  if (navigator.storage && navigator.storage.getDirectory) {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_DIR, { recursive: true }).catch((e) => {
      if (e.name !== "NotFoundError") notes.push("opfs");
    });
  }
  localStorage.removeItem(MARKER_KEY);
  results.marker = [];
  refresh();
  return notes;
}

/* ---------- orchestration ---------- */

/** @param {{ timeoutMs?: number, sizeMiB?: number, fillLimitMiB?: number, fill?: boolean }} [options] */
async function runAll(options = {}) {
  results = emptyResults();
  results.startedAt = new Date().toISOString();
  results.page = await collectContext();
  renderContext(results.page);
  results.permissions = await collectPermissions();
  refresh();
  await runTransport({ timeoutMs: options.timeoutMs });
  await runStorage({ sizeMiB: options.sizeMiB });
  if (options.fill) await runFill({ limitMiB: options.fillLimitMiB });
  await sleep(0);
  results.serverLog = await fetch("/api/log", { cache: "no-store" })
    .then((r) => r.json())
    .catch(() => []);
  refresh();
  return results;
}

/* ---------- controls ---------- */

/** @param {string} id @param {() => Promise<unknown>} fn */
function bind(id, fn) {
  $(id).addEventListener("click", async () => {
    const buttons = document.querySelectorAll("button");
    buttons.forEach((b) => (b.disabled = true));
    $("status").textContent = "Running";
    try {
      await fn();
      $("status").textContent = "Done";
    } catch (error) {
      const e = describeError(error);
      $("status").textContent = `Stopped: ${e.name}: ${e.message}`;
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  });
}

async function ensureContext() {
  if (!results.page) {
    results.page = await collectContext();
    results.startedAt = new Date().toISOString();
    renderContext(results.page);
  }
}

bind("run-all", () => runAll({ fill: false }));
bind("run-transport", async () => {
  await ensureContext();
  results.permissions = await collectPermissions();
  await runTransport();
});
bind("run-storage", async () => {
  await ensureContext();
  await runStorage();
});
bind("run-fill", async () => {
  await ensureContext();
  await runFill();
});
bind("write-marker", writeMarker);
bind("check-marker", checkMarker);
bind("clear", async () => {
  const notes = await clearAll();
  if (notes.length > 0) throw new Error(`could not clear ${notes.join(", ")}`);
});
bind("copy", async () => {
  const area = /** @type {HTMLTextAreaElement} */ ($("json"));
  try {
    await navigator.clipboard.writeText(area.value);
  } catch {
    area.select();
    if (!document.execCommand("copy")) throw new Error("copy failed, select the text and copy it");
  }
});

/** @type {any} */ (globalThis).spike = { runAll, runTransport, runStorage, runFill, writeMarker, checkMarker, clearAll, collectContext, collectPermissions, get results() { return results; } };

collectContext().then(renderContext, () => {});
