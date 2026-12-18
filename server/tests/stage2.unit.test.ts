import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import {
  signStaffSessionToken,
  signVoterSessionToken,
  verifyStaffSessionToken,
  verifyVoterSessionToken,
} from '../src/services/auth.service.js';
import { hashOptionalClientSignals } from '../src/services/deviceRisk.service.js';
import { resolveEventVotingStatus } from '../src/services/event.service.js';
import {
  decryptJsonPii,
  encryptJsonPii,
  generateRegistrationAccessCode,
  hashPassword,
  hmacSha256,
  normalizeAccessCode,
  signToken,
  verifyPassword,
  verifySignedToken,
} from '../src/utils/crypto.js';
import { sanitizeMetadata } from '../src/utils/logger.js';
import {
  assertSafePayload,
  normalizeEmail,
  normalizeInstagramUrl,
  normalizePhone,
  slugifyName,
} from '../src/utils/sanitize.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '5000',
  CLIENT_ORIGIN: 'http://localhost:5173',
  STAFF_JWT_SECRET: 'test-staff-jwt-secret-32-chars-minimum-01',
  VOTER_JWT_SECRET: 'test-voter-jwt-secret-32-chars-minimum-02',
  COOKIE_SECRET: 'test-cookie-secret-at-least-32-chars-03',
  CSRF_SECRET: 'test-csrf-secret-at-least-32-chars-0004',
  VOTER_IDENTITY_HMAC_SECRET: 'test-voter-hmac-secret-32-chars-min-05',
  ACCESS_CODE_HMAC_SECRET: 'test-code-hmac-secret-32-chars-min-006',
  DEVICE_HMAC_SECRET: 'test-device-hmac-secret-32-chars-min-07',
  IP_HASH_SALT: 'test-ip-hash-salt-at-least-32-chars-008',
});

describe('Stage 2 Unit Tests — Crypto, Sanitization, Schedule, Auth Tokens & Guards', () => {
  it('generates high-entropy registration codes and normalizes user input', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const code = generateRegistrationAccessCode();
      expect(code.plainCode).toMatch(/^AYM-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(code.last4).toBe(code.plainCode.slice(-4));
      expect(normalizeAccessCode(code.plainCode.toLowerCase())).toBe(code.normalizedCode);
      expect(normalizeAccessCode(`  aym ${code.normalizedCode} `)).toBe(code.normalizedCode);
      generated.add(code.normalizedCode);
    }
    expect(generated.size).toBe(50);
  });

  it('hashes and verifies passwords with bcrypt and HMAC-signed tokens', async () => {
    const hash = await hashPassword('AyodhyaStrong#2026');
    expect(hash).not.toContain('AyodhyaStrong');
    expect(await verifyPassword('AyodhyaStrong#2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword', hash)).toBe(false);

    const signed = signToken('install-abc-123', testEnv.deviceHmacSecret);
    expect(verifySignedToken(signed, testEnv.deviceHmacSecret)).toBe('install-abc-123');
    expect(verifySignedToken(`${signed}tamper`, testEnv.deviceHmacSecret)).toBeNull();

    expect(hmacSha256(testEnv.voterIdentityHmacSecret, 'sub-1')).toHaveLength(64);
  });

  it('enforces NoSQL payload sanitization and normalizes emails, phones, and Instagram URLs', () => {
    expect(() => assertSafePayload({ email: { $ne: null } })).toThrow(/Disallowed key/);
    expect(() => assertSafePayload({ 'user.role': 'admin' })).toThrow(/Disallowed key/);
    expect(() => assertSafePayload(JSON.parse('{"__proto__": {"admin": true}}'))).toThrow(
      /Disallowed key/
    );

    expect(normalizeEmail('  User.Name@Example.COM ')).toBe('user.name@example.com');
    expect(normalizePhone('9876543210')).toBe('+919876543210');
    expect(normalizePhone('+91 98765-43210')).toBe('+919876543210');
    expect(normalizeInstagramUrl('https://instagram.com/ayodhya_creator/')).toBe(
      'https://www.instagram.com/ayodhya_creator'
    );
    expect(() => normalizeInstagramUrl('http://instagram.com/creator')).toThrow();
    expect(() => normalizeInstagramUrl('https://evil.example/creator')).toThrow();
    expect(slugifyName('Ananya Mishra!!')).toBe('ananya-mishra');
  });

  it('computes server-side Asia/Kolkata event status accurately across boundaries', () => {
    const config = {
      startAt: new Date('2026-12-18T00:00:00+05:30'),
      endAt: new Date('2027-01-06T23:59:59+05:30'),
      isPaused: false,
    };

    expect(
      resolveEventVotingStatus(config, new Date('2026-12-17T23:59:59+05:30'))
    ).toBe('scheduled');
    expect(
      resolveEventVotingStatus(config, new Date('2026-12-18T00:00:00+05:30'))
    ).toBe('active');
    expect(
      resolveEventVotingStatus(
        { ...config, isPaused: true },
        new Date('2026-12-25T12:00:00+05:30')
      )
    ).toBe('paused');
    expect(
      resolveEventVotingStatus(config, new Date('2027-01-06T23:59:59+05:30'))
    ).toBe('active');
    expect(
      resolveEventVotingStatus(
        { ...config, isPaused: true },
        new Date('2027-01-07T00:00:00+05:30')
      )
    ).toBe('closed');
  });

  it('signs and isolates staff vs voter JWT sessions and redacts log metadata', () => {
    const staffJwt = signStaffSessionToken(
      { sub: '507f1f77bcf86cd799439011', role: 'mediator', tv: 0 },
      testEnv
    );
    expect(verifyStaffSessionToken(staffJwt, testEnv)).toEqual({
      sub: '507f1f77bcf86cd799439011',
      role: 'mediator',
      tv: 0,
    });
    expect(() => verifyVoterSessionToken(staffJwt, testEnv)).toThrow();

    const voterJwt = signVoterSessionToken(
      {
        sub: 'synthetic-sub-999',
        email: 'synthetic@example.test',
        name: 'Synthetic Voter',
        emailVerified: true,
      },
      testEnv
    );
    expect(verifyVoterSessionToken(voterJwt, testEnv).sub).toBe('synthetic-sub-999');
    expect(() => verifyStaffSessionToken(voterJwt, testEnv)).toThrow();

    const redacted = sanitizeMetadata({
      password: 'secret-password',
      nested: { idToken: 'raw-token', accessCode: 'AYM-1234', safeField: 'ok' },
    });
    expect(redacted.password).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).idToken).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).accessCode).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).safeField).toBe('ok');

    expect(hashOptionalClientSignals(undefined, testEnv.deviceHmacSecret)).toBeNull();
    expect(
      hashOptionalClientSignals({ timezone: 'Asia/Kolkata' }, testEnv.deviceHmacSecret)
    ).toHaveLength(64);
  });

  it('enforces CSRF, NoSQL sanitizer, and auth middleware on Express routes', async () => {
    const app = createApp(testEnv);

    // CSRF required for mutations
    const missingCsrf = await request(app)
      .post('/api/auth/staff/login')
      .send({ email: 'owner@ayodhya.test', password: 'pw' });
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body.error.code).toBe('CSRF_TOKEN_MISSING');

    // Acquire CSRF cookie + token
    const agent = request.agent(app);
    const csrfRes = await agent.get('/api/auth/csrf');
    expect(csrfRes.status).toBe(200);
    const csrfToken = csrfRes.body.csrfToken as string;

    // NoSQL operator key rejected even with valid CSRF
    const nosqlRes = await agent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrfToken)
      .send({ email: { $gt: '' }, password: 'pw' });
    expect(nosqlRes.status).toBe(400);
    expect(nosqlRes.body.error.code).toBe('UNSAFE_INPUT_KEY');

    // Protected admin & staff & voter endpoints reject unauthenticated callers
    const adminRes = await agent.get('/api/admin/overview');
    expect(adminRes.status).toBe(401);

    const staffRes = await agent.get('/api/staff/codes');
    expect(staffRes.status).toBe(401);

    const voteRes = await agent
      .post('/api/votes')
      .set('X-CSRF-Token', csrfToken)
      .send({ influencerSlug: 'anyone', turnstileToken: 'tok' });
    expect(voteRes.status).toBe(401);
    expect(voteRes.body.error.code).toBe('VOTER_UNAUTHENTICATED');

    // Device context issues signed am_install_id cookie
    const devCtx = await agent.get('/api/voter/device-context');
    expect(devCtx.status).toBe(200);
    const setCookies = devCtx.headers['set-cookie'] as unknown as string[] | undefined;
    expect(setCookies?.some((c) => c.startsWith('am_install_id='))).toBe(true);
  });

  it('encrypts and decrypts voter PII consistently with the same key and preserves decryptability of prior records', () => {
    const prodKey =
      '1f2e3d4c5b6a79887766554433221100fedcba98765432100123456789abcdef';
    const aad = hmacSha256(testEnv.voterIdentityHmacSecret, 'sub-pii-compat-1');
    const payload = {
      fullName: 'Ananya Verma',
      verifiedEmail: 'ananya.verma@gmail.com',
      age: 24,
      residentialAddress: '14 Civil Lines, Ayodhya, UP 224001',
      phone: '+919876543210',
    };

    const envelope = encryptJsonPii(payload, prodKey, aad);
    expect(decryptJsonPii<typeof payload>(envelope, prodKey, aad)).toEqual(payload);

    // Wrong key or tampered AAD must fail authenticated decryption
    const wrongKey =
      'fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe';
    expect(() => decryptJsonPii(envelope, wrongKey, aad)).toThrow();
    expect(() => decryptJsonPii(envelope, prodKey, 'wrong-aad')).toThrow();

    // Compatibility check: records encrypted under dev/prior key material remain decryptable
    const legacyTestKey = 'voter-pii-encryption-key-min-32-chars-109';
    const priorEnvelope = encryptJsonPii(payload, legacyTestKey, aad);
    expect(decryptJsonPii<typeof payload>(priorEnvelope, legacyTestKey, aad)).toEqual(
      payload
    );
  });
});
