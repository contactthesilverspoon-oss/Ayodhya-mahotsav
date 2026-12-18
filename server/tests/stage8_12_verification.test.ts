import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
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
import {
  LiveGoogleTokenVerifier,
  type GoogleTokenVerifier,
  type VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import { resolveEventVotingStatus } from '../src/services/event.service.js';
import { submitVote } from '../src/services/vote.service.js';
import { hashPassword } from '../src/utils/crypto.js';

function buildEnv(
  mongoUri: string,
  overrides: Record<string, string> = {}
): AppEnv {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '5000',
    CLIENT_ORIGIN: 'https://ayodhya-mahotsav.netlify.app',
    TRUST_PROXY: '1',
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: 'ayodhya_mahotsav_stage8_12_test',
    STAFF_JWT_SECRET: 's812-staff-jwt-secret-min-32-chars-01',
    VOTER_JWT_SECRET: 's812-voter-jwt-secret-min-32-chars-02',
    COOKIE_SECRET: 's812-cookie-secret-min-32-chars-00003',
    CSRF_SECRET: 's812-csrf-secret-min-32-chars-0000004',
    VOTER_IDENTITY_HMAC_SECRET: 's812-voter-hmac-min-32-chars-00000005',
    ACCESS_CODE_HMAC_SECRET: 's812-code-hmac-min-32-chars-000000006',
    DEVICE_HMAC_SECRET: 's812-device-hmac-min-32-chars-0000007',
    IP_HASH_SALT: 's812-ip-salt-min-32-chars-00000000008',
    GOOGLE_CLIENT_ID: '123456789-test.apps.googleusercontent.com',
    EVENT_START_ISO: '2026-12-18T00:00:00+05:30',
    EVENT_END_ISO: '2027-01-06T23:59:59+05:30',
    EVENT_TIMEZONE: 'Asia/Kolkata',
    ...overrides,
  });
}

async function getCsrf(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf').expect(200);
  return res.body.csrfToken as string;
}

describe('Stages 8, 9 & 12 — End-to-End, Security, Proxy Rate-Limit & Boundary Verification', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();

    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_mahotsav_stage8_12_test',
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
      startAt: new Date('2026-12-18T00:00:00+05:30'),
      endAt: new Date('2027-01-06T23:59:59+05:30'),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });
  });

  it('enforces exact Asia/Kolkata event start, Jan 6 late-night boundary, auto-closure on Jan 7, and read-only post-close access', async () => {
    const startAt = new Date('2026-12-18T00:00:00+05:30');
    const endAt = new Date('2027-01-06T23:59:59+05:30');

    expect(
      resolveEventVotingStatus(
        { startAt, endAt, isPaused: false },
        new Date('2026-12-17T23:59:59+05:30')
      )
    ).toBe('scheduled');
    expect(
      resolveEventVotingStatus(
        { startAt, endAt, isPaused: false },
        new Date('2026-12-18T00:00:00+05:30')
      )
    ).toBe('active');
    expect(
      resolveEventVotingStatus(
        { startAt, endAt, isPaused: false },
        new Date('2027-01-06T23:59:59+05:30')
      )
    ).toBe('active');
    expect(
      resolveEventVotingStatus(
        { startAt, endAt, isPaused: false },
        new Date('2027-01-07T00:00:00+05:30')
      )
    ).toBe('closed');

    // Also verify post-close voting rejects via API while admin read-only leaderboard still works
    await EventConfiguration.updateOne(
      { key: 'primary' },
      { $set: { endAt: new Date(Date.now() - 1000) } }
    );

    const env = buildEnv(mongoUri);
    await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Owner',
      passwordHash: await hashPassword('OwnerSecret#2026'),
      role: 'admin',
      isActive: true,
    });
    const code = await RegistrationAccessCode.create({
      label: 'Closed Window Code',
      codeHash: 'closed-window-hash-0001',
      codeLast4: '0001',
      status: 'redeemed',
      issuedById: new mongoose.Types.ObjectId(),
      issuedByRole: 'admin',
      expiresAt: new Date(Date.now() + 86400_000),
    });
    const participant = await Influencer.create({
      fullName: 'Closed Window Creator',
      slug: 'closed-window-creator',
      awardCategory: 'Best Influencer Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/ok.jpg',
      instagramUrl: 'https://www.instagram.com/closed_creator',
      email: 'closed@example.test',
      phone: '+919876543210',
      registrationCodeId: code._id,
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
    });

    const app = createApp(env, {
      googleTokenVerifier: {
        async verifyIdToken(): Promise<VerifiedGoogleIdentity> {
          return {
            sub: 'closed-sub-1',
            email: 'closedvoter@example.test',
            name: 'Closed Voter',
            emailVerified: true,
          };
        },
      } satisfies GoogleTokenVerifier,
      turnstileVerifier: { verify: async () => true },
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const statusRes = await request(app).get('/api/event/status').expect(200);
    expect(statusRes.headers['cache-control']).toBe('no-store');
    expect(statusRes.body.event.votingStatus).toBe('closed');
    expect(statusRes.body.event.timezone).toBe('Asia/Kolkata');

    const profileRes = await request(app)
      .get(`/api/public/influencers/${participant.slug}`)
      .expect(200);
    expect(profileRes.headers['cache-control']).toBe('public, max-age=15, stale-while-revalidate=15');
    expect(profileRes.body.event.votingStatus).toBe('closed');

    const voterAgent = request.agent(app);
    const vCsrf = await getCsrf(voterAgent);
    await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', vCsrf)
      .send({ idToken: 'valid-stub' })
      .expect(200);

    const closedVoteRes = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', vCsrf)
      .send({
        influencerSlug: participant.slug,
        turnstileToken: 'valid-turnstile',
      })
      .expect(403);
    expect(closedVoteRes.body.error.code).toBe('EVENT_CLOSED');

    // Admin still has read-only access to leaderboard
    const adminAgent = request.agent(app);
    const aCsrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', aCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);
    const lbRes = await adminAgent.get('/api/admin/awards/leaderboard').expect(200);
    expect(lbRes.body.event.votingStatus).toBe('closed');
  });

  it('returns 401 INVALID_GOOGLE_TOKEN (never 500) on malformed Google ID tokens and rejects invalid CSRF tokens', async () => {
    const env = buildEnv(mongoUri);
    const liveGoogleVerifier = new LiveGoogleTokenVerifier(env);
    const app = createApp(env, {
      googleTokenVerifier: liveGoogleVerifier,
      turnstileVerifier: { verify: async () => true },
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const agent = request.agent(app);
    const csrf = await getCsrf(agent);

    // Invalid CSRF token must return 403 CSRF_TOKEN_INVALID
    const badCsrfRes = await agent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', `${csrf}tampered`)
      .send({ idToken: 'not-a-jwt' })
      .expect(403);
    expect(badCsrfRes.body.error.code).toBe('CSRF_TOKEN_INVALID');

    // Valid CSRF + malformed Google token must return 401 INVALID_GOOGLE_TOKEN (NOT 500!)
    const badTokenRes = await agent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrf)
      .send({ idToken: 'invalid.jwt.payload' })
      .expect(401);
    expect(badTokenRes.body.error.code).toBe('INVALID_GOOGLE_TOKEN');
  });

  it('ignores unsigned/forged x-nf-client-connection-ip headers and isolates per-visitor rate limits only when NETLIFY_PROXY_SECRET x-nf-sign JWT is valid', async () => {
    const proxySecret = 'netlify-proxy-signing-secret-min-32-chars-01';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
    });
    const app = createApp(env, {
      googleTokenVerifier: {
        async verifyIdToken(): Promise<VerifiedGoogleIdentity> {
          return {
            sub: 'proxy-test-sub',
            email: 'proxy@example.test',
            name: 'Proxy Voter',
            emailVerified: true,
          };
        },
      } satisfies GoogleTokenVerifier,
      turnstileVerifier: { verify: async () => true },
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const sharedEdgeIp = '54.239.1.10';

    // Forged x-nf-sign with wrong secret MUST be ignored and fall back to peer hop (sharedEdgeIp)
    const badAgent = request.agent(app);
    const badCsrf = await getCsrf(badAgent);
    const wrongSig = jwt.sign(
      { site_url: 'https://ayodhya-mahotsav.netlify.app' },
      'wrong-secret-00000000000000000000000000',
      { algorithm: 'HS256', expiresIn: '2m' }
    );

    const forged1 = await badAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', badCsrf)
      .set('X-Forwarded-For', sharedEdgeIp)
      .set('X-Nf-Sign', wrongSig)
      .set('X-Nf-Client-Connection-Ip', '198.51.100.1')
      .send({ accessCode: 'NOPE-1111' })
      .expect(404);

    const forged2 = await badAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', badCsrf)
      .set('X-Forwarded-For', sharedEdgeIp)
      .set('X-Nf-Sign', wrongSig)
      .set('X-Nf-Client-Connection-Ip', '198.51.100.2')
      .send({ accessCode: 'NOPE-2222' })
      .expect(404);

    // RateLimit remaining decremented together (19 -> 18) on sharedEdgeIp because forged header was rejected
    expect(forged1.headers.ratelimit).toContain('remaining=19');
    expect(forged2.headers.ratelimit).toContain('remaining=18');

    // Now test genuine Netlify-signed requests for Visitor A and Visitor B through the SAME sharedEdgeIp
    const validSig = jwt.sign(
      { site_url: 'https://ayodhya-mahotsav.netlify.app' },
      proxySecret,
      { algorithm: 'HS256', expiresIn: '2m' }
    );

    const visitorA = request.agent(app);
    const csrfA = await getCsrf(visitorA);
    const resA = await visitorA
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', csrfA)
      .set('X-Forwarded-For', sharedEdgeIp)
      .set('X-Nf-Sign', validSig)
      .set('X-Nf-Client-Connection-Ip', '203.0.113.10')
      .send({ accessCode: 'NOPE-AAA1' })
      .expect(404);

    const visitorB = request.agent(app);
    const csrfB = await getCsrf(visitorB);
    const resB = await visitorB
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', csrfB)
      .set('X-Forwarded-For', sharedEdgeIp)
      .set('X-Nf-Sign', validSig)
      .set('X-Nf-Client-Connection-Ip', '203.0.113.11')
      .send({ accessCode: 'NOPE-BBB1' })
      .expect(404);

    // Each visitor receives their own isolated rate-limit bucket (remaining=19) despite sharing Netlify edge IP!
    expect(resA.headers.ratelimit).toContain('remaining=19');
    expect(resB.headers.ratelimit).toContain('remaining=19');
  });

  it('orders leaderboard ties deterministically and selects active approved leader even when inactive/rejected entry has legacy votes', async () => {
    const env = buildEnv(mongoUri);
    await EventConfiguration.updateOne(
      { key: 'primary' },
      { $set: { startAt: new Date(Date.now() - 3600_000), endAt: new Date(Date.now() + 86400_000) } }
    );

    await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Owner',
      passwordHash: await hashPassword('OwnerSecret#2026'),
      role: 'admin',
      isActive: true,
    });

    const makeInf = async (opts: {
      fullName: string;
      slug: string;
      email: string;
      approvalStatus: 'approved' | 'rejected';
      isActive: boolean;
      createdOffsetMs: number;
    }) => {
      const code = await RegistrationAccessCode.create({
        label: opts.fullName,
        codeHash: `tie-hash-${opts.slug}`,
        codeLast4: '1234',
        status: 'redeemed',
        issuedById: new mongoose.Types.ObjectId(),
        issuedByRole: 'admin',
        expiresAt: new Date(Date.now() + 86400_000),
      });
      return Influencer.create({
        fullName: opts.fullName,
        slug: opts.slug,
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/ok.jpg',
        instagramUrl: `https://www.instagram.com/${opts.slug}`,
        email: opts.email,
        phone: '+919876543210',
        registrationCodeId: code._id,
        approvalStatus: opts.approvalStatus,
        isActive: opts.isActive,
        publicLinkActive: opts.approvalStatus === 'approved' && opts.isActive,
        createdAt: new Date(Date.now() - opts.createdOffsetMs),
      });
    };

    const inactiveFormerTop = await makeInf({
      fullName: 'Deactivated Participant',
      slug: 'deactivated-p',
      email: 'deac@example.test',
      approvalStatus: 'approved',
      isActive: false,
      createdOffsetMs: 500_000,
    });
    const tieEarly = await makeInf({
      fullName: 'Tied Early Winner',
      slug: 'tied-early',
      email: 'early@example.test',
      approvalStatus: 'approved',
      isActive: true,
      createdOffsetMs: 400_000,
    });
    const tieLater = await makeInf({
      fullName: 'Tied Later Contender',
      slug: 'tied-later',
      email: 'later@example.test',
      approvalStatus: 'approved',
      isActive: true,
      createdOffsetMs: 300_000,
    });

    // Seed 2 legacy votes on deactivated participant, plus 1 vote each on tieEarly (earlier) and tieLater (later)
    for (let i = 0; i < 2; i += 1) {
      await Vote.create({
        voterIdentityId: new mongoose.Types.ObjectId(),
        googleSubHash: `legacy-deac-${i}`,
        voterName: `Legacy ${i}`,
        voterEmail: `leg${i}@example.test`,
        influencerId: inactiveFormerTop._id,
        influencerNameSnapshot: inactiveFormerTop.fullName,
        turnstileVerifiedAt: new Date(Date.now() - 10_000),
        votedAt: new Date(Date.now() - 10_000 + i * 100),
      });
    }

    const verifier = { verify: async () => true };
    await seedVoterProfileForTest({
      env,
      sub: 'tie-sub-1',
      fullName: 'Tie 1',
      email: 't1@example.test',
    });
    await seedVoterProfileForTest({
      env,
      sub: 'tie-sub-2',
      fullName: 'Tie 2',
      email: 't2@example.test',
    });
    await submitVote({
      env,
      voter: { sub: 'tie-sub-1', email: 't1@example.test', name: 'Tie 1', role: 'voter' },
      influencerSlug: tieEarly.slug,
      turnstileToken: 'ok',
      remoteIp: '127.0.0.1',
      installContext: { installId: 'inst-tie-1', issuedNew: true },
      turnstileVerifier: verifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
    // Ensure later timestamp for tieLater
    await new Promise((r) => setTimeout(r, 25));
    await submitVote({
      env,
      voter: { sub: 'tie-sub-2', email: 't2@example.test', name: 'Tie 2', role: 'voter' },
      influencerSlug: tieLater.slug,
      turnstileToken: 'ok',
      remoteIp: '127.0.0.1',
      installContext: { installId: 'inst-tie-2', issuedNew: true },
      turnstileVerifier: verifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const app = createApp(env, {
      turnstileVerifier: verifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
    const adminAgent = request.agent(app);
    const csrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);

    const lbRes = await adminAgent.get('/api/admin/awards/leaderboard').expect(200);
    const bucket = lbRes.body.categories.find(
      (c: { category: string }) => c.category === 'Best Vlogger Award'
    );

    expect(bucket.leader.influencerId).toBe(tieEarly._id.toString());
    const approvedEntries = bucket.entries.filter(
      (e: { isActive: boolean }) => e.isActive
    );
    expect(approvedEntries[0].influencerId).toBe(tieEarly._id.toString());
    expect(approvedEntries[1].influencerId).toBe(tieLater._id.toString());
  });

  it('normalizes bucket-suffixed R2 endpoints without duplicating bucket paths and completes SigV4 PUT/GET/DELETE probe lifecycle', async () => {
    const store = new Map<string, Buffer>();
    const seenUrls: string[] = [];

    const mockR2 = http.createServer((req, res) => {
      const reqPath = req.url ?? '/';
      seenUrls.push(`${req.method} ${reqPath}`);

      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          store.set(reqPath, Buffer.concat(chunks));
          res.statusCode = 200;
          res.end();
        });
        return;
      }

      if (req.method === 'GET') {
        const val = store.get(reqPath);
        if (!val) {
          res.statusCode = 404;
          res.end('NoSuchKey');
          return;
        }
        res.statusCode = 200;
        res.end(val);
        return;
      }

      if (req.method === 'DELETE') {
        store.delete(reqPath);
        res.statusCode = 204;
        res.end();
        return;
      }

      res.statusCode = 405;
      res.end();
    });

    await new Promise<void>((resolve) => mockR2.listen(0, '127.0.0.1', resolve));
    const addr = mockR2.address() as AddressInfo;
    const tempFile = path.join(os.tmpdir(), `r2-driver-test-${Date.now()}.txt`);
    const payload = 'Ayodhya Mahotsav R2 probe check\n';
    const expectedSha = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');

    try {
      await fs.writeFile(tempFile, payload, 'utf8');

      // Intentionally supply Cloudflare-style bucket-suffixed endpoint (.../ayodhya-r2-bucket)
      const driver = new S3CompatibleArchiveDriver({
        endpoint: `http://127.0.0.1:${addr.port}/ayodhya-r2-bucket`,
        region: 'auto',
        bucket: 'ayodhya-r2-bucket',
        accessKeyId: 'R2ACCESSKEY001',
        secretAccessKey: 'R2SecretKeyForTest001',
        keyPrefix: 'ayodhya-mahotsav/archives',
      });

      const loc = await driver.uploadFile({
        filename: 'probe.txt',
        filePath: tempFile,
        contentType: 'text/plain',
        sha256Hex: expectedSha,
      });

      expect(loc).toBe('s3://ayodhya-mahotsav/archives/probe.txt');
      expect(seenUrls[0]).toBe(
        'PUT /ayodhya-r2-bucket/ayodhya-mahotsav/archives/probe.txt'
      );

      const remoteSha = await driver.computeStoredSha256(loc);
      expect(remoteSha).toBe(expectedSha);

      await driver.deleteObject(loc);
      expect(store.size).toBe(0);
      expect(seenUrls).toContain(
        'DELETE /ayodhya-r2-bucket/ayodhya-mahotsav/archives/probe.txt'
      );
    } finally {
      await fs.rm(tempFile, { force: true }).catch(() => undefined);
      await new Promise<void>((resolve) => mockR2.close(() => resolve()));
    }
  });

  it('rejects mismatched x-nf-sign iss/site_url claims and validates signed X-Forwarded-For fallback when x-nf-client-connection-ip is absent', async () => {
    const proxySecret = 'netlify-proxy-signing-secret-min-32-chars-01';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
    });
    const app = createApp(env, {
      googleTokenVerifier: {
        async verifyIdToken(): Promise<VerifiedGoogleIdentity> {
          return {
            sub: 'xff-sub',
            email: 'xff@example.test',
            name: 'XFF Voter',
            emailVerified: true,
          };
        },
      } satisfies GoogleTokenVerifier,
      turnstileVerifier: { verify: async () => true },
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const wrongSiteSig = jwt.sign(
      { iss: 'netlify', site_url: 'https://evil.netlify.app' },
      proxySecret,
      { algorithm: 'HS256', expiresIn: '2m' }
    );
    const wrongIssSig = jwt.sign(
      { iss: 'attacker', site_url: 'https://ayodhya-mahotsav.netlify.app' },
      proxySecret,
      { algorithm: 'HS256', expiresIn: '2m' }
    );
    const validSig = jwt.sign(
      { iss: 'netlify', site_url: 'https://ayodhya-mahotsav.netlify.app' },
      proxySecret,
      { algorithm: 'HS256', expiresIn: '2m' }
    );

    const agent1 = request.agent(app);
    const csrf1 = await getCsrf(agent1);
    const rBadSite = await agent1
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', csrf1)
      .set('X-Forwarded-For', '198.51.100.77, 54.239.1.10')
      .set('X-Nf-Sign', wrongSiteSig)
      .set('X-Nf-Client-Connection-Ip', '198.51.100.77')
      .send({ accessCode: 'BAD-SITE-1' })
      .expect(404);

    const agent2 = request.agent(app);
    const csrf2 = await getCsrf(agent2);
    const rBadIss = await agent2
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', csrf2)
      .set('X-Forwarded-For', '198.51.100.88, 54.239.1.10')
      .set('X-Nf-Sign', wrongIssSig)
      .set('X-Nf-Client-Connection-Ip', '198.51.100.88')
      .send({ accessCode: 'BAD-ISS-10' })
      .expect(404);

    // Both rejected bad claims fell back onto shared edge hop 54.239.1.10 (19 -> 18)
    expect(rBadSite.headers.ratelimit).toContain('remaining=19');
    expect(rBadIss.headers.ratelimit).toContain('remaining=18');

    // Valid x-nf-sign without x-nf-client-connection-ip resolves hop preceding Render LB (203.0.113.44), ignoring spoofed leftmost 9.9.9.9
    const agent3 = request.agent(app);
    const csrf3 = await getCsrf(agent3);
    const rValidFallback = await agent3
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', csrf3)
      .set('X-Forwarded-For', '9.9.9.9, 203.0.113.44, 54.239.1.10')
      .set('X-Nf-Sign', validSig)
      .send({ accessCode: 'VALID-FALLBACK-1' })
      .expect(404);

    expect(rValidFallback.headers.ratelimit).toContain('remaining=19');
  });
});
