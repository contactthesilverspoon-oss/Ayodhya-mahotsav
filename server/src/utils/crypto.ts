import crypto from 'node:crypto';
import net from 'node:net';
import bcrypt from 'bcryptjs';

const BCRYPT_ROUNDS = 12;
const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function formatCanonicalIpv4(octets: number[]): string {
  return octets.join('.');
}

function expandIpv6Hextets(rawIpv6: string): number[] | null {
  const lower = rawIpv6.toLowerCase();
  const hasDoubleColon = lower.includes('::');
  if (hasDoubleColon && lower.indexOf('::') !== lower.lastIndexOf('::')) {
    return null;
  }

  const expandGroup = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (part.includes('.')) {
        if (i !== parts.length - 1 || !net.isIPv4(part)) return null;
        const octets = part.split('.').map((n) => Number.parseInt(n, 10));
        if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
          return null;
        }
        out.push(((octets[0]! << 8) | octets[1]!) >>> 0);
        out.push(((octets[2]! << 8) | octets[3]!) >>> 0);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };

  const [leftRaw, rightRaw] = hasDoubleColon ? lower.split('::') : [lower, undefined];
  const left = expandGroup(leftRaw ?? '');
  if (!left) return null;

  if (!hasDoubleColon) {
    return left.length === 8 ? left : null;
  }

  const right = expandGroup(rightRaw ?? '');
  if (!right) return null;

  const missingZeros = 8 - (left.length + right.length);
  if (missingZeros < 1) return null;

  return [...left, ...Array<number>(missingZeros).fill(0), ...right];
}

function formatCanonicalIpv6(hextets: number[]): string {
  // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d) to canonical IPv4
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    return formatCanonicalIpv4([
      (hextets[6]! >> 8) & 0xff,
      hextets[6]! & 0xff,
      (hextets[7]! >> 8) & 0xff,
      hextets[7]! & 0xff,
    ]);
  }

  let bestStart = -1;
  let bestLen = 1;
  let curStart = -1;
  let curLen = 0;

  for (let i = 0; i < 8; i += 1) {
    if (hextets[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen += 1;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }

  if (bestLen < 2 || bestStart === -1) {
    return hextets.map((h) => h.toString(16)).join(':');
  }

  const left = hextets
    .slice(0, bestStart)
    .map((h) => h.toString(16))
    .join(':');
  const right = hextets
    .slice(bestStart + bestLen)
    .map((h) => h.toString(16))
    .join(':');
  return `${left}::${right}`;
}

/**
 * Normalizes IPv4, IPv4-mapped IPv6, and IPv6 strings into canonical lowercase representation
 * before HMAC hashing so formatting differences (::ffff:, uppercase hex, leading zeros, ports)
 * cannot fragment tracking across requests.
 */
export function normalizeIpAddress(rawIp: string | undefined | null): string {
  if (typeof rawIp !== 'string') {
    return 'unknown';
  }

  let candidate = rawIp.trim();
  if (!candidate || candidate.toLowerCase() === 'unknown') {
    return 'unknown';
  }

  // Strip [bracketed]:port for IPv6
  if (candidate.startsWith('[')) {
    const closeIdx = candidate.indexOf(']');
    if (closeIdx > 1) {
      candidate = candidate.slice(1, closeIdx);
    }
  }

  // Strip IPv6 zone ID (e.g., %eth0)
  const zoneIdx = candidate.indexOf('%');
  if (zoneIdx > 0) {
    candidate = candidate.slice(0, zoneIdx);
  }

  // Strip IPv4 :port suffix
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(candidate)) {
    candidate = candidate.slice(0, candidate.lastIndexOf(':'));
  }

  const ipVersion = net.isIP(candidate);
  if (ipVersion === 4) {
    const octets = candidate.split('.').map((n) => Number.parseInt(n, 10));
    return formatCanonicalIpv4(octets);
  }
  if (ipVersion === 6) {
    const hextets = expandIpv6Hextets(candidate);
    if (hextets) {
      return formatCanonicalIpv6(hextets);
    }
    return candidate.toLowerCase();
  }

  return 'unknown';
}

export async function hashPassword(plainPassword: string): Promise<string> {
  return bcrypt.hash(plainPassword, BCRYPT_ROUNDS);
}

export async function verifyPassword(
  plainPassword: string,
  passwordHash: string
): Promise<boolean> {
  return bcrypt.compare(plainPassword, passwordHash);
}

export function hmacSha256(secret: string, value: string): string {
  return crypto.createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateRandomToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function signToken(value: string, secret: string): string {
  const sig = hmacSha256(secret, value);
  return `${value}.${sig}`;
}

export function verifySignedToken(signedValue: string, secret: string): string | null {
  const dotIdx = signedValue.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === signedValue.length - 1) {
    return null;
  }
  const value = signedValue.slice(0, dotIdx);
  const sig = signedValue.slice(dotIdx + 1);
  const expected = hmacSha256(secret, value);
  return timingSafeEqualHex(sig, expected) ? value : null;
}

/**
 * Generates an unambiguous 16-character cryptographically random code (~80 bits entropy)
 * formatted as AYM-XXXX-XXXX-XXXX-XXXX.
 */
export function generateRegistrationAccessCode(): {
  plainCode: string;
  normalizedCode: string;
  last4: string;
} {
  const chars: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    const idx = crypto.randomInt(0, ACCESS_CODE_ALPHABET.length);
    chars.push(ACCESS_CODE_ALPHABET[idx]!);
  }
  const raw = chars.join('');
  const plainCode = `AYM-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
  return {
    plainCode,
    normalizedCode: normalizeAccessCode(plainCode),
    last4: raw.slice(12, 16),
  };
}

export function normalizeAccessCode(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/^AYM-?/, '')
    .replace(/[\s-]+/g, '');
}
