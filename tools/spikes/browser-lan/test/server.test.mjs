import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";
import { ensureTestCertificate } from "../src/certs.mjs";
import { createSpikeServer, parseCliArgs, resolveBindHosts } from "../src/server.mjs";

const EPHEMERAL = { http: 0, https: 0, ws: 0, wss: 0 };

/**
 * @param {string} url
 * @param {import("ws").ClientOptions} [options]
 */
function connect(url, options) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const ws = new WebSocket(url, options);
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    ws.on("open", () => resolve({ ws, messages }));
    ws.on("error", reject);
  });
}

const until = async (predicate) => {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("condition not met");
};

describe("bind options", () => {
  it("binds loopback by default", () => {
    assert.deepEqual(resolveBindHosts({}), ["127.0.0.1", "::1"]);
    const args = parseCliArgs([]);
    assert.equal(args.lan, false);
    assert.equal(args.bindAddress, null);
  });

  it("widens the binding only with an explicit flag", () => {
    assert.deepEqual(resolveBindHosts({ lan: true }), ["0.0.0.0", "::1"]);
    assert.deepEqual(resolveBindHosts({ bindAddress: "192.168.1.20" }), ["192.168.1.20"]);
    assert.equal(parseCliArgs(["--lan"]).lan, true);
    assert.equal(parseCliArgs(["--bind-address", "10.0.0.5"]).bindAddress, "10.0.0.5");
  });

  it("rejects unusable arguments", () => {
    assert.throws(() => parseCliArgs(["--bind-address", "not-an-ip"]), /IP address/);
    assert.throws(() => parseCliArgs(["--lan", "--bind-address", "10.0.0.5"]), /not both/);
    assert.throws(() => parseCliArgs(["--ws-port", "70000"]), /0 to 65535/);
    assert.throws(() => parseCliArgs(["--unknown"]));
  });
});

describe("certificate", () => {
  /** @type {string} */
  let dir;
  before(() => {
    dir = mkdtempSync(join(os.tmpdir(), "simplate-spike-cert-"));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("creates a private key and reuses it until the names change", () => {
    const names = { dnsNames: ["localhost"], ipAddresses: ["127.0.0.1"] };
    const first = ensureTestCertificate(dir, names);
    assert.equal(first.created, true);
    assert.equal(statSync(join(dir, "key.pem")).mode & 0o077, 0);
    const second = ensureTestCertificate(dir, names);
    assert.equal(second.created, false);
    assert.equal(second.cert, first.cert);
    const third = ensureTestCertificate(dir, { dnsNames: ["localhost", "hosted.test"], ipAddresses: ["127.0.0.1"] });
    assert.equal(third.created, true);
  });

  it("refuses names that are not DNS names or IP addresses", () => {
    assert.throws(() => ensureTestCertificate(dir, { dnsNames: ["bad name\nDNS.2 = x"], ipAddresses: [] }), /Not a DNS name/);
    assert.throws(() => ensureTestCertificate(dir, { dnsNames: [], ipAddresses: ["300.1.1.1"] }), /Not an IP address/);
  });
});

describe("server on loopback", () => {
  /** @type {Awaited<ReturnType<typeof createSpikeServer>>} */
  let spike;
  /** @type {string} */
  let certDir;
  before(async () => {
    certDir = mkdtempSync(join(os.tmpdir(), "simplate-spike-srv-"));
    spike = await createSpikeServer({ ports: EPHEMERAL, certDir });
    await spike.start();
  });
  after(async () => {
    await spike.stop();
    rmSync(certDir, { recursive: true, force: true });
  });

  it("listens on loopback addresses only", () => {
    const addresses = spike.listening().map((a) => a.address);
    assert.ok(addresses.length >= 4);
    for (const address of addresses) assert.ok(address === "127.0.0.1" || address === "::1", `unexpected bind ${address}`);
    assert.equal(spike.info.lan, false);
  });

  it("reveals no LAN names when LAN binding is off", async () => {
    const info = await (await fetch(`http://127.0.0.1:${spike.info.ports.http}/api/info`)).json();
    assert.deepEqual(info.addresses, []);
    assert.equal(info.mdnsName, null);
  });

  it("sends hello with the Origin it saw, then echoes", async () => {
    const { ws, messages } = await connect(`ws://127.0.0.1:${spike.info.ports.ws}/bridge`, { origin: "https://hosted.test" });
    await until(() => messages.length === 1);
    assert.equal(messages[0].type, "hello");
    assert.equal(messages[0].scheme, "ws");
    assert.equal(messages[0].origin, "https://hosted.test");
    assert.equal(messages[0].remote, "loopback");
    ws.send(JSON.stringify({ type: "echo", payload: "x" }));
    await until(() => messages.length === 2);
    assert.deepEqual({ type: messages[1].type, payload: messages[1].payload }, { type: "echo", payload: "x" });
    ws.close();
  });

  it("serves wss with a certificate that only a supplied CA entry can verify", async () => {
    const url = `wss://localhost:${spike.info.ports.wss}/bridge`;
    await assert.rejects(connect(url), /self[- ]signed|unable to verify|certificate/i);
    const { ws, messages } = await connect(url, { ca: spike.certPem });
    await until(() => messages.length === 1);
    assert.equal(messages[0].scheme, "wss");
    ws.close();
  });

  it("closes binary and oversize messages", async () => {
    const { ws } = await connect(`ws://127.0.0.1:${spike.info.ports.ws}/bridge`);
    const closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
    ws.send(Buffer.from([1, 2, 3]));
    assert.equal(await closed, 1003);

    const big = await connect(`ws://127.0.0.1:${spike.info.ports.ws}/bridge`);
    const bigClosed = new Promise((resolve) => big.ws.on("close", (code) => resolve(code)));
    big.ws.send("x".repeat(1024 * 1024 + 1));
    // The server sends 1009, but it may reset the socket while the client is still writing, which the client reports as 1006.
    assert.ok([1009, 1006].includes(await bigClosed));
  });

  it("rejects upgrades on other paths", async () => {
    await assert.rejects(connect(`ws://127.0.0.1:${spike.info.ports.ws}/other`), /404/);
  });

  it("answers ping with permissive CORS and the private network header", async () => {
    const base = `http://127.0.0.1:${spike.info.ports.ws}/ping`;
    const preflight = await fetch(base, { method: "OPTIONS", headers: { origin: "https://hosted.test", "access-control-request-private-network": "true" } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");
    const get = await fetch(base, { headers: { origin: "https://hosted.test" } });
    assert.equal(get.headers.get("access-control-allow-origin"), "*");
    assert.equal((await get.json()).origin, "https://hosted.test");
    const seen = spike.log.filter((l) => l.kind === "http" && l.method === "OPTIONS").at(-1);
    assert.equal(seen.headers["access-control-request-private-network"], "true");
  });

  it("serves only the listed files", async () => {
    const base = `http://127.0.0.1:${spike.info.ports.http}`;
    for (const path of ["/", "/spike.js", "/data.js", "/storage-worker.js", "/spike.css"]) {
      assert.equal((await fetch(base + path)).status, 200, path);
    }
    for (const path of ["/package.json", "/../package.json", "/%2e%2e/package.json", "/.certs/key.pem", "/src/server.mjs"]) {
      assert.equal((await fetch(base + path)).status, 404, path);
    }
    const page = await fetch(base + "/");
    assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  });
});
