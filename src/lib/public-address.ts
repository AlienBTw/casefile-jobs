import "server-only";

import { BlockList, isIP } from "node:net";

// Which IP addresses are on the public internet. Everything that fetches an
// address someone else chose (postings, links, Claude connector metadata)
// asks here, so the SSRF list is in one place and can't drift.

const RESERVED_IPV4 = [
  ["0.0.0.0", 8], // this network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // old 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
] as const;

const RESERVED_IPV6 = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 32], // NAT64, including the local-use 64:ff9b:1::/48
  ["100::", 64], // discard
  ["2001::", 32], // Teredo
  ["2001:2::", 48], // benchmarking
  ["2001:db8::", 32], // documentation
  ["3fff::", 20], // documentation (RFC 9637)
  ["5f00::", 16], // segment routing (RFC 9602)
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // old site-local
  ["ff00::", 8], // multicast
] as const;

const blocked = new BlockList();
for (const [network, prefix] of RESERVED_IPV6) blocked.addSubnet(network, prefix, "ipv6");
for (const [network, prefix] of RESERVED_IPV4) {
  blocked.addSubnet(network, prefix, "ipv4");
  // The same network written inside IPv6 goes to the same place: mapped
  // (::ffff:a.b.c.d), the old compatible form (::a.b.c.d) and 6to4 (2002:…).
  const [a, b, c, d] = network.split(".").map(Number) as [number, number, number, number];
  const words = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  blocked.addSubnet(`::ffff:${words}`, 96 + prefix, "ipv6");
  blocked.addSubnet(`::${words}`, 96 + prefix, "ipv6");
  blocked.addSubnet(`2002:${words}::`, 16 + prefix, "ipv6");
}

/** Whether an IP address is on the public internet, not a private, local or reserved network. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !blocked.check(address, "ipv4");
  // A zone ID (fe80::1%eth0) only means something on this machine.
  if (version !== 6 || address.includes("%")) return false;
  return !blocked.check(address, "ipv6");
}
