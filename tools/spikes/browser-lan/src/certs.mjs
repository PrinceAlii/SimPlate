// Test-only TLS certificate for the spike server.
//
// The certificate is generated with the openssl command line tool into a
// directory the caller names (default: .certs, which is git-ignored). It is
// never installed into a keychain or trust store. Browsers reject it unless a
// person or a test harness explicitly accepts it.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

const VALID_DAYS = 30;
const RENEW_BEFORE_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * @param {{ dnsNames: string[], ipAddresses: string[] }} names
 */
function namesKey(names) {
  return JSON.stringify({
    dns: [...new Set(names.dnsNames)].sort(),
    ip: [...new Set(names.ipAddresses)].sort(),
  });
}

/**
 * @param {{ dnsNames: string[], ipAddresses: string[] }} names
 */
function opensslConfig(names) {
  const alt = [];
  [...new Set(names.dnsNames)].forEach((name, i) => alt.push(`DNS.${i + 1} = ${name}`));
  [...new Set(names.ipAddresses)].forEach((ip, i) => alt.push(`IP.${i + 1} = ${ip}`));
  return [
    "[req]",
    "distinguished_name = dn",
    "x509_extensions = v3",
    "prompt = no",
    "[dn]",
    "CN = SimPlate browser LAN spike (test only)",
    "[v3]",
    "basicConstraints = critical,CA:FALSE",
    "keyUsage = critical,digitalSignature",
    "extendedKeyUsage = serverAuth",
    "subjectAltName = @alt",
    "[alt]",
    ...alt,
    "",
  ].join("\n");
}

/**
 * Returns a key and certificate for the given names, creating or renewing
 * them in `certDir` when the names changed or the certificate is near expiry.
 *
 * @param {string} certDir
 * @param {{ dnsNames: string[], ipAddresses: string[] }} names
 * @returns {{ key: string, cert: string, created: boolean, validTo: string }}
 */
export function ensureTestCertificate(certDir, names) {
  for (const ip of names.ipAddresses) {
    if (net.isIP(ip) === 0) throw new Error(`Not an IP address: ${ip}`);
  }
  for (const dns of names.dnsNames) {
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(dns)) throw new Error(`Not a DNS name: ${dns}`);
  }

  mkdirSync(certDir, { recursive: true, mode: 0o700 });
  const keyPath = join(certDir, "key.pem");
  const certPath = join(certDir, "cert.pem");
  const namesPath = join(certDir, "names.json");
  const wanted = namesKey(names);

  if (existsSync(keyPath) && existsSync(certPath) && existsSync(namesPath)) {
    const cert = readFileSync(certPath, "utf8");
    const validTo = new Date(new X509Certificate(cert).validTo).getTime();
    if (readFileSync(namesPath, "utf8") === wanted && validTo - Date.now() > RENEW_BEFORE_MS) {
      return {
        key: readFileSync(keyPath, "utf8"),
        cert,
        created: false,
        validTo: new Date(validTo).toISOString(),
      };
    }
  }

  const configPath = join(certDir, "openssl.cnf");
  writeFileSync(configPath, opensslConfig(names), { mode: 0o600 });
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        String(VALID_DAYS),
        "-config",
        configPath,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === "ENOENT") throw new Error("openssl was not found on PATH. Install it to generate the test certificate.");
    throw error;
  } finally {
    rmSync(configPath, { force: true });
  }
  writeFileSync(namesPath, wanted, { mode: 0o600 });

  const cert = readFileSync(certPath, "utf8");
  return {
    key: readFileSync(keyPath, "utf8"),
    cert,
    created: true,
    validTo: new Date(new X509Certificate(cert).validTo).toISOString(),
  };
}
