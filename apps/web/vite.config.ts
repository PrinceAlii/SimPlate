import { cpSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vitest/config";
import { writeServiceWorker } from "./build/serviceWorkerPlugin.ts";
import react from "@vitejs/plugin-react";

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve("pdfjs-dist/package.json"));
const PDFJS_ASSET_DIRS = ["standard_fonts", "cmaps", "wasm", "iccs"] as const;

function contentType(file: string): string {
  if (file.endsWith(".wasm")) return "application/wasm";
  if (file.endsWith(".js")) return "text/javascript";
  return "application/octet-stream";
}

/**
 * Serves the PDF.js font, CMap, ICC and WASM data under /pdfjs/ so the reader works offline and
 * renders non-embedded fonts the same way on every machine. Nothing is fetched from a CDN.
 */
function pdfjsAssets(): Plugin {
  let outDir = "dist";
  let isBuild = false;
  return {
    name: "simplate-pdfjs-assets",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      isBuild = config.command === "build";
    },
    configureServer(server) {
      server.middlewares.use("/pdfjs/", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "").split("?")[0] ?? "").replace(/^\/+/, "");
        const [dir] = rel.split("/");
        const file = resolve(pdfjsRoot, rel);
        if (!dir || !(PDFJS_ASSET_DIRS as readonly string[]).includes(dir) || !file.startsWith(pdfjsRoot) || !existsSync(file) || !statSync(file).isFile()) {
          next();
          return;
        }
        res.setHeader("Content-Type", contentType(file));
        res.end(readFileSync(file));
      });
    },
    closeBundle() {
      if (!isBuild) return;
      for (const dir of PDFJS_ASSET_DIRS) {
        if (readdirSync(join(pdfjsRoot, dir)).length > 0) {
          cpSync(join(pdfjsRoot, dir), join(outDir, "pdfjs", dir), { recursive: true });
        }
      }
      // Last, so the worker lists every file the build produced.
      writeServiceWorker(outDir, resolve(import.meta.dirname, "sw/sw.js"));
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsAssets()],
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  build: { target: "es2023", sourcemap: false },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "build/**/*.test.ts"],
    setupFiles: ["src/test/setup.ts"],
  },
});
