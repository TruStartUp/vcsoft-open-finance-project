import { promises as dns, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";

export interface TargetPolicy {
  allowedHosts: readonly string[];
  allowPrivateTargets: boolean;
}

export type TargetRefusal =
  | "notification_uri_invalid"
  | "notification_scheme_not_allowed"
  | "notification_host_not_allowed"
  | "notification_address_not_allowed";

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

export const systemResolver: Resolver = (hostname) => dns.lookup(hostname, { all: true, verbatim: true });

const NON_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv6");
}

const MAPPED_IPV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const MAPPED_IPV4_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

export function isPublicAddress(address: string): boolean {
  const mapped = MAPPED_IPV4.exec(address);
  if (mapped) return isPublicAddress(mapped[1]!);
  const hex = MAPPED_IPV4_HEX.exec(address);
  if (hex) {
    const value = (parseInt(hex[1]!, 16) << 16) | parseInt(hex[2]!, 16);
    return isPublicAddress([24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join("."));
  }
  const family = isIP(address);
  if (family === 0) return false;
  return !NON_PUBLIC.check(address, family === 4 ? "ipv4" : "ipv6");
}

function bareHost(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
}

function isLocalName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || !host.includes(".") || host.endsWith(".internal") || host.endsWith(".local");
}

export function hostAllowed(host: string, allowedHosts: readonly string[]): boolean {
  if (allowedHosts.length === 0) return true;
  return allowedHosts.some((entry) => (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) : host === entry));
}

/** Checks a notification URI without network access: scheme, credentials, fragment, host list and literal addresses. */
export function checkTargetUrl(value: string, policy: TargetPolicy): TargetRefusal | null {
  const url = URL.parse(value);
  if (!url || url.hash || url.username || url.password || !url.hostname) return "notification_uri_invalid";
  if (url.protocol !== "https:" && url.protocol !== "http:") return "notification_scheme_not_allowed";
  const host = bareHost(url);
  const literal = isIP(host) !== 0;
  const privateTarget = literal ? !isPublicAddress(host) : isLocalName(host);
  if (url.protocol === "http:" && !(policy.allowPrivateTargets && privateTarget)) return "notification_scheme_not_allowed";
  if (privateTarget && !policy.allowPrivateTargets) return "notification_address_not_allowed";
  if (!privateTarget && !hostAllowed(host, policy.allowedHosts)) return "notification_host_not_allowed";
  return null;
}

/** Checks the addresses a target resolved to, right before connecting to them. */
export function checkResolvedAddresses(url: URL, addresses: readonly LookupAddress[], policy: TargetPolicy): TargetRefusal | null {
  if (addresses.length === 0) return "notification_address_not_allowed";
  const publicCount = addresses.filter((entry) => isPublicAddress(entry.address)).length;
  if (publicCount < addresses.length && !policy.allowPrivateTargets) return "notification_address_not_allowed";
  if (url.protocol === "http:" && publicCount > 0) return "notification_scheme_not_allowed";
  return null;
}

export const TARGET_REFUSAL_MESSAGES: Record<TargetRefusal, string> = {
  notification_uri_invalid: "must be an absolute URL without credentials or fragment",
  notification_scheme_not_allowed: "must use https (plain http only reaches private development targets outside production)",
  notification_host_not_allowed: "host is not in the list of allowed notification hosts",
  notification_address_not_allowed: "must not point to a private, loopback or reserved address",
};
