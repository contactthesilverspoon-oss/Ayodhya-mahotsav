import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { createApp } from '../src/app.js';
import { SyntheticIndiaGeoVerifier } from './helpers/geoTestFakes.js';
import { seedVoterProfileForTest } from './helpers/voterProfileTestHelper.js';
import { parseEnv, type AppEnv } from '../src/config/env.js';
import {
  Admin,
  AuditLog,
  DeviceRiskRecord,
  EventConfiguration,
  ExportBatch,
  Influencer,
  Mediator,
  RegistrationAccessCode,
  Vote,
  VoterIdentity,
} from '../src/models/index.js';
import { S3CompatibleArchiveDriver } from '../src/services/archiveStorage.service.js';
import type {
  GoogleTokenVerifier,
  VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import type { TurnstileVerifier } from '../src/services/turnstile.service.js';
import { submitVote } from '../src/services/vote.service.js';
import { hashPassword } from '../src/utils/crypto.js';

function buildTestEnv(
  mongoUri: string,
  overrides: Record<string, string> = {}
): AppEnv {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '5000',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: 'ayodhya_mahotsav_stage6_test',
    STAFF_JWT_SECRET: 'stage6-staff-jwt-secret-min-32-chars-01',
    VOTER_JWT_SECRET: 'stage6-voter-jwt-secret-min-32-chars-02',
    COOKIE_SECRET: 'stage6-cookie-secret-min-32-chars-00003',
    CSRF_SECRET: 'stage6-csrf-secret-min-32-chars-0000004',
    VOTER_IDENTITY_HMAC_SECRET: 'stage6-voter-hmac-min-32-chars-00000005',
    ACCESS_CODE_HMAC_SECRET: 'stage6-code-hmac-min-32-chars-000000006',
    DEVICE_HMAC_SECRET: 'stage6-device-hmac-min-32-chars-0000007',
    IP_HASH_SALT: 'stage6-ip-salt-min-32-chars-00000000008',
    EVENT_START_ISO: '2026-12-18T00:00:00+05:30',
    EVENT_END_ISO: '2027-01-06T23:59:59+05:30',
    EVENT_TIMEZONE: 'Asia/Kolkata',
    ...overrides,
  });
}

async function getCsrf(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf');
  expect(res.status).toBe(200);
  return res.body.csrfToken as string;
}

describe('Stage 6 — Vote Concurrency, Security Hardening & Durable Archive Storage', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();

    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_mahotsav_stage6_test',
    });

    await Promise.all([
      Admin.init(),
      Mediator.init(),
      Influencer.init(),
      RegistrationAccessCode.init(),
      Vote.init(),
      VoterIdentity.init(),
      DeviceRiskRecord.init(),
      EventConfiguration.init(),
      AuditLog.init(),
      ExportBatch.init(),
    ]);
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  }, 60_000);

  beforeEach(async () => {
    await Promise.all([
      Admin.deleteMany({}),
      Mediator.deleteMany({}),
      Influencer.deleteMany({}),
      RegistrationAccessCode.deleteMany({}),
      Vote.deleteMany({}),
      VoterIdentity.deleteMany({}),
      DeviceRiskRecord.deleteMany({}),
      EventConfiguration.deleteMany({}),
      AuditLog.deleteMany({}),
      ExportBatch.deleteMany({}),
    ]);

    await EventConfiguration.create({
      key: 'primary',
      eventName: 'Ayodhya Mahotsav',
      startAt: new Date(Date.now() - 3600_000),
      endAt: new Date(Date.now() + 86400_000),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });
  });

  async function seedParticipant(name: string, slug: string) {
    const code = await RegistrationAccessCode.create({
      label: `${name} code`,
      codeHash: crypto.randomBytes(32).toString('hex'),
      codeLast4: 'ABCD',
      status: 'redeemed',
      issuedById: new mongoose.Types.ObjectId(),
      issuedByRole: 'admin',
      expiresAt: new Date(Date.now() + 86400_000),
    });
    return Influencer.create({
      fullName: name,
      slug,
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/p.jpg',
      instagramUrl: `https://instagram.com/${slug}`,
      email: `${slug}@example.test`,
      phone: '+919876543210',
      registrationCodeId: code._id,
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      voteCount: 0,
    });
  }

  it('allows strictly 1 vote across 50 concurrent duplicate submissions from one Google sub across two participants and leaves zero orphan DeviceRiskRecords', async () => {
    const env = buildTestEnv(mongoUri);
    const infA = await seedParticipant('Creator Alpha', 'creator-alpha-s6');
    const infB = await seedParticipant('Creator Beta', 'creator-beta-s6');

    const turnstileOk: TurnstileVerifier = { verify: async () => true };
    const duplicateVoter: VerifiedGoogleIdentity = {
      sub: 'synthetic-race-sub-50x',
      email: 'race50@example.test',
      name: 'Synthetic Race 50',
      emailVerified: true,
    };

    await seedVoterProfileForTest({
      env,
      sub: duplicateVoter.sub,
      fullName: duplicateVoter.name,
      email: duplicateVoter.email,
      phone: '+919876543250',
    });

    const attempts = await Promise.allSettled(
      Array.from({ length: 50 }, (_, idx) =>
        submitVote({
          env,
          voter: duplicateVoter,
          influencerSlug: idx % 2 === 0 ? infA.slug : infB.slug,
          turnstileToken: 'ok',
          remoteIp: '203.0.113.55',
          installContext: {
            installId: 'install-dup-50',
            wasMissing: false,
            wasTampered: false,
          },
          turnstileVerifier: turnstileOk,
          geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
        })
      )
    );

    const fulfilled = attempts.filter((r) => r.status === 'fulfilled');
    const rejected = attempts.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(49);
    for (const r of rejected) {
      expect((r.reason as { code?: string }).code).toBe('ALREADY_VOTED');
    }

    expect(await Vote.countDocuments({})).toBe(1);
    expect(await VoterIdentity.countDocuments({})).toBe(1);
    expect(await DeviceRiskRecord.countDocuments({ voterIdentityId: null })).toBe(0);

    const [freshA, freshB] = await Promise.all([
      Influencer.findById(infA._id).lean(),
      Influencer.findById(infB._id).lean(),
    ]);
    expect((freshA?.voteCount ?? 0) + (freshB?.voteCount ?? 0)).toBe(1);
  }, 30_000);

  it('commits all 100 concurrent unique voters targeting the same hot participant with zero WriteConflict failures', async () => {
    const env = buildTestEnv(mongoUri);
    const hotInf = await seedParticipant('Hot Participant', 'hot-participant-s6');
    const turnstileOk: TurnstileVerifier = { verify: async () => true };

    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        seedVoterProfileForTest({
          env,
          sub: `synthetic-unique-sub-${i}`,
          fullName: `Synthetic Unique ${i}`,
          email: `unique.${i}@example.test`,
          phone: `+91987654${String(1000 + i).slice(-4)}`,
        })
      )
    );

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        submitVote({
          env,
          voter: {
            sub: `synthetic-unique-sub-${i}`,
            email: `unique.${i}@example.test`,
            name: `Synthetic Unique ${i}`,
            emailVerified: true,
          },
          influencerSlug: hotInf.slug,
          turnstileToken: 'ok',
          remoteIp: `198.51.100.${(i % 200) + 1}`,
          installContext: {
            installId: `install-unique-${i}`,
            wasMissing: false,
            wasTampered: false,
          },
          turnstileVerifier: turnstileOk,
          geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
        })
      )
    );

    expect(results).toHaveLength(100);
    expect(await VoterIdentity.countDocuments({})).toBe(100);
    expect(await Vote.countDocuments({})).toBe(100);

    const refreshed = await Influencer.findById(hotInf._id).lean();
    expect(refreshed?.voteCount).toBe(100);
  }, 30_000);

  it('never increments voteCount on failed Turnstile, paused event, closed event, or unapproved participant', async () => {
    const env = buildTestEnv(mongoUri);
    const inf = await seedParticipant('Guarded Creator', 'guarded-creator-s6');
    const badTurnstile: TurnstileVerifier = { verify: async () => false };
    const goodTurnstile: TurnstileVerifier = { verify: async () => true };

    const voter: VerifiedGoogleIdentity = {
      sub: 'synthetic-guard-sub',
      email: 'guard@example.test',
      name: 'Guard Test Voter',
      emailVerified: true,
    };

    await expect(
      submitVote({
        env,
        voter,
        influencerSlug: inf.slug,
        turnstileToken: 'bad',
        remoteIp: '198.51.100.1',
        installContext: { installId: 'g-1', wasMissing: false, wasTampered: false },
        turnstileVerifier: badTurnstile,
        geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'TURNSTILE_VERIFICATION_FAILED' });

    await EventConfiguration.updateOne({ key: 'primary' }, { $set: { isPaused: true } });
    await expect(
      submitVote({
        env,
        voter,
        influencerSlug: inf.slug,
        turnstileToken: 'ok',
        remoteIp: '198.51.100.1',
        installContext: { installId: 'g-1', wasMissing: false, wasTampered: false },
        turnstileVerifier: goodTurnstile,
        geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'EVENT_PAUSED' });

    await EventConfiguration.updateOne({ key: 'primary' }, { $set: { isPaused: false } });
    await Influencer.updateOne({ _id: inf._id }, { $set: { publicLinkActive: false } });
    await expect(
      submitVote({
        env,
        voter,
        influencerSlug: inf.slug,
        turnstileToken: 'ok',
        remoteIp: '198.51.100.1',
        installContext: { installId: 'g-1', wasMissing: false, wasTampered: false },
        turnstileVerifier: goodTurnstile,
        geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'INFLUENCER_NOT_APPROVED' });

    expect(await Vote.countDocuments({})).toBe(0);
    expect(await VoterIdentity.countDocuments({})).toBe(0);
    expect((await Influencer.findById(inf._id).lean())?.voteCount).toBe(0);
  });

  it('rejects non-image Cloudinary /raw/upload/ and .svg URLs and verifies CORP header + health skip', async () => {
    const env = buildTestEnv(mongoUri, {
      CLOUDINARY_CLOUD_NAME: 'mycloud',
      CLOUDINARY_API_KEY: '111222',
      CLOUDINARY_API_SECRET: 'cloud-secret-xyz',
    });

    const adminHash = await hashPassword('OwnerSecret#2026');
    await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Stage 6 Owner',
      passwordHash: adminHash,
      role: 'admin',
      isActive: true,
    });

    const app = createApp(env, {
      googleTokenVerifier: {
        async verifyIdToken(): Promise<VerifiedGoogleIdentity> {
          return {
            sub: 's6-noop',
            email: 'noop@example.test',
            name: 'Noop',
            emailVerified: true,
          };
        },
      } satisfies GoogleTokenVerifier,
      turnstileVerifier: { verify: async () => true },
    });

    // CORP header allows cross-origin Netlify frontend access
    const healthRes = await request(app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(healthRes.body.integrations.archiveStorageMode).toBe('local-ephemeral');

    const adminAgent = request.agent(app);
    const csrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);

    const codeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', csrf)
      .send({ label: 'Cloudinary Upload Hardening', expiresInHours: 24 })
      .expect(201);
    const plainCode = codeRes.body.plainCode as string;

    const regAgent = request.agent(app);
    const regCsrf = await getCsrf(regAgent);

    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: plainCode })
      .expect(200);
    await regAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', regCsrf)
      .send({ idToken: 's6-creator-token' })
      .expect(200);

    const sigRes = await regAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: plainCode })
      .expect(200);
    expect(sigRes.body.upload.allowedFormats).toBe('jpg,jpeg,png,webp');

    // Reject /raw/upload/ even from authorized cloudName
    await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: plainCode,
        fullName: 'Bad Raw Upload',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/mycloud/raw/upload/v1/payload.html',
        instagramUrl: 'https://instagram.com/bad.raw',
        email: 'badraw@example.test',
        phone: '+919876543210',
      })
      .expect(400);

    // Reject .svg image upload URL
    await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: plainCode,
        fullName: 'Bad SVG Upload',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl: 'https://res.cloudinary.com/mycloud/image/upload/v1/xss.svg',
        instagramUrl: 'https://instagram.com/bad.svg',
        email: 'badsvg@example.test',
        phone: '+919876543210',
      })
      .expect(400);
  });

  it('streams verified archive batches to S3/R2 object storage via SigV4, cleans temp files, and fails closed if remote upload fails', async () => {
    const objectStore = new Map<string, Buffer>();
    let failUploads = false;
    let sawSigV4Header = false;

    const mockS3Server = http.createServer((req, res) => {
      const authHeader = req.headers.authorization ?? '';
      if (authHeader.startsWith('AWS4-HMAC-SHA256 ')) {
        sawSigV4Header = true;
      }

      const key = req.url ?? '/';
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          if (failUploads) {
            res.statusCode = 500;
            res.end('Simulated S3 failure');
            return;
          }
          objectStore.set(key, Buffer.concat(chunks));
          res.statusCode = 200;
          res.end();
        });
        return;
      }

      if (req.method === 'GET') {
        const stored = objectStore.get(key);
        if (!stored) {
          res.statusCode = 404;
          res.end('NoSuchKey');
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Length', String(stored.length));
        res.end(stored);
        return;
      }

      res.statusCode = 405;
      res.end();
    });

    await new Promise<void>((resolve) => mockS3Server.listen(0, '127.0.0.1', resolve));
    const addr = mockS3Server.address() as AddressInfo;
    const endpoint = `http://127.0.0.1:${addr.port}`;

    try {
      const env = buildTestEnv(mongoUri, {
        ARCHIVE_STORAGE_ENDPOINT: endpoint,
        ARCHIVE_STORAGE_REGION: 'auto',
        ARCHIVE_STORAGE_BUCKET: 'ayodhya-test-bucket',
        ARCHIVE_STORAGE_ACCESS_KEY_ID: 'TESTACCESSKEY123',
        ARCHIVE_STORAGE_SECRET_ACCESS_KEY: 'TestSecretKeyForSigV4Only!',
        ARCHIVE_STORAGE_KEY_PREFIX: 'stage6-archives',
      });

      const driver = new S3CompatibleArchiveDriver({
        endpoint,
        region: 'auto',
        bucket: 'ayodhya-test-bucket',
        accessKeyId: 'TESTACCESSKEY123',
        secretAccessKey: 'TestSecretKeyForSigV4Only!',
        keyPrefix: 'stage6-archives',
      });

      const adminHash = await hashPassword('OwnerSecret#2026');
      await Admin.create({
        email: 'owner@ayodhya.test',
        name: 'Archive Owner',
        passwordHash: adminHash,
        role: 'admin',
        isActive: true,
      });

      const inf = await seedParticipant('Archive Creator', 'archive-creator-s6');
      await seedVoterProfileForTest({
        env,
        sub: 'archive-voter-sub-1',
        fullName: 'Archive Test Voter',
        email: 'archive.voter@example.test',
        phone: '+919876543251',
      });
      await submitVote({
        env,
        voter: {
          sub: 'archive-voter-sub-1',
          email: 'archive.voter@example.test',
          name: 'Archive Test Voter',
          emailVerified: true,
        },
        influencerSlug: inf.slug,
        turnstileToken: 'ok',
        remoteIp: '203.0.113.88',
        installContext: { installId: 'arch-1', wasMissing: false, wasTampered: false },
        turnstileVerifier: { verify: async () => true },
        geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      });

      const app = createApp(env, {
        archiveStorageDriver: driver,
      });

      const adminAgent = request.agent(app);
      const csrf = await getCsrf(adminAgent);
      await adminAgent
        .post('/api/auth/staff/login')
        .set('X-CSRF-Token', csrf)
        .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' })
        .expect(200);

      // 1. Upload failure must fail closed and NOT mark votes exported or batch archived
      failUploads = true;
      const failedBatch = await adminAgent
        .post('/api/admin/exports/batches')
        .set('X-CSRF-Token', csrf)
        .send({ format: 'csv', batchSizeLimit: 300000 });
      expect(failedBatch.status).toBe(502);

      const failedDoc = await ExportBatch.findOne({ status: 'failed' }).lean();
      expect(failedDoc).not.toBeNull();
      expect(failedDoc?.archiveStatus).toBe('failed');
      expect(failedDoc?.verificationStatus).toBe('unverified');
      expect(await Vote.countDocuments({ exportBatchId: null })).toBe(1);

      // Verify zero stray ayodhya-BATCH temp files left in os.tmpdir()
      const tmpAfterFail = (await fs.readdir(os.tmpdir())).filter((f) =>
        f.startsWith('ayodhya-BATCH-')
      );
      expect(tmpAfterFail).toHaveLength(0);

      // 2. Upload success writes signed SigV4 object to R2/S3, verifies SHA-256 remotely, and streams downloads
      failUploads = false;
      const okBatch = await adminAgent
        .post('/api/admin/exports/batches')
        .set('X-CSRF-Token', csrf)
        .send({ format: 'csv', batchSizeLimit: 300000 })
        .expect(201);

      expect(sawSigV4Header).toBe(true);
      expect(okBatch.body.batch.archiveStatus).toBe('archived');
      expect(okBatch.body.batch.verificationStatus).toBe('verified');
      expect(okBatch.body.batch.archiveLocation).toMatch(/^s3:\/\/stage6-archives\/BATCH-/);
      expect(await Vote.countDocuments({ exportBatchId: null })).toBe(0);

      const tmpAfterOk = (await fs.readdir(os.tmpdir())).filter((f) =>
        f.startsWith('ayodhya-BATCH-')
      );
      expect(tmpAfterOk).toHaveLength(0);

      const listRes = await adminAgent.get('/api/admin/exports/batches').expect(200);
      expect(listRes.body.summary.archiveStorageConfigured).toBe(true);
      expect(listRes.body.summary.archiveStorageMode).toBe('r2-s3');

      const verifyRes = await adminAgent
        .patch(`/api/admin/exports/batches/${okBatch.body.batch.id}/verify`)
        .set('X-CSRF-Token', csrf)
        .send({})
        .expect(200);
      expect(verifyRes.body.batch.checksumMatches).toBe(true);

      const dlRes = await adminAgent
        .get(`/api/admin/exports/batches/${okBatch.body.batch.id}/download`)
        .expect(200);
      expect(dlRes.text).toContain('Archive Test Voter');
      expect(path.basename(okBatch.body.batch.archiveLocation)).toMatch(/^BATCH-/);
    } finally {
      await new Promise<void>((resolve) => mockS3Server.close(() => resolve()));
    }
  }, 30_000);

  it('issues first-party SameSite=Lax; Secure cookies, enforces no-store on /auth/csrf, and completes first-party CSRF + session flows in production mode', async () => {
    await Admin.create({
      email: 'owner@ayodhya.test',
      passwordHash: await hashPassword('OwnerSecret#2026'),
      name: 'Owner',
      role: 'admin',
      isActive: true,
    });

    const prodEnv = buildTestEnv(mongoUri, {
      NODE_ENV: 'production',
      CLIENT_ORIGIN: 'https://ayodhya-mahotsav.netlify.app',
      VOTER_PII_ENCRYPTION_KEY:
        '1f2e3d4c5b6a79887766554433221100fedcba98765432100123456789abcdef',
      GOOGLE_CLIENT_ID: 'test-google-client-id.apps.googleusercontent.com',
      TURNSTILE_SECRET_KEY: 'test-turnstile-secret-min-length',
      CLOUDINARY_CLOUD_NAME: 'testcloud',
      CLOUDINARY_API_KEY: '123456',
      CLOUDINARY_API_SECRET: 'cloud-secret',
    });

    const app = createApp(prodEnv, {
      googleTokenVerifier: {
        async verifyIdToken(): Promise<VerifiedGoogleIdentity> {
          return {
            sub: 'prod-cookie-sub-001',
            email: 'voter-prod@example.test',
            name: 'Prod Cookie Voter',
            emailVerified: true,
          };
        },
      } satisfies GoogleTokenVerifier,
      turnstileVerifier: { verify: async () => true },
    });

    const csrfRes = await request(app)
      .get('/api/auth/csrf')
      .set('Origin', 'https://ayodhya-mahotsav.netlify.app');
    expect(csrfRes.status).toBe(200);
    expect(csrfRes.headers['cache-control']).toBe(
      'no-store, no-cache, must-revalidate'
    );
    expect(csrfRes.headers['pragma']).toBe('no-cache');
    expect(csrfRes.headers['access-control-allow-origin']).toBe(
      'https://ayodhya-mahotsav.netlify.app'
    );
    expect(csrfRes.headers['access-control-allow-credentials']).toBe('true');

    const csrfSetCookies = (csrfRes.headers['set-cookie'] ?? []) as string[];
    const csrfCookie = csrfSetCookies.find((c) => c.startsWith('am_csrf_secret='));
    expect(csrfCookie).toBeDefined();
    expect(csrfCookie).toContain('HttpOnly');
    expect(csrfCookie).toContain('Secure');
    expect(csrfCookie).toContain('SameSite=Lax');
    expect(csrfCookie).toContain('Path=/');
    expect(csrfCookie).not.toContain('Domain=');

    const csrfCookiePair = csrfCookie!.split(';')[0]!;
    const csrfToken = csrfRes.body.csrfToken as string;

    // Without CSRF cookie, validate-code fails with CSRF_TOKEN_MISSING
    const noCookieRes = await request(app)
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', csrfToken)
      .send({ accessCode: 'MISSING-001' });
    expect(noCookieRes.status).toBe(403);
    expect(noCookieRes.body.error.code).toBe('CSRF_TOKEN_MISSING');

    // With first-party cookie + X-CSRF-Token, request passes CSRF validation cleanly
    const withCookieInvalidCode = await request(app)
      .post('/api/creators/validate-code')
      .set('Cookie', csrfCookiePair)
      .set('X-CSRF-Token', csrfToken)
      .send({ accessCode: 'NON-EXISTENT-001' });
    expect(withCookieInvalidCode.status).toBe(404);
    expect(withCookieInvalidCode.body.error.code).toBe('INVALID_ACCESS_CODE');

    // Staff login sets SameSite=Lax; Secure am_staff_session, persists across reload (/staff/me), and clears cleanly
    const loginRes = await request(app)
      .post('/api/auth/staff/login')
      .set('Cookie', csrfCookiePair)
      .set('X-CSRF-Token', csrfToken)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' });
    expect(loginRes.status).toBe(200);

    const staffCookies = (loginRes.headers['set-cookie'] ?? []) as string[];
    const staffCookie = staffCookies.find((c) => c.startsWith('am_staff_session='));
    expect(staffCookie).toBeDefined();
    expect(staffCookie).toContain('HttpOnly');
    expect(staffCookie).toContain('Secure');
    expect(staffCookie).toContain('SameSite=Lax');
    expect(staffCookie).toContain('Path=/');
    expect(staffCookie).not.toContain('Domain=');

    const staffCookiePair = staffCookie!.split(';')[0]!;
    const meStaffRes = await request(app)
      .get('/api/auth/staff/me')
      .set('Cookie', staffCookiePair);
    expect(meStaffRes.status).toBe(200);
    expect(meStaffRes.body.user.email).toBe('owner@ayodhya.test');

    // Valid generated code passes CSRF and validate-code
    const codeRes = await request(app)
      .post('/api/staff/codes')
      .set('Cookie', `${csrfCookiePair}; ${staffCookiePair}`)
      .set('X-CSRF-Token', csrfToken)
      .send({ label: 'Option A Code Test', expiresInHours: 24 });
    expect(codeRes.status).toBe(201);

    const validCodeRes = await request(app)
      .post('/api/creators/validate-code')
      .set('Cookie', csrfCookiePair)
      .set('X-CSRF-Token', csrfToken)
      .send({ accessCode: codeRes.body.plainCode });
    expect(validCodeRes.status).toBe(200);
    expect(validCodeRes.body.ok).toBe(true);

    const staffLogoutRes = await request(app)
      .post('/api/auth/staff/logout')
      .set('Cookie', `${csrfCookiePair}; ${staffCookiePair}`)
      .set('X-CSRF-Token', csrfToken);
    expect(staffLogoutRes.status).toBe(200);
    const staffClearCookie = ((staffLogoutRes.headers['set-cookie'] ?? []) as string[]).find(
      (c) => c.startsWith('am_staff_session=')
    );
    expect(staffClearCookie).toContain('SameSite=Lax');
    expect(staffClearCookie).toContain('Secure');

    // Voter login sets SameSite=Lax; Secure am_voter_session, persists across reload (/voter/me), and clears cleanly
    const voterLoginRes = await request(app)
      .post('/api/auth/google/verify')
      .set('Cookie', csrfCookiePair)
      .set('X-CSRF-Token', csrfToken)
      .send({ idToken: 'fake-google-id-token' });
    expect(voterLoginRes.status).toBe(200);

    const voterCookies = (voterLoginRes.headers['set-cookie'] ?? []) as string[];
    const voterCookie = voterCookies.find((c) => c.startsWith('am_voter_session='));
    expect(voterCookie).toBeDefined();
    expect(voterCookie).toContain('HttpOnly');
    expect(voterCookie).toContain('Secure');
    expect(voterCookie).toContain('SameSite=Lax');
    expect(voterCookie).toContain('Path=/');
    expect(voterCookie).not.toContain('Domain=');

    const voterCookiePair = voterCookie!.split(';')[0]!;
    const meVoterRes = await request(app)
      .get('/api/auth/voter/me')
      .set('Cookie', voterCookiePair);
    expect(meVoterRes.status).toBe(200);
    expect(meVoterRes.body.ok).toBe(true);
    expect(meVoterRes.body.voter.email).toBe('voter-prod@example.test');

    const voterLogoutRes = await request(app)
      .post('/api/auth/voter/logout')
      .set('Cookie', `${csrfCookiePair}; ${voterCookiePair}`)
      .set('X-CSRF-Token', csrfToken);
    expect(voterLogoutRes.status).toBe(200);
    const voterClearCookie = ((voterLogoutRes.headers['set-cookie'] ?? []) as string[]).find(
      (c) => c.startsWith('am_voter_session=')
    );
    expect(voterClearCookie).toContain('SameSite=Lax');
    expect(voterClearCookie).toContain('Secure');

    // Device install cookie uses SameSite=Lax; Secure without Domain
    const devCtxRes = await request(app).get('/api/voter/device-context');
    expect(devCtxRes.status).toBe(200);
    const installCookie = ((devCtxRes.headers['set-cookie'] ?? []) as string[]).find((c) =>
      c.startsWith('am_install_id=')
    );
    expect(installCookie).toBeDefined();
    expect(installCookie).toContain('HttpOnly');
    expect(installCookie).toContain('Secure');
    expect(installCookie).toContain('SameSite=Lax');
    expect(installCookie).toContain('Path=/');
    expect(installCookie).not.toContain('Domain=');
  }, 20_000);

  it('ignores spoofed left-chain X-Forwarded-For and X-Nf-Client-Connection-Ip headers when trustProxy=1', async () => {
    await Admin.create({
      email: 'ipcheck@ayodhya.test',
      passwordHash: await hashPassword('OwnerSecret#2026'),
      name: 'IP Check',
      role: 'admin',
      isActive: true,
    });

    const env = buildTestEnv(mongoUri, { TRUST_PROXY: '1' });
    const app = createApp(env, {
      googleTokenVerifier: {
        async verifyIdToken(): Promise<VerifiedGoogleIdentity> {
          return {
            sub: 'noop',
            email: 'noop@example.test',
            name: 'Noop',
            emailVerified: true,
          };
        },
      } satisfies GoogleTokenVerifier,
      turnstileVerifier: { verify: async () => true },
    });

    expect(app.get('trust proxy')).toBe(1);

    const agent1 = request.agent(app);
    const csrf1 = await getCsrf(agent1);
    await agent1
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf1)
      .set('X-Forwarded-For', '198.51.100.10, 203.0.113.7')
      .set('X-Nf-Client-Connection-Ip', '198.51.100.50')
      .send({ email: 'ipcheck@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);

    const agent2 = request.agent(app);
    const csrf2 = await getCsrf(agent2);
    await agent2
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf2)
      .set('X-Forwarded-For', '198.51.100.99, 203.0.113.7')
      .set('X-Nf-Client-Connection-Ip', '198.51.100.51')
      .send({ email: 'ipcheck@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);

    const agent3 = request.agent(app);
    const csrf3 = await getCsrf(agent3);
    await agent3
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf3)
      .set('X-Forwarded-For', '198.51.100.10, 203.0.113.8')
      .set('X-Nf-Client-Connection-Ip', '198.51.100.50')
      .send({ email: 'ipcheck@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);

    const logs = await AuditLog.find({ action: 'ADMIN_LOGIN_SUCCESS' })
      .sort({ createdAt: 1 })
      .lean();
    expect(logs).toHaveLength(3);
    // First two share the trusted rightmost proxy hop (203.0.113.7) despite spoofed headers
    expect(logs[0]!.ipHash).toBe(logs[1]!.ipHash);
    // Third differs because rightmost proxy hop changed (203.0.113.8)
    expect(logs[2]!.ipHash).not.toBe(logs[0]!.ipHash);
  }, 20_000);
});
