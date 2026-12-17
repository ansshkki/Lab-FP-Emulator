// "Is this address on the lab network?"  Networks are CIDR strings: "192.168.5.0/24", "127.0.0.1/32", "::1/128".
import net from 'node:net';

export function normalizeIp(addr = '') {
  return addr.startsWith('::ffff:') && net.isIPv4(addr.slice(7)) ? addr.slice(7) : addr;
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
}

function ipv6ToBigInt(ip) {
  let [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : null;
  const parts = t === null ? h : [...h, ...new Array(8 - h.length - t.length).fill('0'), ...t];
  return parts.reduce((n, p) => (n << 16n) | BigInt(parseInt(p || '0', 16)), 0n);
}

export function parseCidr(cidr) {
  const [addr, bitsStr] = String(cidr).trim().split('/');
  if (net.isIPv4(addr)) {
    const bits = bitsStr === undefined ? 32 : Number(bitsStr);
    if (!(bits >= 0 && bits <= 32)) throw new Error(`bad network "${cidr}"`);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return { v: 4, base: (ipv4ToInt(addr) & mask) >>> 0, mask };
  }
  if (net.isIPv6(addr)) {
    const bits = bitsStr === undefined ? 128 : Number(bitsStr);
    if (!(bits >= 0 && bits <= 128)) throw new Error(`bad network "${cidr}"`);
    const mask = bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - bits)) - 1n);
    return { v: 6, base: ipv6ToBigInt(addr) & mask, mask };
  }
  throw new Error(`bad network "${cidr}"`);
}

export function makeNetworkCheck(cidrs) {
  const nets = cidrs.map(parseCidr);
  return (rawIp) => {
    const ip = normalizeIp(rawIp);
    if (net.isIPv4(ip)) {
      const n = ipv4ToInt(ip);
      return nets.some((c) => c.v === 4 && ((n & c.mask) >>> 0) === c.base);
    }
    if (net.isIPv6(ip)) {
      const n = ipv6ToBigInt(ip.split('%')[0]);
      return nets.some((c) => c.v === 6 && (n & c.mask) === c.base);
    }
    return false;
  };
}
