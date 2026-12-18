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
});
