// Runs the test page headlessly in the Playwright builds of Chromium, Firefox
// and WebKit, against a loopback-only instance of the spike server.
//
// These are AUTOMATED ENGINE RESULTS. They come from Playwright's own browser
// builds, with temporary profiles, headless mode and no permission prompt UI.
// They are not evidence for Chrome, Edge, Firefox or Safari as shipped. Real
// browsers follow CHECKLIST.md.
//
// Usage: node src/run-engines.mjs [--engines chromium,firefox,webkit] [--fill-limit 128]
//
// Browsers are read from this package's node_modules (npm run browsers:install).
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { createSpikeServer } from "./server.mjs";

// Loaded after the environment variable above, because Playwright reads it on load.
const { chromium, firefox, webkit } = await import("playwright");

const here = dirname(fileURLToPath(import.meta.url));
const resultsDir = join(here, "..", "results");
const require = createRequire(import.meta.url);
const playwrightVersion = /** @type {{ version: string }} */ (require("playwright/package.json")).version;

const { values } = parseArgs({
  options: {
    engines: { type: "string", default: "chromium,firefox,webkit" },
    "fill-limit": { type: "string", default: "128" },
    timeout: { type: "string", default: "5" },
    "out-dir": { type: "string", default: resultsDir },
  },
});

const LABEL =
  "Automated engine results. Playwright builds of Chromium, Firefox and WebKit, headless, temporary profiles, no permission prompt UI. Not evidence for Chrome, Edge, Firefox or Safari as shipped.";

const ENGINES = {
  chromium: { type: chromium, options: { channel: "chromium" } },
  firefox: { type: firefox, options: {} },
  webkit: { type: webkit, options: {} },
};

const HOSTED = "https://hosted.test";
const PLAIN = "http://plain.test";
const PERMISSION_CANDIDATES = ["local-network-access", "local-network", "loopback-network"];

/**
 * @param {{ http: number, https: number }} ports
 */
function scenarios(ports) {
  return [
    { id: "loopback-ip-http", label: "http://127.0.0.1 (loopback origin)", url: `http://127.0.0.1:${ports.http}/`, fill: true },
    { id: "localhost-http", label: "http://localhost (loopback origin)", url: `http://localhost:${ports.http}/` },
    { id: "localhost-https", label: "https://localhost (loopback, test certificate accepted)", url: `https://localhost:${ports.https}/`, ignoreHTTPSErrors: true },
    { id: "hosted-https", label: "https://hosted.test (hosted-style origin, test certificate accepted for the bridge)", url: `${HOSTED}/`, route: HOSTED, ignoreHTTPSErrors: true, fill: true },
    { id: "hosted-https-grant", label: "https://hosted.test with local network permission granted by the harness", url: `${HOSTED}/`, route: HOSTED, ignoreHTTPSErrors: true, grant: true },
    { id: "hosted-https-verified", label: "https://hosted.test, bridge certificate not accepted", url: `${HOSTED}/`, route: HOSTED, ignoreHTTPSErrors: false },
    { id: "loopback-marked-public", label: "http://127.0.0.1 marked public by the Chromium --ip-address-space-overrides switch (emulates a hosted page; Chromium only)", url: `http://127.0.0.1:${ports.http}/`, override: true },
    { id: "plain-http", label: "http://plain.test (non-loopback http, insecure context)", url: `${PLAIN}/`, route: PLAIN },
  ];
}

/** @param {number} httpPort */
function routeHandler(httpPort) {
  return async (/** @type {import("playwright").Route} */ route) => {
    const request = route.request();
    const url = new URL(request.url());
    const response = await fetch(`http://127.0.0.1:${httpPort}${url.pathname}${url.search}`, { method: request.method() });
    const body = Buffer.from(await response.arrayBuffer());
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body });
  };
}

/**
 * @param {{ type: import("playwright").BrowserType, options: object }} engine
 * @param {ReturnType<typeof scenarios>[number]} scenario
 * @param {Awaited<ReturnType<typeof createSpikeServer>>} spike
 * @param {{ timeoutMs: number, fillLimitMiB: number }} settings
 */
async function runScenario(engine, scenario, spike, settings) {
  // A persistent context with a throwaway profile. Ephemeral contexts change
  // storage behavior in WebKit, so they are not used.
  const profileDir = mkdtempSync(join(os.tmpdir(), "simplate-spike-profile-"));
  const context = await engine.type.launchPersistentContext(profileDir, {
    headless: true,
    ...engine.options,
    ignoreHTTPSErrors: Boolean(scenario.ignoreHTTPSErrors),
    ...(scenario.override ? { args: [`--ip-address-space-overrides=127.0.0.1:${spike.info.ports.http}=public`] } : {}),
  });
  /** @type {{ requested: string[], accepted: string[], rejected: { name: string, error: string }[] }} */
  const grants = { requested: [], accepted: [], rejected: [] };
  /** @type {string[]} */
  const consoleMessages = [];
  /** @type {string[]} */
  const pageErrors = [];
  try {
    if (scenario.route) await context.route(`${scenario.route}/**`, routeHandler(spike.info.ports.http));
    if (scenario.grant) {
      for (const name of PERMISSION_CANDIDATES) {
        grants.requested.push(name);
        try {
          await context.grantPermissions([name], { origin: scenario.route });
          grants.accepted.push(name);
        } catch (error) {
          grants.rejected.push({ name, error: String(/** @type {Error} */ (error).message).split("\n")[0] ?? "" });
        }
      }
    }
    const page = await context.newPage();
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type()) && consoleMessages.length < 40) consoleMessages.push(`${message.type()}: ${message.text().slice(0, 300)}`);
    });
    page.on("pageerror", (error) => pageErrors.push(String(error.message).slice(0, 300)));

    await fetch(`http://127.0.0.1:${spike.info.ports.http}/api/log/clear`, { method: "POST" });
    await page.goto(scenario.url, { waitUntil: "load", timeout: 30_000 });
    const run = page.evaluate((options) => /** @type {any} */ (globalThis).spike.runAll(options), {
      timeoutMs: settings.timeoutMs,
      sizeMiB: 16,
      fill: Boolean(scenario.fill),
      fillLimitMiB: settings.fillLimitMiB,
    });
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("scenario timed out after 300 s")), 300_000);
    });
    const result = await Promise.race([run, limit]).finally(() => clearTimeout(timer));
    return { id: scenario.id, label: scenario.label, grants: scenario.grant ? grants : undefined, result, consoleMessages, pageErrors };
  } catch (error) {
    return { id: scenario.id, label: scenario.label, grants: scenario.grant ? grants : undefined, error: String(/** @type {Error} */ (error).message).split("\n")[0], consoleMessages, pageErrors };
  } finally {
    await context.close().catch(() => {});
    rmSync(profileDir, { recursive: true, force: true });
  }
}

/** @param {string} text */
const cell = (text) => String(text ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");

/**
 * @param {any} report
 */
function toMarkdown(report) {
  const out = [];
  out.push("# Browser LAN spike: automated engine results", "");
  out.push(`> ${LABEL}`, "");
  out.push(`- Generated: ${report.generatedAt}`);
  out.push(`- Playwright ${report.playwright}, Node ${report.node}, ${report.platform}`);
  out.push(`- Server binding: loopback only. No LAN address was used, so LAN and .local targets were not exercised.`);
  out.push(`- Engines: ${report.engines.map((/** @type {any} */ e) => `${e.name} ${e.version ?? "(not run)"}`).join(", ")}`, "");
  out.push("Each cell is the outcome the page observed. A page cannot see why a browser refused a connection, so causes are not stated here. Console messages are listed where the engine printed any.", "");

  const scenarioIds = report.engines.flatMap((/** @type {any} */ e) => e.scenarios.map((/** @type {any} */ s) => s.id));
  const unique = [...new Set(scenarioIds)];
  for (const id of unique) {
    const first = report.engines.flatMap((/** @type {any} */ e) => e.scenarios).find((/** @type {any} */ s) => s.id === id);
    out.push(`## ${first.label}`, "");
    const engines = report.engines.filter((/** @type {any} */ e) => e.scenarios.some((/** @type {any} */ s) => s.id === id));
    const byEngine = engines.map((/** @type {any} */ e) => ({ name: e.name, s: e.scenarios.find((/** @type {any} */ s) => s.id === id) }));

    const failed = byEngine.filter((e) => e.s.error);
    for (const f of failed) out.push(`- ${f.name}: scenario stopped: ${f.s.error}`);
    const ok = byEngine.filter((e) => e.s.result);
    if (first.grants) {
      for (const e of byEngine) out.push(`- ${e.name} permission grants accepted: ${e.s.grants.accepted.join(", ") || "none"}; rejected: ${e.s.grants.rejected.map((/** @type {any} */ r) => r.name).join(", ") || "none"}`);
    }
    if (failed.length > 0 || first.grants) out.push("");
    if (ok.length === 0) continue;

    const ctx = ok.map((e) => `${e.name}: secure context ${e.s.result.page.isSecureContext}`).join("; ");
    out.push(ctx, "");

    const rowNames = [...new Set(ok.flatMap((e) => e.s.result.transport.map((/** @type {any} */ r) => r.name)))];
    out.push(`| Transport | ${ok.map((e) => e.name).join(" | ")} |`, `| --- | ${ok.map(() => "---").join(" | ")} |`);
    for (const name of rowNames) {
      const cells = ok.map((e) => {
        const r = e.s.result.transport.find((/** @type {any} */ x) => x.name === name);
        if (!r) return "";
        const note = r.exception ? ` (${r.exception.name})` : r.closeCode !== undefined ? ` (close ${r.closeCode})` : "";
        return `${r.outcome}${note}`;
      });
      out.push(`| ${cell(name)} | ${cells.map(cell).join(" | ")} |`);
    }
    out.push("");

    const storageNames = [...new Set(ok.flatMap((e) => e.s.result.storage.map((/** @type {any} */ r) => r.name)))];
    out.push(`| Storage | ${ok.map((e) => e.name).join(" | ")} |`, `| --- | ${ok.map(() => "---").join(" | ")} |`);
    for (const name of storageNames) {
      const cells = ok.map((e) => {
        const r = e.s.result.storage.find((/** @type {any} */ x) => x.name === name);
        return r ? `${r.outcome}: ${r.detail ?? ""}` : "";
      });
      out.push(`| ${cell(name)} | ${cells.map(cell).join(" | ")} |`);
    }
    out.push("");

    if (ok.some((e) => e.s.result.fill.length > 0)) {
      const fillNames = [...new Set(ok.flatMap((e) => e.s.result.fill.map((/** @type {any} */ r) => r.name)))];
      out.push(`| Fill until error | ${ok.map((e) => e.name).join(" | ")} |`, `| --- | ${ok.map(() => "---").join(" | ")} |`);
      for (const name of fillNames) {
        const cells = ok.map((e) => {
          const r = e.s.result.fill.find((/** @type {any} */ x) => x.name === name);
          return r ? r.detail : "";
        });
        out.push(`| ${cell(name)} | ${cells.map(cell).join(" | ")} |`);
      }
      out.push("");
    }

    const perms = ok.map((e) => `${e.name}: ${e.s.result.permissions.map((/** @type {any} */ p) => `${p.name} ${p.state ?? p.error}`).join(", ")}`);
    out.push("Permission queries:", "", ...perms.map((p) => `- ${p}`), "");

    // Ports differ per host and scheme, so collapse them to keep the list short.
    const logs = ok.flatMap((e) => e.s.consoleMessages.map((/** @type {string} */ m) => `- ${e.name}: ${m.replaceAll(/:\d{4,5}\b/g, ":PORT").replaceAll(/\[::1\]|127\.0\.0\.1/g, "HOST")}`));
    if (logs.length > 0) out.push("Console messages:", "", ...[...new Set(logs)].slice(0, 30).map((l) => cell(l)), "");

    const seen = ok.map((e) => {
      const upgrades = e.s.result.serverLog.filter((/** @type {any} */ l) => l.kind === "ws-upgrade");
      const origins = [...new Set(upgrades.map((/** @type {any} */ l) => l.headers.origin ?? "none"))];
      return `- ${e.name}: ${upgrades.length} WebSocket upgrades reached the server. Origin header: ${origins.join(", ") || "n/a"}`;
    });
    out.push("Server side:", "", ...seen, "");
  }
  return `${out.join("\n")}\n`;
}

async function main() {
  const wanted = values.engines.split(",").map((s) => s.trim()).filter(Boolean);
  const settings = { timeoutMs: Number(values.timeout) * 1000, fillLimitMiB: Number(values["fill-limit"]) };
  const spike = await createSpikeServer({ ports: { http: 0, https: 0, ws: 0, wss: 0 } });
  await spike.start();
  const defs = scenarios(spike.info.ports);

  const report = {
    label: LABEL,
    generatedAt: new Date().toISOString(),
    playwright: playwrightVersion,
    node: process.version,
    platform: `${os.platform()} ${os.arch()} (${os.type()} ${os.release()})`,
    binding: { lan: spike.info.lan, bindHosts: spike.info.bindHosts },
    engines: /** @type {any[]} */ ([]),
  };

  try {
    for (const name of wanted) {
      const engine = ENGINES[/** @type {keyof typeof ENGINES} */ (name)];
      if (!engine) throw new Error(`Unknown engine: ${name}`);
      /** @type {any} */
      const entry = { name, label: "automated engine", scenarios: [] };
      report.engines.push(entry);
      let browser;
      try {
        browser = await engine.type.launch({ headless: true, ...engine.options });
      } catch (error) {
        entry.status = "not-run";
        entry.error = String(/** @type {Error} */ (error).message).split("\n")[0];
        console.error(`${name}: could not launch: ${entry.error}`);
        continue;
      }
      entry.version = browser.version();
      entry.status = "run";
      for (const scenario of defs) {
        if ((scenario.grant || scenario.override) && name !== "chromium") continue;
        process.stdout.write(`${name} ${scenario.id} ... `);
        const r = await runScenario(engine, scenario, spike, settings);
        entry.scenarios.push(r);
        console.log(r.error ? `stopped: ${r.error}` : "done");
      }
      await browser.close();
    }
  } finally {
    await spike.stop();
  }

  const outDir = values["out-dir"];
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "automated-engines.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, "automated-engines.md"), toMarkdown(report));
  console.log(`Wrote ${join(outDir, "automated-engines.md")} and automated-engines.json`);
}

await main();
