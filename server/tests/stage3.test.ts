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
import type {
  GoogleTokenVerifier,
  VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import type { TurnstileVerifier } from '../src/services/turnstile.service.js';
import { hashPassword } from '../src/utils/crypto.js';

const syntheticGoogleVerifier: GoogleTokenVerifier = {
  async verifyIdToken(): Promise<VerifiedGoogleIdentity> {
    return {
      sub: 'synthetic-stage3-voter-sub-001',
      email: 'stage3.voter@example.test',
      name: 'Stage 3 Synthetic Voter',
      emailVerified: true,
    };
  },
};

const syntheticTurnstileVerifier: TurnstileVerifier = {
  async verify(): Promise<boolean> {
    return true;
  },
};

async function getCsrfToken(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf');
  expect(res.status).toBe(200);
  return res.body.csrfToken as string;
}

describe('Stage 3 — Admin, Mediator & Creator Management Integration Tests', () => {
  let replSet: MongoMemoryReplSet;
  let env: AppEnv;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });

    await mongoose.connect(replSet.getUri(), {
      dbName: 'ayodhya_mahotsav_stage3_test',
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

    env = parseEnv({
      NODE_ENV: 'test',
      PORT: '5000',
      CLIENT_ORIGIN: 'http://localhost:5173',
      MONGODB_URI: replSet.getUri(),
      MONGODB_DB_NAME: 'ayodhya_mahotsav_stage3_test',
      STAFF_JWT_SECRET: 'stage3-staff-jwt-secret-32-chars-min-001',
      VOTER_JWT_SECRET: 'stage3-voter-jwt-secret-32-chars-min-002',
      COOKIE_SECRET: 'stage3-cookie-secret-at-least-32-chars-3',
      CSRF_SECRET: 'stage3-csrf-secret-at-least-32-chars-004',
      VOTER_IDENTITY_HMAC_SECRET: 'stage3-voter-hmac-secret-32-chars-min-05',
      ACCESS_CODE_HMAC_SECRET: 'stage3-code-hmac-secret-32-chars-min-006',
      DEVICE_HMAC_SECRET: 'stage3-device-hmac-secret-32-chars-min-7',
      IP_HASH_SALT: 'stage3-ip-hash-salt-at-least-32-chars-08',
      EVENT_START_ISO: '2026-12-18T00:00:00+05:30',
      EVENT_END_ISO: '2027-01-06T23:59:59+05:30',
      EVENT_TIMEZONE: 'Asia/Kolkata',
    });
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

    const adminHash = await hashPassword('OwnerSecret#2026');
    await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Stage 3 Owner',
      passwordHash: adminHash,
      role: 'admin',
      isActive: true,
    });

    await EventConfiguration.create({
      key: 'primary',
      eventName: 'Ayodhya Mahotsav',
      startAt: new Date(Date.now() - 60 * 60 * 1000),
      endAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });
  });

  function buildApp() {
    return createApp(env, {
      googleTokenVerifier: syntheticGoogleVerifier,
      turnstileVerifier: syntheticTurnstileVerifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
  }

  it('handles admin login, invalid login, account lockout, mediator lifecycle, access codes, influencer moderation, audit logs, and device risks', async () => {
    const app = buildApp();

    // 1. Invalid admin login fails with 401.
    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrfToken(adminAgent);
    const badLogin = await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'WrongPassword' });
    expect(badLogin.status).toBe(401);

    // Valid admin login succeeds and sets HTTP-only cookie.
    const goodLogin = await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' });
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.body.user.role).toBe('admin');

    // 2. Admin creates a mediator.
    const createMedRes = await adminAgent
      .post('/api/admin/mediators')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        name: 'Mediator Priya',
        email: 'priya@ayodhya.test',
        phone: '9876543211',
        password: 'PriyaPassword#2026',
      });
    expect(createMedRes.status).toBe(201);
    const mediatorId = createMedRes.body.mediator.id as string;

    // 3. Mediator signs in and generates 2 codes (1 to redeem, 1 to revoke).
    const medAgent = request.agent(app);
    const medCsrf = await getCsrfToken(medAgent);
    const medLogin = await medAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', medCsrf)
      .send({ email: 'priya@ayodhya.test', password: 'PriyaPassword#2026' });
    expect(medLogin.status).toBe(200);
    expect(medLogin.body.user.role).toBe('mediator');

    const code1Res = await medAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', medCsrf)
      .send({ label: 'Creator One Entry', expiresInHours: 48 });
    expect(code1Res.status).toBe(201);
    expect(code1Res.body.code.issuedByName).toBe('Mediator Priya');
    const code1Plain = code1Res.body.plainCode as string;

    const code2Res = await medAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', medCsrf)
      .send({ label: 'Creator Two Revoke', expiresInHours: 48 });
    expect(code2Res.status).toBe(201);
    const code2Id = code2Res.body.code.id as string;

    // Mediator revokes code 2.
    const revokeRes = await medAgent
      .patch(`/api/staff/codes/${code2Id}/revoke`)
      .set('X-CSRF-Token', medCsrf)
      .send({});
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.code.status).toBe('revoked');

    // Mediator searches codes and sees issuedByName without stored codeHash.
    const searchCodesRes = await medAgent.get('/api/staff/codes?search=Creator%20One');
    expect(searchCodesRes.status).toBe(200);
    expect(searchCodesRes.body.items).toHaveLength(1);
    expect(searchCodesRes.body.items[0].issuedByName).toBe('Mediator Priya');
    expect(searchCodesRes.body.items[0].codeHash).toBeUndefined();

    // 4. Mediator is blocked from ALL admin-only routes (403).
    expect((await medAgent.get('/api/admin/overview')).status).toBe(403);
    expect((await medAgent.get('/api/admin/mediators')).status).toBe(403);
    expect((await medAgent.get('/api/admin/audit-logs')).status).toBe(403);
    expect((await medAgent.get('/api/admin/device-risks')).status).toBe(403);

    // 5. Creator registers using code 1 after code verification + login; another code is created for rejection test.
    const creatorAgent = request.agent(app);
    const creatorCsrf = await getCsrfToken(creatorAgent);
    await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: code1Plain })
      .expect(200);
    await creatorAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ idToken: 'stage3-creator-1' })
      .expect(200);

    const reg1Res = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        fullName: 'Meera Kapoor',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/meera.jpg',
        instagramUrl: 'https://instagram.com/meera_kapoor',
        email: 'meera@creator.test',
        phone: '9876540001',
        bio: 'Classical singer.',
        accessCode: code1Plain,
      });
    expect(reg1Res.status).toBe(201);
    const inf1Id = reg1Res.body.registration.id as string;

    const code3Res = await medAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', medCsrf)
      .send({ label: 'Creator Three Reject', expiresInHours: 48 });
    await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: code3Res.body.plainCode })
      .expect(200);
    await creatorAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ idToken: 'stage3-creator-2' })
      .expect(200);

    const reg2Res = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        fullName: 'Rejected Demo',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/rej.jpg',
        instagramUrl: 'https://instagram.com/rejected_demo',
        email: 'rejected@creator.test',
        phone: '9876540002',
        accessCode: code3Res.body.plainCode,
      });
    expect(reg2Res.status).toBe(201);
    const inf2Id = reg2Res.body.registration.id as string;

    // 6. Admin inspects influencer detail (sees assignedMediator) and approves inf1, edits details, rejects inf2.
    const infDetail = await adminAgent.get(`/api/staff/influencers/${inf1Id}`);
    expect(infDetail.status).toBe(200);
    expect(infDetail.body.influencer.assignedMediator.name).toBe('Mediator Priya');

    const approveRes = await adminAgent
      .patch(`/api/admin/influencers/${inf1Id}/approve`)
      .set('X-CSRF-Token', adminCsrf)
      .send({});
    expect(approveRes.status).toBe(200);
    const inf1Slug = approveRes.body.influencer.slug as string;

    const editRes = await adminAgent
      .patch(`/api/admin/influencers/${inf1Id}`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ bio: 'Updated classical vocalist biography.' });
    expect(editRes.status).toBe(200);
    expect(editRes.body.influencer.bio).toBe('Updated classical vocalist biography.');

    const rejectRes = await adminAgent
      .patch(`/api/admin/influencers/${inf2Id}/reject`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ reason: 'Incomplete verification details' });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.influencer.approvalStatus).toBe('rejected');
    expect(rejectRes.body.influencer.publicLinkActive).toBe(false);

    // Search influencers on staff endpoint works.
    const infSearch = await adminAgent.get('/api/staff/influencers?status=approved&search=Meera');
    expect(infSearch.status).toBe(200);
    expect(infSearch.body.items).toHaveLength(1);
    expect(infSearch.body.items[0].assignedMediator.name).toBe('Mediator Priya');

    // 7. Voter signs in via Google, tries admin route (401), casts 1 valid vote.
    const voterAgent = request.agent(app);
    const voterCsrf = await getCsrfToken(voterAgent);
    const googleAuthRes = await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', voterCsrf)
      .send({ idToken: 'synthetic-id-token-001' });
    expect(googleAuthRes.status).toBe(200);

    expect((await voterAgent.get('/api/admin/overview')).status).toBe(401);
    expect((await voterAgent.get('/api/staff/codes')).status).toBe(401);

    await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        fullName: 'Stage3 Test Voter',
        age: 29,
        residentialAddress: '9 Naya Ghat, Ayodhya, UP 224001',
        phone: '+919876543214',
      })
      .expect(201);

    const voteRes = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({ influencerSlug: inf1Slug, turnstileToken: 'valid-turnstile-token' });
    expect(voteRes.status).toBe(201);

    // 8. Admin checks mediator search, mediator activity, and deactivates mediator (invalidating their session).
    const medList = await adminAgent.get('/api/admin/mediators?search=Priya');
    expect(medList.status).toBe(200);
    expect(medList.body.items).toHaveLength(1);
    expect(medList.body.items[0].codesGenerated).toBe(3);

    const medActivity = await adminAgent.get(`/api/admin/mediators/${mediatorId}/activity`);
    expect(medActivity.status).toBe(200);
    expect(medActivity.body.codes.length).toBe(3);
    expect(medActivity.body.logs.length).toBeGreaterThan(0);

    const deactRes = await adminAgent
      .patch(`/api/admin/mediators/${mediatorId}/status`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ isActive: false });
    expect(deactRes.status).toBe(200);

    // Deactivated mediator's existing session is immediately revoked (401).
    const medAfterDeact = await medAgent.get('/api/staff/codes');
    expect(medAfterDeact.status).toBe(401);

    // 9. Admin overview reflects real MongoDB stats.
    const overview = await adminAgent.get('/api/admin/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.metrics).toMatchObject({
      totalInfluencers: 2,
      approvedInfluencers: 1,
      pendingRegistrations: 0,
      rejectedRegistrations: 1,
      totalVotes: 1,
      votesToday: 1,
      activeMediators: 0,
    });
    expect(overview.body.recentRegistrations.length).toBe(2);
    expect(overview.body.recentActivity.length).toBeGreaterThan(0);

    // 10. Audit logs filter & Device risk monitoring endpoint hide sensitive hashes.
    const auditRes = await adminAgent.get('/api/admin/audit-logs?actorRole=admin&search=INFLUENCER');
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.items.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(auditRes.body)).not.toContain('OwnerSecret#2026');

    const riskRes = await adminAgent.get('/api/admin/device-risks?action=all');
    expect(riskRes.status).toBe(200);
    expect(riskRes.body.items.length).toBe(1);
    expect(riskRes.body.items[0].influencerName).toBe('Meera Kapoor');
    expect(riskRes.body.items[0].installIdHash).toBeUndefined();
    expect(riskRes.body.items[0].ipHash).toBeUndefined();

    // 11. Deactivating public link blocks public voting profile lookup.
    const disableLink = await adminAgent
      .patch(`/api/admin/influencers/${inf1Id}`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ publicLinkActive: false });
    expect(disableLink.status).toBe(200);
    const pubLookup = await request(app).get(`/api/public/influencers/${inf1Slug}`);
    expect(pubLookup.status).toBe(404);

    // 12. Admin event pause and resume + audit log verification.
    const pauseRes = await adminAgent
      .patch('/api/admin/event/pause')
      .set('X-CSRF-Token', adminCsrf)
      .send({ reason: 'Stage 3 verification pause' });
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.isPaused).toBe(true);

    const resumeRes = await adminAgent
      .patch('/api/admin/event/resume')
      .set('X-CSRF-Token', adminCsrf)
      .send({});
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.isPaused).toBe(false);

    // 13. Locked account after 5 consecutive failed logins.
    const lockAgent = request.agent(app);
    const lockCsrf = await getCsrfToken(lockAgent);
    for (let i = 0; i < 5; i += 1) {
      const fail = await lockAgent
        .post('/api/auth/staff/login')
        .set('X-CSRF-Token', lockCsrf)
        .send({ email: 'owner@ayodhya.test', password: 'WrongPassword' });
      expect(fail.status).toBe(401);
    }
    const locked = await lockAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', lockCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
  });
});
