/**
 * Key that groups requests from one client for rate limiting. It comes from
 * the address header that Cloudflare sets and a client cannot override. The
 * key lives in isolate memory only. Nothing writes it to a log or to storage,
 * and nothing sends it upstream.
 *
 * IPv6 clients share a /64 prefix, because a single subscriber usually holds a
 * whole /64 and could otherwise rotate addresses to get a fresh allowance.
 * A request without the header shares the key "unknown".
 */
export function clientKey(request: Request): string {
  const address = request.headers.get("cf-connecting-ip")?.trim();
  if (address === undefined || address === "" || address.length > 64) return "unknown";
  if (!address.includes(":")) return address;
  return ipv6Prefix64(address) ?? address.toLowerCase();
}

function ipv6Prefix64(address: string): string | null {
  if (address.includes(".") || address.includes("%")) return null;
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : (halves[0] ?? "").split(":");
  const tail = halves.length === 2 ? (halves[1] === "" ? [] : (halves[1] ?? "").split(":")) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  return groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(":");
}
