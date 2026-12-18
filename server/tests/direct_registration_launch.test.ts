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
  Influencer,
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
    MONGODB_DB_NAME: 'ayodhya_direct_launch_test',
    STAFF_JWT_SECRET: 'direct-staff-jwt-secret-min-32-chars01',
    VOTER_JWT_SECRET: 'direct-voter-jwt-secret-min-32-chars02',
    COOKIE_SECRET: 'direct-cookie-secret-min-32-chars00003',
    CSRF_SECRET: 'direct-csrf-secret-min-32-chars0000004',
    VOTER_IDENTITY_HMAC_SECRET: 'direct-voter-hmac-min-32-chars00000005',
    ACCESS_CODE_HMAC_SECRET: 'direct-code-hmac-min-32-chars000000006',
    DEVICE_HMAC_SECRET: 'direct-device-hmac-min-32-chars0000007',
    IP_HASH_SALT: 'direct-ip-salt-min-32-chars00000000008',
    GOOGLE_CLIENT_ID: '123456-test.apps.googleusercontent.com',
    CLOUDINARY_CLOUD_NAME: 'testcloud',
    CLOUDINARY_API_KEY: '1234567890',
    CLOUDINARY_API_SECRET: 'cloudinary-test-secret-01',
    TURNSTILE_SECRET_KEY: '0xTestTurnstileSecretKey001',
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

describe('Direct Participant Registration -> Admin Review -> Approval -> Unique Voting Link Workflow', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();
    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_direct_launch_test',
    });

    await Promise.all([
      Admin.init(),
      Influencer.init(),
      RegistrationAccessCode.init(),
      VoterIdentity.init(),
      Vote.init(),
      DeviceRiskRecord.init(),
      EventConfiguration.init(),
      AuditLog.init(),
    ]);
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      Admin.deleteMany({}),
      Influencer.deleteMany({}),
      RegistrationAccessCode.deleteMany({}),
      VoterIdentity.deleteMany({}),
      Vote.deleteMany({}),
      DeviceRiskRecord.deleteMany({}),
      EventConfiguration.deleteMany({}),
      AuditLog.deleteMany({}),
    ]);

    await Admin.create({
      email: 'owner@ayodhya.test',
      passwordHash: await hashPassword('LaunchOwnerPass#2026'),
      name: 'Launch Owner',
      isActive: true,
      tokenVersion: 1,
    });

    await EventConfiguration.create({
      key: 'primary',
      eventName: 'Ayodhya Mahotsav',
      startAt: new Date('2026-12-18T00:00:00+05:30'),
      endAt: new Date('2027-01-06T23:59:59+05:30'),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });
  });

  it('supports unlimited direct registrations without access codes, enforces Turnstile & duplicate guards, lists safely in admin review, approves voting links, and preserves global 1-Google-account-1-vote', async () => {
    const tokenIdentityMap: Record<string, VerifiedGoogleIdentity> = {
      'voter-tok-1': {
        sub: 'google-direct-sub-001',
        email: 'voter.one@gmail.com',
        name: 'Direct Voter One',
        emailVerified: true,
      },
      'voter-tok-2': {
        sub: 'google-direct-sub-002',
        email: 'voter.two@gmail.com',
        name: 'Direct Voter Two',
        emailVerified: true,
      },
    };

    const googleTokenVerifier: GoogleTokenVerifier = {
      async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
        const match = tokenIdentityMap[idToken];
        if (!match) {
          throw new Error('Unknown token');
        }
        return match;
      },
    };

    const turnstileVerifier: TurnstileVerifier = {
      async verify(token: string): Promise<boolean> {
        return token === 'valid-turnstile-tok';
      },
    };

    const env = buildEnv(mongoUri);
    const app = createApp(env, { googleTokenVerifier, turnstileVerifier });

    const regAgent = request.agent(app);
    const regCsrf = await getCsrf(regAgent);

    // 1. Direct upload-signature works WITHOUT accessCode and never leaks API secret
    const sigRes = await regAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', regCsrf)
      .send({})
      .expect(200);
    expect(sigRes.body.upload.cloudName).toBe('testcloud');
    expect(sigRes.body.upload.allowedFormats).toBe('jpg,jpeg,png,webp');
    expect(JSON.stringify(sigRes.body)).not.toContain('cloudinary-test-secret-01');

    // 2. Direct registration rejects missing/invalid Turnstile when TURNSTILE_SECRET_KEY is configured
    const badTurnstile = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Bot Attempt',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl:
          'https://res.cloudinary.com/testcloud/image/upload/v1/bot.jpg',
        instagramUrl: 'https://www.instagram.com/botattempt',
        email: 'bot@example.test',
        phone: '+919999000011',
        turnstileToken: 'wrong-turnstile-tok',
      })
      .expect(403);
    expect(badTurnstile.body.error.code).toBe('TURNSTILE_VERIFICATION_FAILED');

    // 3. Rejects f_svg transformation or /video/upload/ photo URLs
    await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Svg Attempt',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl:
          'https://res.cloudinary.com/testcloud/image/upload/f_svg/avatar.png',
        instagramUrl: 'https://www.instagram.com/svgattempt',
        email: 'svg@example.test',
        phone: '+919999000012',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(400);

    // 4. Multiple direct participants register cleanly WITHOUT colliding on partial registrationCodeId_1 index
    const reg1 = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Ananya Verma',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl:
          'https://res.cloudinary.com/testcloud/image/upload/v1/ananya.jpg',
        instagramUrl: 'https://www.instagram.com/ananyaverma',
        email: 'ananya@example.test',
        phone: '+91 98111 22334',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(201);
    expect(reg1.body.registration.approvalStatus).toBe('pending');
    expect(reg1.body.registration.registrationSource).toBe('direct');
    expect(reg1.body.registration.awardCategory).toBe('Best Influencer Award');

    const reg2 = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Rohan Pathak',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl:
          'https://res.cloudinary.com/testcloud/image/upload/v1/rohan.webp',
        instagramUrl: 'https://www.instagram.com/rohanpathak',
        email: 'rohan@example.test',
        phone: '+919822233445',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(201);
    expect(reg2.body.registration.approvalStatus).toBe('pending');

    // Duplicate phone number or email rejected cleanly (409 DUPLICATE_REGISTRATION)
    const dupPhone = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Ananya Duplicate Phone',
        awardCategory: 'Best Content Creator Award',
        profilePhotoUrl:
          'https://res.cloudinary.com/testcloud/image/upload/v1/dup.jpg',
        instagramUrl: 'https://www.instagram.com/ananyadup',
        email: 'another@example.test',
        phone: '9811122334', // normalizes to +919811122334
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(409);
    expect(dupPhone.body.error.code).toBe('DUPLICATE_REGISTRATION');

    // 5. Pending participants MUST NOT have public voting access
    const pendingList = await Influencer.find({}).lean();
    expect(pendingList).toHaveLength(2);
    for (const p of pendingList) {
      expect(p.registrationCodeId).toBeNull();
      expect(p.registrationSource).toBe('direct');
      await request(app)
        .get(`/api/public/influencers/${p.slug}`)
        .expect(404);
    }

    // 6. Admin reviews direct submissions without null-registrationCodeId crashes, and approves both
    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'LaunchOwnerPass#2026' })
      .expect(200);

    const listRes = await adminAgent
      .get('/api/staff/influencers?status=pending')
      .expect(200);
    expect(listRes.body.items).toHaveLength(2);
    expect(listRes.body.items[0].registrationSource).toBe('direct');
    expect(listRes.body.items[0].assignedMediator).toBeNull();

    const detailRes = await adminAgent
      .get(`/api/staff/influencers/${reg1.body.registration.id}`)
      .expect(200);
    expect(detailRes.body.influencer.registrationSource).toBe('direct');

    const approve1 = await adminAgent
      .patch(`/api/admin/influencers/${reg1.body.registration.id}/approve`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);
    expect(approve1.body.influencer.publicLinkActive).toBe(true);
    const slug1 = approve1.body.influencer.slug as string;

    const approve2 = await adminAgent
      .patch(`/api/admin/influencers/${reg2.body.registration.id}/approve`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);
    const slug2 = approve2.body.influencer.slug as string;

    // 7. Approved participant profile loads publicly and only allows voting once per Google account across categories
    const pub1 = await request(app)
      .get(`/api/public/influencers/${slug1}`)
      .expect(200);
    expect(pub1.body.influencer.fullName).toBe('Ananya Verma');
    expect(pub1.body.influencer.awardCategory).toBe('Best Influencer Award');

    const voterAgent = request.agent(app);
    const voterCsrf = await getCsrf(voterAgent);
    await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', voterCsrf)
      .send({ idToken: 'voter-tok-1' })
      .expect(200);

    await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        influencerSlug: slug1,
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(201);

    // Same Google account opening second participant URL (different award category!) is rejected 409 ALREADY_VOTED
    const secondVoteRes = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        influencerSlug: slug2,
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(409);
    expect(secondVoteRes.body.error.code).toBe('ALREADY_VOTED');

    // Audit log recorded direct registration + approval cleanly
    const auditActions = (await AuditLog.find({}).select('action').lean()).map(
      (a) => a.action
    );
    expect(auditActions).toEqual(
      expect.arrayContaining([
        'REGISTER_TURNSTILE_FAILED',
        'PARTICIPANT_REGISTERED',
        'INFLUENCER_APPROVED',
        'VOTE_REJECTED_DUPLICATE',
      ])
    );
  });
});
