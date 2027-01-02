// Spike 1.8 test server: serves the test page and a WebSocket "bridge" over
// http/ws and https/wss. It binds to loopback unless --lan or --bind-address
// is passed. Test only: it accepts any Origin and records what it saw.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { WebSocketServer } from "ws";
import { ensureTestCertificate } from "./certs.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = join(here, "..");
export const DEFAULT_CERT_DIR = join(packageDir, ".certs");
export const DEFAULT_PORTS = { http: 5180, https: 5143, ws: 5181, wss: 5144 };

const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/spike.js": ["spike.js", "text/javascript; charset=utf-8"],
  "/data.js": ["data.js", "text/javascript; charset=utf-8"],
  "/storage-worker.js": ["storage-worker.js", "text/javascript; charset=utf-8"],
  "/spike.css": ["spike.css", "text/css; charset=utf-8"],
};

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src data:",
  "connect-src 'self' http: https: ws: wss:",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const MAX_LOG = 300;
const MAX_SOCKETS = 64;
const MAX_PAYLOAD = 1024 * 1024;
const IDLE_MS = 60_000;

const USAGE = `Usage: node src/server.mjs [options]

Binds to loopback only unless one of the LAN options is given.

  --lan                 Bind 0.0.0.0 (all IPv4 interfaces) and ::1. Use on a trusted network.
  --bind-address <ip>   Bind one specific address instead.
  --http-port <n>       Page over http (default ${DEFAULT_PORTS.http}, 0 picks a free port)
  --https-port <n>      Page over https (default ${DEFAULT_PORTS.https})
  --ws-port <n>         Bridge over ws (default ${DEFAULT_PORTS.ws})
  --wss-port <n>        Bridge over wss (default ${DEFAULT_PORTS.wss})
  --cert-dir <path>     Test certificate folder (default .certs, git-ignored)
  --help                Show this text
`;

/**
 * @param {string[]} argv
 */
export function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      lan: { type: "boolean", default: false },
      "bind-address": { type: "string" },
      "http-port": { type: "string" },
      "https-port": { type: "string" },
      "ws-port": { type: "string" },
      "wss-port": { type: "string" },
      "cert-dir": { type: "string" },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });

  const port = (/** @type {string | undefined} */ raw, /** @type {number} */ fallback, /** @type {string} */ name) => {
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`--${name} must be an integer from 0 to 65535`);
    return n;
  };

  const bindAddress = values["bind-address"] ?? null;
  if (bindAddress !== null && net.isIP(bindAddress) === 0) throw new Error("--bind-address must be an IP address");
  if (values.lan && bindAddress !== null) throw new Error("Use either --lan or --bind-address, not both");

  return {
    help: values.help,
    lan: values.lan,
    bindAddress,
    certDir: values["cert-dir"] ?? DEFAULT_CERT_DIR,
    ports: {
      http: port(values["http-port"], DEFAULT_PORTS.http, "http-port"),
      https: port(values["https-port"], DEFAULT_PORTS.https, "https-port"),
      ws: port(values["ws-port"], DEFAULT_PORTS.ws, "ws-port"),
      wss: port(values["wss-port"], DEFAULT_PORTS.wss, "wss-port"),
    },
  };
}

/**
 * The only place that decides what the server binds to. Loopback is the default.
 *
 * @param {{ lan?: boolean, bindAddress?: string | null }} options
 * @returns {string[]}
 */
export function resolveBindHosts(options) {
  if (options.bindAddress) return [options.bindAddress];
  if (options.lan) return ["0.0.0.0", "::1"];
  return ["127.0.0.1", "::1"];
}

/** Private IPv4 addresses of this machine. */
export function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      const [a = 0, b = 0] = entry.address.split(".").map(Number);
      const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
      if (isPrivate) out.push(entry.address);
    }
  }
  return out;
}

export function mdnsName() {
  const base = os
    .hostname()
    .replace(/\.local$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "");
  return base ? `${base}.local` : null;
}

/** @param {string | undefined} address */
function classifyRemote(address) {
  if (!address) return "unknown";
  const a = address.replace(/^::ffff:/, "");
  if (a === "::1" || a.startsWith("127.")) return "loopback";
  if (net.isIPv4(a)) {
    const [x = 0, y = 0] = a.split(".").map(Number);
    if (x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254)) return "private";
  }
  if (/^f[cd]/i.test(a) || /^fe80/i.test(a)) return "private";
  return "other";
}

/**
 * @param {() => http.Server | https.Server} makeServer
 * @param {number} port
 * @param {string[]} hosts
 */
async function listenOn(makeServer, port, hosts) {
  /** @type {(http.Server | https.Server)[]} */
  const servers = [];
  let boundPort = port;
  for (const host of hosts) {
    const server = makeServer();
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen({ port: boundPort, host }, () => {
          server.off("error", reject);
          resolve(undefined);
        });
      });
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      if (servers.length > 0 && (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT")) continue;
      throw error;
    }
    servers.push(server);
    boundPort = /** @type {net.AddressInfo} */ (server.address()).port;
  }
  return { servers, port: boundPort };
}

/**
 * @param {{
 *   lan?: boolean,
 *   bindAddress?: string | null,
 *   ports?: Partial<typeof DEFAULT_PORTS>,
 *   certDir?: string,
 * }} [options]
 */
export async function createSpikeServer(options = {}) {
  const lan = Boolean(options.lan || options.bindAddress);
  const bindHosts = resolveBindHosts(options);
  const ports = { ...DEFAULT_PORTS, ...options.ports };
  const certDir = options.certDir ?? DEFAULT_CERT_DIR;

  const addresses = lan ? lanAddresses() : [];
  const mdns = lan ? mdnsName() : null;
  const dnsNames = ["localhost", "hosted.test", ...(mdns ? [mdns] : [])];
  const ipAddresses = ["127.0.0.1", "::1", ...addresses, ...(options.bindAddress && !addresses.includes(options.bindAddress) ? [options.bindAddress] : [])];
  const tls = ensureTestCertificate(certDir, { dnsNames, ipAddresses });

  const files = new Map(
    Object.entries(STATIC_FILES).map(([route, [file, type]]) => [route, { body: readFileSync(join(here, "..", "public", file)), type }]),
  );

  /** @type {object[]} */
  const log = [];
  const record = (/** @type {object} */ entry) => {
    log.push({ t: new Date().toISOString(), ...entry });
    if (log.length > MAX_LOG) log.shift();
  };

  const info = { lan, bindHosts, ports: { ...ports }, addresses, mdnsName: mdns, certValidTo: tls.validTo };

  /** @param {http.IncomingMessage} req */
  const seenHeaders = (req) => {
    /** @type {Record<string, string>} */
    const seen = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (name === "origin" || name === "host" || name.startsWith("sec-fetch-") || name.startsWith("access-control-request-")) {
        seen[name] = Array.isArray(value) ? value.join(",") : (value ?? "");
      }
    }
    return seen;
  };

  /** @param {"http" | "https"} scheme */
  const requestHandler = (scheme) => (/** @type {http.IncomingMessage} */ req, /** @type {http.ServerResponse} */ res) => {
    const url = new URL(req.url ?? "/", "http://spike.invalid");
    const port = req.socket.localPort;
    record({ kind: "http", scheme, port, method: req.method, path: url.pathname, remote: classifyRemote(req.socket.remoteAddress), headers: seenHeaders(req) });

    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-private-network": "true",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-max-age": "0",
    };
    const base = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

    if (url.pathname === "/ping") {
      if (req.method === "OPTIONS") {
        res.writeHead(204, { ...base, ...cors });
        res.end();
        return;
      }
      if (req.method === "GET") {
        res.writeHead(200, { ...base, ...cors, "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, scheme, origin: req.headers.origin ?? null, time: new Date().toISOString() }));
        return;
      }
    }
    if (req.method === "GET" && url.pathname === "/api/info") {
      res.writeHead(200, { ...base, "content-type": "application/json" });
      res.end(JSON.stringify(info));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/log") {
      res.writeHead(200, { ...base, "content-type": "application/json" });
      res.end(JSON.stringify(log));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/log/clear") {
      log.length = 0;
      res.writeHead(204, base);
      res.end();
      return;
    }
    const file = req.method === "GET" ? files.get(url.pathname) : undefined;
    if (file) {
      res.writeHead(200, { ...base, "content-type": file.type, "content-security-policy": CSP, "x-frame-options": "DENY" });
      res.end(file.body);
      return;
    }
    res.writeHead(404, { ...base, "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  };

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  let seq = 0;

  /** @param {"http" | "https"} scheme */
  const upgradeHandler = (scheme) => (/** @type {http.IncomingMessage} */ req, /** @type {import("node:stream").Duplex} */ socket, /** @type {Buffer} */ head) => {
    const url = new URL(req.url ?? "/", "http://spike.invalid");
    const remote = classifyRemote(req.socket.remoteAddress);
    record({ kind: "ws-upgrade", scheme: scheme === "https" ? "wss" : "ws", port: req.socket.localPort, path: url.pathname, remote, headers: seenHeaders(req) });
    if (url.pathname !== "/bridge" || wss.clients.size >= MAX_SOCKETS) {
      socket.end(`HTTP/1.1 ${url.pathname === "/bridge" ? "503 Service Unavailable" : "404 Not Found"}\r\nconnection: close\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const id = ++seq;
      const idle = setTimeout(() => ws.terminate(), IDLE_MS);
      ws.on("close", () => clearTimeout(idle));
      ws.on("error", () => ws.terminate());
      ws.send(
        JSON.stringify({
          type: "hello",
          id,
          scheme: scheme === "https" ? "wss" : "ws",
          origin: req.headers.origin ?? null,
          host: req.headers.host ?? null,
          remote,
          time: new Date().toISOString(),
        }),
      );
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          ws.close(1003, "text only");
          return;
        }
        let message;
        try {
          message = JSON.parse(data.toString("utf8"));
        } catch {
          ws.close(1007, "invalid json");
          return;
        }
        if (message && message.type === "echo") ws.send(JSON.stringify({ type: "echo", payload: message.payload ?? null, id }));
        else if (message && message.type === "close") ws.close(1000, "done");
      });
    });
  };

  /** @type {(http.Server | https.Server)[]} */
  const servers = [];
  /** @type {Record<string, number>} */
  const bound = {};

  const start = async () => {
    const plan = /** @type {const} */ ([
      ["http", "http"],
      ["https", "https"],
      ["ws", "http"],
      ["wss", "https"],
    ]);
    for (const [name, scheme] of plan) {
      const make = () => {
        const server = scheme === "https" ? https.createServer({ key: tls.key, cert: tls.cert }, requestHandler("https")) : http.createServer(requestHandler("http"));
        if (scheme === "http") server.on("upgrade", upgradeHandler("http"));
        else server.on("upgrade", upgradeHandler("https"));
        server.on("clientError", (_error, socket) => socket.destroy());
        return server;
      };
      const result = await listenOn(make, ports[name], bindHosts);
      servers.push(...result.servers);
      bound[name] = result.port;
    }
    info.ports = { http: bound.http ?? 0, https: bound.https ?? 0, ws: bound.ws ?? 0, wss: bound.wss ?? 0 };
  };

  const stop = async () => {
    for (const client of wss.clients) client.terminate();
    await Promise.all(
      servers.map(
        (server) =>
          new Promise((resolve) => {
            server.close(() => resolve(undefined));
            server.closeAllConnections();
          }),
      ),
    );
  };

  return {
    start,
    stop,
    info,
    log,
    certPem: tls.cert,
    certCreated: tls.created,
    listening: () => servers.map((s) => /** @type {net.AddressInfo} */ (s.address())),
  };
}

async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const spike = await createSpikeServer(args);
  await spike.start();
  const { info } = spike;
  const host = (/** @type {string} */ h) => (h.includes(":") ? `[${h}]` : h);

  console.log(info.lan ? "Binding: LAN (explicit flag)" : "Binding: loopback only");
  console.log(`Bind addresses: ${info.bindHosts.join(", ")}`);
  console.log(`Test certificate: ${args.certDir} (self-signed, valid to ${info.certValidTo}, not installed anywhere)`);
  console.log("");
  console.log(`Page over http:   http://localhost:${info.ports.http}/`);
  console.log(`Page over https:  https://localhost:${info.ports.https}/`);
  console.log(`Bridge over ws:   ws://localhost:${info.ports.ws}/bridge`);
  console.log(`Bridge over wss:  wss://localhost:${info.ports.wss}/bridge`);
  if (info.lan) {
    const names = [...info.addresses, ...(info.mdnsName ? [info.mdnsName] : [])];
    for (const name of names) {
      console.log(`  ${host(name)}: http ${info.ports.http}, https ${info.ports.https}, ws ${info.ports.ws}, wss ${info.ports.wss}`);
    }
  }
  console.log("\nCtrl+C to stop.");

  const shutdown = () => {
    void spike.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
