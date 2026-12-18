import { AppError } from '../middleware/errorHandler.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function assertSafePayload(value: unknown, path = 'body', depth = 0): void {
  if (depth > 10) {
    throw new AppError('Request payload exceeds maximum nesting depth.', 400, 'PAYLOAD_TOO_DEEP');
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertSafePayload(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }

  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key.startsWith('$') || key.includes('.') || FORBIDDEN_KEYS.has(key)) {
      throw new AppError(
        `Disallowed key detected in ${path}.`,
        400,
        'UNSAFE_INPUT_KEY'
      );
    }
    assertSafePayload(val, `${path}.${key}`, depth + 1);
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizePhone(phone: string): string {
  const trimmed = phone.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (hasPlus) {
    return `+${digits}`;
  }
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }
  return `+${digits}`;
}

/**
 * Strictly validates an Indian mobile/phone number (`+91XXXXXXXXXX` or `0XXXXXXXXXX` or `XXXXXXXXXX`
 * where subscriber number is 10 digits starting with 6, 7, 8, or 9) and returns canonical `+91XXXXXXXXXX`.
 */
export function parseAndValidateIndianPhone(rawPhone: string): string | null {
  if (typeof rawPhone !== 'string') {
    return null;
  }
  const stripped = rawPhone.trim().replace(/[\s\-().]+/g, '');
  const match = /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(stripped);
  if (!match) {
    return null;
  }
  return `+91${match[1]!}`;
}

export function normalizeInstagramUrl(rawUrl: string): string {
  const url = new URL(rawUrl.trim());
  const hostname = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    (hostname !== 'instagram.com' &&
      hostname !== 'www.instagram.com' &&
      hostname !== 'instagr.am')
  ) {
    throw new Error('Instagram URL must be a valid https://instagram.com/... profile link');
  }
  const cleanPath = url.pathname.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === '/') {
    throw new Error('Instagram URL must include a handle or profile path');
  }
  return `https://www.instagram.com${cleanPath}`;
}

export function slugifyName(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base.length >= 2 ? base : 'creator';
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
