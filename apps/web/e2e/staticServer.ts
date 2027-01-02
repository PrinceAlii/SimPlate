import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
};

export interface DistServer {
  origin: string;
  /** Serves other text for a path, for example a newer service worker. Null restores the built file. */
  override: (path: string, body: string | null) => void;
  /** The built service worker text. */
  builtWorker: () => string;
  close: () => Promise<void>;
}

/**
 * Serves the built app from dist/ on its own port, so a test controls what the next version is
 * and can stop the server to take the network away. Nothing here runs in production.
 */
export async function serveDist(): Promise<DistServer> {
  const overrides = new Map<string, string>();
  const server: Server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/");
    const override = overrides.get(path);
    if (override !== undefined) {
      response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-cache" });
      response.end(override);
      return;
    }
    const relative = normalize(path === "/" ? "index.html" : path.replace(/^\/+/, ""));
    const file = join(DIST, relative);
    if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    override: (path, body) => (body === null ? overrides.delete(path) : overrides.set(path, body)),
    builtWorker: () => readFileSync(join(DIST, "sw.js"), "utf8"),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
