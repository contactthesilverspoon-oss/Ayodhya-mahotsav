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
import { hashPassword, hmacSha256 } from '../src/utils/crypto.js';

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
    MONGODB_DB_NAME: 'ayodhya_onboarding_hotfix_test',
    STAFF_JWT_SECRET: 'hotfix-staff-jwt-secret-min-32-chars01',
    VOTER_JWT_SECRET: 'hotfix-voter-jwt-secret-min-32-chars02',
    COOKIE_SECRET: 'hotfix-cookie-secret-min-32-chars00003',
    CSRF_SECRET: 'hotfix-csrf-secret-min-32-chars0000004',
    VOTER_IDENTITY_HMAC_SECRET: 'hotfix-voter-hmac-min-32-chars00000005',
    ACCESS_CODE_HMAC_SECRET: 'hotfix-code-hmac-min-32-chars000000006',
    DEVICE_HMAC_SECRET: 'hotfix-device-hmac-min-32-chars0000007',
    IP_HASH_SALT: 'hotfix-ip-salt-min-32-chars00000000008',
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

describe('Hotfix — Access-Code Verified + Login-Gated Participant Onboarding Workflow', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();
    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_onboarding_hotfix_test',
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
      passwordHash: await hashPassword('HotfixOwnerPass#2026'),
      name: 'Hotfix Owner',
      isActive: true,
      tokenVersion: 1,
    });

    await EventConfiguration.create({
      key: 'primary',
      eventName: 'Ayodhya Mahotsav',
      startAt: new Date(Date.now() - 3600_000),
      endAt: new Date(Date.now() + 86400_000),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });
  });

  it('enforces access-code verification -> participant login -> bound form submission -> admin approval, preserving pre-existing data & global 1-vote integrity', async () => {
    const tokenIdentityMap: Record<string, VerifiedGoogleIdentity> = {
      'creator-tok-1': {
        sub: 'google-creator-sub-001',
        email: 'ananya.creator@gmail.com',
        name: 'Ananya Verma',
        emailVerified: true,
      },
      'creator-tok-2': {
        sub: 'google-creator-sub-002',
        email: 'rohan.creator@gmail.com',
        name: 'Rohan Pathak',
        emailVerified: true,
      },
      'voter-tok-1': {
        sub: 'google-voter-sub-001',
        email: 'voter.one@gmail.com',
        name: 'First Voter',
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
    const app = createApp(env, {
      googleTokenVerifier,
      turnstileVerifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    // Seed pre-existing approved participant + vote record that must remain untouched throughout onboarding
    const seededAdmin = await Admin.findOne({ email: 'owner@ayodhya.test' }).lean();
    const legacyInf = await Influencer.create({
      fullName: 'Existing Participant',
      slug: 'existing-participant-001',
      awardCategory: 'Best Content Creator Award',
      profilePhotoUrl: 'https://res.cloudinary.com/testcloud/image/upload/v1/legacy.jpg',
      instagramUrl: 'https://www.instagram.com/existingparticipant',
      email: 'existing@example.test',
      phone: '+919900011122',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      voteCount: 2,
      reviewedById: seededAdmin!._id,
      reviewedAt: new Date(),
    });
    const legacyVoterIdHash = hmacSha256(
      env.voterIdentityHmacSecret,
      'legacy-voter-sub'
    );
    const legacyVoteId = new mongoose.Types.ObjectId();
    const legacyVoterIdentity = await VoterIdentity.create({
      googleSubHash: legacyVoterIdHash,
      emailHash: hmacSha256(env.voterIdentityHmacSecret, 'legacy@voter.test'),
      hasVoted: true,
      votedAt: new Date(),
      voteId: legacyVoteId,
    });
    await Vote.create({
      _id: legacyVoteId,
      voterIdentityId: legacyVoterIdentity._id,
      googleSubHash: legacyVoterIdHash,
      voterName: 'Legacy Voter',
      voterEmail: 'legacy@voter.test',
      influencerId: legacyInf._id,
      influencerNameSnapshot: legacyInf.fullName,
      turnstileVerifiedAt: new Date(),
      votedAt: new Date(),
    });

    // Admin issues codes through restored /api/staff/codes
    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'HotfixOwnerPass#2026' })
      .expect(200);

    const activeCodeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', adminCsrf)
      .send({ label: 'Ananya Official Code', expiresInHours: 48 })
      .expect(201);
    const activeCode = activeCodeRes.body.plainCode as string;

    const secondCodeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', adminCsrf)
      .send({ label: 'Rohan Official Code', expiresInHours: 48 })
      .expect(201);
    const secondCode = secondCodeRes.body.plainCode as string;

    const revokedCodeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', adminCsrf)
      .send({ label: 'Revoked Entry', expiresInHours: 48 })
      .expect(201);
    await adminAgent
      .patch(`/api/staff/codes/${revokedCodeRes.body.code.id}/revoke`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);

    const expiredCodeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', adminCsrf)
      .send({ label: 'Expired Entry', expiresInHours: 48 })
      .expect(201);
    await RegistrationAccessCode.updateOne(
      { _id: expiredCodeRes.body.code.id },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } }
    );

    const regAgent = request.agent(app);
    const regCsrf = await getCsrf(regAgent);

    // Test 4: Unverified participant cannot call login, upload-signature, or register directly (403)
    const initialSession = await regAgent.get('/api/creators/session').expect(200);
    expect(initialSession.body.codeVerified).toBe(false);
    expect(initialSession.body.authenticated).toBe(false);

    await regAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', regCsrf)
      .send({ idToken: 'creator-tok-1' })
      .expect(403);

    await regAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', regCsrf)
      .send({})
      .expect(403);

    const unverifiedReg = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: activeCode,
        fullName: 'Bypass Attempt',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/testcloud/image/upload/v1/a.jpg',
        instagramUrl: 'https://www.instagram.com/bypass',
        email: 'bypass@example.test',
        phone: '+919800000001',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(403);
    expect(unverifiedReg.body.error.code).toBe('REGISTRATION_CODE_REQUIRED');

    // Test 2 & 3: Invalid, expired, and revoked codes rejected consistently
    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: 'AYM-0000-0000-0000-0000' })
      .expect(404);

    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: revokedCodeRes.body.plainCode })
      .expect(403);

    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: expiredCodeRes.body.plainCode })
      .expect(410);

    // Test 1 & 5: Valid code unlocks Step 2 (login), while form endpoints remain blocked (401) until Google sign-in completes
    const valRes = await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: activeCode })
      .expect(200);
    expect(valRes.body.valid).toBe(true);
    expect(valRes.body.label).toBe('Ananya Official Code');
    expect(valRes.body.codeHash).toBeUndefined();
    expect(valRes.body.codeId).toBeUndefined();

    const midSession = await regAgent.get('/api/creators/session').expect(200);
    expect(midSession.body.codeVerified).toBe(true);
    expect(midSession.body.authenticated).toBe(false);

    await regAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', regCsrf)
      .send({})
      .expect(401);

    const unauthReg = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Ananya Verma',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/testcloud/image/upload/v1/ananya.jpg',
        instagramUrl: 'https://www.instagram.com/ananyaverma',
        email: 'ananya@example.test',
        phone: '+919811122334',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(401);
    expect(unauthReg.body.error.code).toBe('REGISTRATION_AUTH_REQUIRED');

    // Step 2: Complete Google Sign-In
    const authRes = await regAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', regCsrf)
      .send({ idToken: 'creator-tok-1' })
      .expect(200);
    expect(authRes.body.participantAuth.email).toBe('ananya.creator@gmail.com');
    // Voter eligibility cookie must NOT have been set by participant onboarding login
    const voterMe = await regAgent.get('/api/auth/voter/me').expect(401);
    expect(voterMe.body.error.code).toBe('VOTER_UNAUTHENTICATED');

    const authedSession = await regAgent.get('/api/creators/session').expect(200);
    expect(authedSession.body.codeVerified).toBe(true);
    expect(authedSession.body.authenticated).toBe(true);

    // Code reassignment protection: mismatched accessCode parameter in body must fail 403
    const reassignSig = await regAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: secondCode })
      .expect(403);
    expect(reassignSig.body.error.code).toBe('ACCESS_CODE_REASSIGNMENT_BLOCKED');

    const reassignReg = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: secondCode,
        fullName: 'Ananya Verma',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/testcloud/image/upload/v1/ananya.jpg',
        instagramUrl: 'https://www.instagram.com/ananyaverma',
        email: 'ananya@example.test',
        phone: '+919811122334',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(403);
    expect(reassignReg.body.error.code).toBe('ACCESS_CODE_REASSIGNMENT_BLOCKED');

    // Switching validated code clears prior authentication session cookie so user must re-authenticate
    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: secondCode })
      .expect(200);
    const switchedSession = await regAgent.get('/api/creators/session').expect(200);
    expect(switchedSession.body.codeVerified).toBe(true);
    expect(switchedSession.body.authenticated).toBe(false);

    // Re-bind back to activeCode + creator-tok-1 and complete Step 3 submission
    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: activeCode })
      .expect(200);
    await regAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', regCsrf)
      .send({ idToken: 'creator-tok-1' })
      .expect(200);

    // Test 6 & 7: Authenticated & verified -> upload signature works, Turnstile failure doesn't consume code, valid submission saves pending & redeems code
    const sigRes = await regAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', regCsrf)
      .send({})
      .expect(200);
    expect(sigRes.body.upload.cloudName).toBe('testcloud');
    expect(JSON.stringify(sigRes.body)).not.toContain('cloudinary-test-secret-01');

    await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Ananya Verma',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/testcloud/image/upload/v1/ananya.jpg',
        instagramUrl: 'https://www.instagram.com/ananyaverma',
        email: 'ananya@example.test',
        phone: '+919811122334',
        turnstileToken: 'wrong-turnstile-tok',
      })
      .expect(403);

    const regSuccess = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        fullName: 'Ananya Verma',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/testcloud/image/upload/v1/ananya.jpg',
        instagramUrl: 'https://www.instagram.com/ananyaverma',
        email: 'ananya@example.test',
        phone: '+919811122334',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(201);
    expect(regSuccess.body.registration.approvalStatus).toBe('pending');
    expect(regSuccess.body.registration.registrationSource).toBe('code');
    expect(regSuccess.body.registration.awardCategory).toBe('Best Influencer Award');

    // Onboarding cookies are cleared upon successful redemption & code is marked redeemed (cannot reuse)
    const afterSubmitSession = await regAgent.get('/api/creators/session').expect(200);
    expect(afterSubmitSession.body.codeVerified).toBe(false);
    expect(afterSubmitSession.body.authenticated).toBe(false);

    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: activeCode })
      .expect(409);

    const pendingInf = await Influencer.findById(regSuccess.body.registration.id).lean();
    expect(pendingInf!.publicLinkActive).toBe(false);
    await request(app)
      .get(`/api/public/influencers/${pendingInf!.slug}`)
      .expect(404);

    // Test 8: Admin approves -> public voting link becomes active
    const approveRes = await adminAgent
      .patch(`/api/admin/influencers/${pendingInf!._id.toString()}/approve`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);
    expect(approveRes.body.influencer.publicLinkActive).toBe(true);
    const approvedSlug = approveRes.body.influencer.slug as string;

    const pubRes = await request(app)
      .get(`/api/public/influencers/${approvedSlug}`)
      .expect(200);
    expect(pubRes.body.influencer.fullName).toBe('Ananya Verma');

    // Test 9: Existing participant + votes remain intact & global 1-vote integrity works across categories
    const preservedExisting = await Influencer.findById(legacyInf._id).lean();
    expect(preservedExisting!.voteCount).toBe(2);
    expect(preservedExisting!.publicLinkActive).toBe(true);

    const voterAgent = request.agent(app);
    const voterCsrf = await getCsrf(voterAgent);
    await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', voterCsrf)
      .send({ idToken: 'voter-tok-1' })
      .expect(200);

    await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        fullName: 'Hotfix Verified Voter',
        age: 24,
        residentialAddress: '8 Hanumangarhi Road, Ayodhya, UP 224001',
        phone: '+919876543213',
      })
      .expect(201);

    await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({ influencerSlug: approvedSlug, turnstileToken: 'valid-turnstile-tok' })
      .expect(201);

    const secondVote = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        influencerSlug: legacyInf.slug,
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(409);
    expect(secondVote.body.error.code).toBe('ALREADY_VOTED');

    // Test 10: Mid-session revocation of verified code invalidates onboarding session and blocks registration
    const rohanAgent = request.agent(app);
    const rohanCsrf = await getCsrf(rohanAgent);
    await rohanAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', rohanCsrf)
      .send({ accessCode: secondCode })
      .expect(200);
    await rohanAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', rohanCsrf)
      .send({ idToken: 'creator-tok-2' })
      .expect(200);

    await adminAgent
      .patch(`/api/staff/codes/${secondCodeRes.body.code.id}/revoke`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);

    const revokedMidway = await rohanAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', rohanCsrf)
      .send({
        fullName: 'Rohan Pathak',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl: 'https://res.cloudinary.com/testcloud/image/upload/v1/rohan.jpg',
        instagramUrl: 'https://www.instagram.com/rohanpathak',
        email: 'rohan@example.test',
        phone: '+919822233445',
        turnstileToken: 'valid-turnstile-tok',
      })
      .expect(403);
    expect(revokedMidway.body.error.code).toBe('ACCESS_CODE_REVOKED');

    const clearedSession = await rohanAgent.get('/api/creators/session').expect(200);
    expect(clearedSession.body.codeVerified).toBe(false);
    expect(clearedSession.body.authenticated).toBe(false);
  });
});
