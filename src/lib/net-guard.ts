import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

export type GuardErrorCode = "address_not_allowed" | "port_not_allowed" | "host_not_found";

export class GuardError extends Error {
  constructor(readonly code: GuardErrorCode) {
    super(code);
  }
}

// Everything that is not public unicast: private, loopback, link-local, CGNAT, documentation, multicast, reserved,
// and IPv6 forms that embed or translate IPv4 (mapped, translated, compatible, NAT64, 6to4, Teredo).
// Separate lists: a BlockList matches IPv4 addresses against IPv4-mapped IPv6 rules, so mixing them blocks every IPv4.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blockedV4.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 96], ["::ffff:0:0", 96], ["::ffff:0:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["fec0::", 10], ["100::", 64], ["2001::", 32], ["2001:db8::", 32],
  ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blockedV6.addSubnet(network, prefix, "ipv6");

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blockedV4.check(address, "ipv4");
  if (family === 6) return blockedV6.check(address, "ipv6");
  return true;
}

/** Test hook (local compose only): exact hostnames that may be private, use any port and self-signed TLS. */
export function isInsecureTestHost(host: string): boolean {
  const hosts = (process.env.INSECURE_MAIL_TEST_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase());
  return hosts.includes(host.toLowerCase());
}
if (process.env.INSECURE_MAIL_TEST_HOSTS) {
  console.warn(`INSECURE_MAIL_TEST_HOSTS is set (${process.env.INSECURE_MAIL_TEST_HOSTS}): never use this in production`);
}

/** A DNS host name as members type it for mail servers (lower case). */
export const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

const PORTS = { smtp: [465, 587], imap: [993, 143] } as const;

export function assertMailPort(kind: keyof typeof PORTS, host: string, port: number) {
  if (!isInsecureTestHost(host) && !(PORTS[kind] as readonly number[]).includes(port)) throw new GuardError("port_not_allowed");
}

/** STARTTLS ports are 587 and 143; every other allowed port is implicit TLS. */
export const usesImplicitTls = (kind: keyof typeof PORTS, port: number) => port !== (kind === "smtp" ? 587 : 143);

/**
 * Resolves a mail host and returns the address to connect to. Refuses the host if any of its addresses is not public,
 * and the caller connects to the returned address (not the name), so a second DNS answer cannot redirect the socket.
 */
export async function resolvePublicHost(host: string, resolve = lookup): Promise<string> {
  if (isInsecureTestHost(host)) return host;
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new GuardError("address_not_allowed");
    return host;
  }
  let addresses: { address: string }[];
  try {
    addresses = await resolve(host, { all: true, verbatim: true });
  } catch {
    throw new GuardError("host_not_found");
  }
  if (addresses.length === 0) throw new GuardError("host_not_found");
  if (addresses.some(({ address }) => isBlockedAddress(address))) throw new GuardError("address_not_allowed");
  return addresses[0].address;
}
