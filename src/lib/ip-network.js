import { isIP } from "node:net";

const UNKNOWN_NETWORK = "unknown";

function maskIpv4(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return UNKNOWN_NETWORK;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return UNKNOWN_NETWORK;
    const value = Number(part);
    if (value < 0 || value > 255) return UNKNOWN_NETWORK;
  }
  return `${Number(parts[0])}.${Number(parts[1])}.${Number(parts[2])}.0/24`;
}

function ipv4ToHextets(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return null;
  }
  return [(parts[0] << 8) | parts[1], (parts[2] << 8) | parts[3]];
}

function parseIpv6(ip) {
  let input = ip.toLowerCase();
  // Embedded IPv4 tail (e.g. ::ffff:192.0.2.1 or 2001:db8::192.0.2.1).
  const lastColon = input.lastIndexOf(":");
  if (lastColon !== -1 && input.slice(lastColon + 1).includes(".")) {
    const hextets = ipv4ToHextets(input.slice(lastColon + 1));
    if (!hextets) return null;
    input = `${input.slice(0, lastColon + 1)}${hextets[0].toString(16)}:${hextets[1].toString(16)}`;
  }

  const halves = input.split("::");
  if (halves.length > 2) return null;
  const parseHalf = (half) => (half === "" ? [] : half.split(":"));
  const left = parseHalf(halves[0]);
  const right = halves.length === 2 ? parseHalf(halves[1]) : [];
  const explicit = [...left, ...right];
  if (explicit.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;

  if (halves.length === 1) {
    if (explicit.length !== 8) return null;
  } else if (explicit.length >= 8) {
    // "::" must stand for at least one zero group.
    return null;
  }

  const groups = explicit.map((part) => Number.parseInt(part, 16));
  if (halves.length === 2) {
    const zeros = new Array(8 - groups.length).fill(0);
    groups.splice(left.length, 0, ...zeros);
  }
  return groups;
}

function compressIpv6(groups) {
  let bestStart = -1;
  let bestLength = 0;
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== 0) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < groups.length && groups[end] === 0) end += 1;
    const length = end - i;
    if (length > bestLength) {
      bestStart = i;
      bestLength = length;
    }
    i = end;
  }

  const hex = groups.map((group) => group.toString(16));
  if (bestLength < 2) return hex.join(":");
  const left = hex.slice(0, bestStart).join(":");
  const right = hex.slice(bestStart + bestLength).join(":");
  if (!left && !right) return "::";
  if (!left) return `::${right}`;
  if (!right) return `${left}::`;
  return `${left}::${right}`;
}

/**
 * Convert a client IP into the coarse network key stored by traffic metrics.
 * IPv4 is masked to /24 and IPv6 to /64. Raw addresses are never returned.
 * Invalid or missing input becomes "unknown".
 */
export function maskNetwork(ip) {
  if (typeof ip !== "string") return UNKNOWN_NETWORK;
  let address = ip.trim().toLowerCase().split("%")[0];
  if (!address) return UNKNOWN_NETWORK;

  // Express commonly reports IPv4 clients as IPv4-mapped IPv6 addresses.
  if (address.startsWith("::ffff:") && isIP(address.slice(7)) === 4) {
    address = address.slice(7);
  }

  const version = isIP(address);
  if (version === 4) return maskIpv4(address);
  if (version !== 6) return UNKNOWN_NETWORK;

  const groups = parseIpv6(address);
  if (!groups) return UNKNOWN_NETWORK;
  const masked = [...groups.slice(0, 4), 0, 0, 0, 0];
  return `${compressIpv6(masked)}/64`;
}
