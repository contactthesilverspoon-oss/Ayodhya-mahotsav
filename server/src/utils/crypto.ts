import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

const BCRYPT_ROUNDS = 12;
const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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
