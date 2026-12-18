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
import type {
  GoogleTokenVerifier,
  VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import type { TurnstileVerifier } from '../src/services/turnstile.service.js';
import { submitVote } from '../src/services/vote.service.js';
import { hashPassword } from '../src/utils/crypto.js';

const TEST_USERS: Record<string, VerifiedGoogleIdentity> = {
  'token:voter-alpha': {
    sub: 'synthetic-google-sub-alpha-001',
    email: 'synthetic.alpha@example.test',
    name: 'Synthetic Voter Alpha',
    emailVerified: true,
  },
  'token:voter-beta': {
    sub: 'synthetic-google-sub-beta-002',
    email: 'synthetic.beta@example.test',
    name: 'Synthetic Voter Beta',
    emailVerified: true,
  },
  'token:voter-gamma': {
    sub: 'synthetic-google-sub-gamma-003',
    email: 'synthetic.gamma@example.test',
    name: 'Synthetic Voter Gamma',
    emailVerified: true,
  },
  'token:voter-race': {
    sub: 'synthetic-google-sub-race-004',
    email: 'synthetic.race@example.test',
    name: 'Synthetic Race Voter',
    emailVerified: true,
  },
  'token:voter-risk': {
    sub: 'synthetic-google-sub-risk-005',
    email: 'synthetic.risk@example.test',
    name: 'Synthetic Risk Voter',
    emailVerified: true,
  },
  'token:creator-alpha': {
    sub: 'synthetic-creator-sub-alpha-001',
    email: 'creator.alpha@example.test',
    name: 'Creator Alpha',
    emailVerified: true,
  },
  'token:creator-beta': {
    sub: 'synthetic-creator-sub-beta-002',
    email: 'creator.beta@example.test',
    name: 'Creator Beta',
    emailVerified: true,
  },
};

const fakeGoogleVerifier: GoogleTokenVerifier = {
  async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
    const found = TEST_USERS[idToken];
    if (!found) {
      throw new Error('Invalid synthetic test Google token');
    }
    return found;
  },
};

const fakeTurnstileVerifier: TurnstileVerifier = {
  async verify(token: string): Promise<boolean> {
    return token === 'valid-turnstile-token';
  },
};

async function getCsrfToken(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf');
  expect(res.status).toBe(200);
  return res.body.csrfToken as string;
}

describe('Stage 2 — Secure Backend, Access Codes, RBAC, Device Risk & Global Voting', () => {
  let replSet: MongoMemoryReplSet | null = null;
  let env: AppEnv;

  beforeAll(async () => {
    const externalUri = process.env.TEST_MONGODB_URI?.trim();
    let mongoUri: string;

    if (externalUri) {
      mongoUri = externalUri;
    } else {
      replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: 'wiredTiger' },
      });
      mongoUri = replSet.getUri();
    }

    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_mahotsav_test',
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
      MONGODB_URI: mongoUri,
      MONGODB_DB_NAME: 'ayodhya_mahotsav_test',
      STAFF_JWT_SECRET: 'test-staff-jwt-secret-32-chars-minimum-01',
      VOTER_JWT_SECRET: 'test-voter-jwt-secret-32-chars-minimum-02',
      COOKIE_SECRET: 'test-cookie-secret-at-least-32-chars-03',
      CSRF_SECRET: 'test-csrf-secret-at-least-32-chars-0004',
      VOTER_IDENTITY_HMAC_SECRET: 'test-voter-hmac-secret-32-chars-min-05',
      ACCESS_CODE_HMAC_SECRET: 'test-code-hmac-secret-32-chars-min-006',
      DEVICE_HMAC_SECRET: 'test-device-hmac-secret-32-chars-min-07',
      IP_HASH_SALT: 'test-ip-hash-salt-at-least-32-chars-008',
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

    // Seed synthetic Admin and active EventConfiguration window covering current test runs.
    const adminPasswordHash = await hashPassword('AdminPass#2026Strong');
    const admin = await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Synthetic Event Owner',
      passwordHash: adminPasswordHash,
      role: 'admin',
      isActive: true,
    });

    const mediatorPasswordHash = await hashPassword('MediatorPass#2026Strong');
    await Mediator.create({
      email: 'mediator@ayodhya.test',
      name: 'Synthetic Mediator',
      passwordHash: mediatorPasswordHash,
      role: 'mediator',
      isActive: true,
      createdByAdminId: admin._id,
    });

    // Active event window centered around "now" for live HTTP voting tests
    await EventConfiguration.create({
      key: 'primary',
      eventName: 'Ayodhya Mahotsav',
      startAt: new Date(Date.now() - 60 * 60 * 1000),
      endAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });
  });

  function buildTestApp() {
    return createApp(env, {
      googleTokenVerifier: fakeGoogleVerifier,
      turnstileVerifier: fakeTurnstileVerifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
  }

  async function loginAs(
    app: ReturnType<typeof createApp>,
    email: string,
    password: string
  ) {
    const agent = request.agent(app);
    const csrf = await getCsrfToken(agent);
    const res = await agent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password });
    expect(res.status).toBe(200);
    return { agent, csrf };
  }

  async function createAndApproveInfluencer(
    app: ReturnType<typeof createApp>,
    fullName: string
  ): Promise<{ slug: string; id: string }> {
    const { agent: adminAgent, csrf } = await loginAs(
      app,
      'owner@ayodhya.test',
      'AdminPass#2026Strong'
    );

    const codeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', csrf)
      .send({ label: `${fullName} Entry`, expiresInHours: 48 });
    expect(codeRes.status).toBe(201);
    const plainCode = codeRes.body.plainCode as string;

    const creatorAgent = request.agent(app);
    const creatorCsrf = await getCsrfToken(creatorAgent);
    await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: plainCode })
      .expect(200);
    await creatorAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ idToken: 'token:creator-alpha' })
      .expect(200);

    const regRes = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        fullName,
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
        instagramUrl: `https://instagram.com/${fullName.toLowerCase().replace(/\s+/g, '_')}`,
        email: `${fullName.toLowerCase().replace(/\s+/g, '.')}@creator.test`,
        phone: '9876543210',
        bio: 'Cultural storyteller from Ayodhya.',
        accessCode: plainCode,
      });
    expect(regRes.status).toBe(201);
    const id = regRes.body.registration.id as string;

    const approveRes = await adminAgent
      .patch(`/api/admin/influencers/${id}/approve`)
      .set('X-CSRF-Token', csrf)
      .send({});
    expect(approveRes.status).toBe(200);

    return { id, slug: approveRes.body.influencer.slug as string };
  }

  it('enforces registration code security: hashed storage, single-use, invalid, expired, revoked, and unapproved blocking', async () => {
    const app = buildTestApp();
    const { agent: mediatorAgent, csrf: medCsrf } = await loginAs(
      app,
      'mediator@ayodhya.test',
      'MediatorPass#2026Strong'
    );

    // 1. Mediator generates an active code; verify plaintext is never stored in DB.
    const genRes = await mediatorAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', medCsrf)
      .send({ label: 'Creator One', expiresInHours: 24 });
    expect(genRes.status).toBe(201);
    const activeCode = genRes.body.plainCode as string;
    const activeCodeId = genRes.body.code.id as string;

    const dbDoc = await RegistrationAccessCode.findById(activeCodeId)
      .select('+codeHash')
      .lean();
    expect(dbDoc).not.toBeNull();
    expect(dbDoc!.codeHash).not.toBe(activeCode);
    expect(JSON.stringify(dbDoc)).not.toContain(activeCode);

    // 2. Unverified registration cannot bypass /validate-code; invalid access code is rejected.
    const creatorAgent = request.agent(app);
    const creatorCsrf = await getCsrfToken(creatorAgent);
    const unverifiedRes = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        fullName: 'Bypass Attempt',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
        instagramUrl: 'https://instagram.com/bypass_attempt',
        email: 'bypass@creator.test',
        phone: '9876500000',
        accessCode: activeCode,
      });
    expect(unverifiedRes.status).toBe(403);
    expect(unverifiedRes.body.error.code).toBe('REGISTRATION_CODE_REQUIRED');

    const invalidRes = await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        accessCode: 'AYM-AAAA-BBBB-CCCC-DDDD',
      });
    expect(invalidRes.status).toBe(404);
    expect(invalidRes.body.error.code).toBe('INVALID_ACCESS_CODE');

    // 3. Expired access code is rejected.
    const expiredGen = await mediatorAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', medCsrf)
      .send({ label: 'Will Expire', expiresInHours: 24 });
    const expiredPlain = expiredGen.body.plainCode as string;
    await RegistrationAccessCode.updateOne(
      { _id: expiredGen.body.code.id },
      { $set: { expiresAt: new Date(Date.now() - 10_000) } }
    );
    const expiredRes = await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        accessCode: expiredPlain,
      });
    expect(expiredRes.status).toBe(410);
    expect(expiredRes.body.error.code).toBe('ACCESS_CODE_EXPIRED');

    // 4. Revoked access code is rejected.
    const revGen = await mediatorAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', medCsrf)
      .send({ label: 'Will Revoke', expiresInHours: 24 });
    const revPlain = revGen.body.plainCode as string;
    const revPatch = await mediatorAgent
      .patch(`/api/staff/codes/${revGen.body.code.id}/revoke`)
      .set('X-CSRF-Token', medCsrf)
      .send({});
    expect(revPatch.status).toBe(200);
    const revokedRes = await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        accessCode: revPlain,
      });
    expect(revokedRes.status).toBe(403);
    expect(revokedRes.body.error.code).toBe('ACCESS_CODE_REVOKED');

    // 5. Verified code requires participant sign-in; after Google auth, registration succeeds in pending state.
    await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: activeCode })
      .expect(200);

    const unauthReg = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        fullName: 'Pending Star',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
        instagramUrl: 'https://instagram.com/pending_star',
        email: 'pending@creator.test',
        phone: '9876500004',
      });
    expect(unauthReg.status).toBe(401);
    expect(unauthReg.body.error.code).toBe('REGISTRATION_AUTH_REQUIRED');

    await creatorAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ idToken: 'token:creator-alpha' })
      .expect(200);

    const validReg = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        fullName: 'Pending Star',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
        instagramUrl: 'https://instagram.com/pending_star',
        email: 'pending@creator.test',
        phone: '9876500004',
        accessCode: activeCode,
      });
    expect(validReg.status).toBe(201);
    expect(validReg.body.registration.approvalStatus).toBe('pending');

    const pendingDoc = await Influencer.findById(validReg.body.registration.id).lean();
    expect(pendingDoc!.publicLinkActive).toBe(false);

    const publicLookup = await request(app).get(
      `/api/public/influencers/${pendingDoc!.slug}`
    );
    expect(publicLookup.status).toBe(404);

    // Voter tries to vote for unapproved influencer.
    const voterAgent = request.agent(app);
    const voterCsrf = await getCsrfToken(voterAgent);
    await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', voterCsrf)
      .send({ idToken: 'token:voter-alpha' });

    const votePending = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        influencerSlug: pendingDoc!.slug,
        turnstileToken: 'valid-turnstile-token',
      });
    expect(votePending.status).toBe(403);
    expect(votePending.body.error.code).toBe('INFLUENCER_NOT_APPROVED');

    // 6. Reused code cannot be validated or redeemed again.
    const reuseRes = await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        accessCode: activeCode,
      });
    expect(reuseRes.status).toBe(409);
    expect(reuseRes.body.error.code).toBe('ACCESS_CODE_REDEEMED');
  });

  it('allows one valid vote, blocks duplicate votes and cross-influencer votes, and handles concurrent duplicate submissions atomically', async () => {
    const app = buildTestApp();
    const influencerA = await createAndApproveInfluencer(app, 'Ananya Mishra');
    const influencerB = await createAndApproveInfluencer(app, 'Rohan Verma');

    // Public profile lookup works ONLY for approved single slug.
    const profileRes = await request(app).get(
      `/api/public/influencers/${influencerA.slug}`
    );
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.influencer.fullName).toBe('Ananya Mishra');

    // 1. Valid vote succeeds.
    const voterA = request.agent(app);
    const csrfA = await getCsrfToken(voterA);
    const googleRes = await voterA
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrfA)
      .send({ idToken: 'token:voter-alpha' });
    expect(googleRes.status).toBe(200);
    expect(googleRes.body.voter.hasVoted).toBe(false);

    await voterA
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrfA)
      .send({
        fullName: 'Synthetic Voter Alpha',
        age: 26,
        residentialAddress: '10 Ram Nagar, Ayodhya, UP 224001',
        phone: '+919876543215',
      })
      .expect(201);

    const vote1 = await voterA
      .post('/api/votes')
      .set('X-CSRF-Token', csrfA)
      .send({
        influencerSlug: influencerA.slug,
        turnstileToken: 'valid-turnstile-token',
      });
    expect(vote1.status).toBe(201);
    expect(vote1.body.ok).toBe(true);
    expect(vote1.body.vote.influencerSlug).toBe(influencerA.slug);

    // 2. Duplicate vote for the same influencer is rejected.
    const dupSame = await voterA
      .post('/api/votes')
      .set('X-CSRF-Token', csrfA)
      .send({
        influencerSlug: influencerA.slug,
        turnstileToken: 'valid-turnstile-token',
      });
    expect(dupSame.status).toBe(409);
    expect(dupSame.body.error.code).toBe('ALREADY_VOTED');

    // 3. Same Google account voting for a DIFFERENT influencer is also rejected (and does not reveal first choice).
    const dupOther = await voterA
      .post('/api/votes')
      .set('X-CSRF-Token', csrfA)
      .send({
        influencerSlug: influencerB.slug,
        turnstileToken: 'valid-turnstile-token',
      });
    expect(dupOther.status).toBe(409);
    expect(dupOther.body.error.code).toBe('ALREADY_VOTED');
    expect(JSON.stringify(dupOther.body)).not.toContain(influencerA.slug);

    // 4. Concurrent duplicate submissions from the same Google account allow ONLY 1 vote.
    const voterRace = request.agent(app);
    const csrfRace = await getCsrfToken(voterRace);
    await voterRace
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrfRace)
      .send({ idToken: 'token:voter-race' });

    await voterRace
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrfRace)
      .send({
        fullName: 'Synthetic Race Voter',
        age: 29,
        residentialAddress: '11 Ram Nagar, Ayodhya, UP 224001',
        phone: '+919876543216',
      })
      .expect(201);

    const raceResults = await Promise.all([
      voterRace
        .post('/api/votes')
        .set('X-CSRF-Token', csrfRace)
        .send({
          influencerSlug: influencerA.slug,
          turnstileToken: 'valid-turnstile-token',
        }),
      voterRace
        .post('/api/votes')
        .set('X-CSRF-Token', csrfRace)
        .send({
          influencerSlug: influencerB.slug,
          turnstileToken: 'valid-turnstile-token',
        }),
      voterRace
        .post('/api/votes')
        .set('X-CSRF-Token', csrfRace)
        .send({
          influencerSlug: influencerA.slug,
          turnstileToken: 'valid-turnstile-token',
        }),
      voterRace
        .post('/api/votes')
        .set('X-CSRF-Token', csrfRace)
        .send({
          influencerSlug: influencerB.slug,
          turnstileToken: 'valid-turnstile-token',
        }),
    ]);

    const successes = raceResults.filter((r) => r.status === 201);
    const conflicts = raceResults.filter((r) => r.status === 409);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(3);

    const totalVotesInDb = await Vote.countDocuments({});
    const totalIdentitiesInDb = await VoterIdentity.countDocuments({});
    expect(totalVotesInDb).toBe(2); // voter-alpha + 1 from voter-race
    expect(totalIdentitiesInDb).toBe(2);

    const [docA, docB] = await Promise.all([
      Influencer.findById(influencerA.id).lean(),
      Influencer.findById(influencerB.id).lean(),
    ]);
    expect(docA!.voteCount + docB!.voteCount).toBe(2);
  });

  it('enforces server-side event schedule (before start, after close, paused, and resumed)', async () => {
    const app = buildTestApp();
    const influencer = await createAndApproveInfluencer(app, 'Kavya Tiwari');

    // 1. Pause and resume via admin API.
    const { agent: adminAgent, csrf: adminCsrf } = await loginAs(
      app,
      'owner@ayodhya.test',
      'AdminPass#2026Strong'
    );
    const pauseRes = await adminAgent
      .patch('/api/admin/event/pause')
      .set('X-CSRF-Token', adminCsrf)
      .send({ reason: 'Maintenance check' });
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.isPaused).toBe(true);

    const voterAgent = request.agent(app);
    const voterCsrf = await getCsrfToken(voterAgent);
    await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', voterCsrf)
      .send({ idToken: 'token:voter-beta' });

    const whilePaused = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        influencerSlug: influencer.slug,
        turnstileToken: 'valid-turnstile-token',
      });
    expect(whilePaused.status).toBe(403);
    expect(whilePaused.body.error.code).toBe('EVENT_PAUSED');

    // Resume voting.
    const resumeRes = await adminAgent
      .patch('/api/admin/event/resume')
      .set('X-CSRF-Token', adminCsrf)
      .send({});
    expect(resumeRes.status).toBe(200);

    // 2. Test scheduled (before 18 Dec 2026 00:00 IST) & closed (after 6 Jan 2027 23:59:59 IST) boundaries.
    await EventConfiguration.updateOne(
      { key: 'primary' },
      {
        $set: {
          startAt: new Date('2026-12-18T00:00:00+05:30'),
          endAt: new Date('2027-01-06T23:59:59+05:30'),
          isPaused: false,
        },
      }
    );

    const beforeStartDate = new Date('2026-12-17T23:59:59+05:30');
    await expect(
      submitVote({
        env,
        voter: TEST_USERS['token:voter-beta']!,
        influencerSlug: influencer.slug,
        turnstileToken: 'valid-turnstile-token',
        remoteIp: '203.0.113.10',
        installContext: { installId: 'inst-1', wasMissing: false, wasTampered: false },
        turnstileVerifier: fakeTurnstileVerifier,
        now: beforeStartDate,
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'EVENT_NOT_STARTED' });

    const afterEndDate = new Date('2027-01-07T00:00:00+05:30');
    await expect(
      submitVote({
        env,
        voter: TEST_USERS['token:voter-beta']!,
        influencerSlug: influencer.slug,
        turnstileToken: 'valid-turnstile-token',
        remoteIp: '203.0.113.10',
        installContext: { installId: 'inst-1', wasMissing: false, wasTampered: false },
        turnstileVerifier: fakeTurnstileVerifier,
        now: afterEndDate,
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'EVENT_CLOSED' });

    // Inside official window succeeds!
    const betaVoter = TEST_USERS['token:voter-beta']!;
    await seedVoterProfileForTest({
      env,
      sub: betaVoter.sub,
      fullName: betaVoter.name,
      email: betaVoter.email,
      phone: '+919876543217',
    });
    const duringEventDate = new Date('2026-12-20T12:00:00+05:30');
    const validInsideWindow = await submitVote({
      env,
      voter: betaVoter,
      influencerSlug: influencer.slug,
      turnstileToken: 'valid-turnstile-token',
      remoteIp: '203.0.113.10',
      installContext: { installId: 'inst-1', wasMissing: false, wasTampered: false },
      turnstileVerifier: fakeTurnstileVerifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      now: duringEventDate,
    });
    expect(validInsideWindow.influencerSlug).toBe(influencer.slug);
  });

  it('enforces RBAC, CSRF, NoSQL injection guards, Turnstile failure, and logs device risk without falsely blocking', async () => {
    const app = buildTestApp();
    const influencer = await createAndApproveInfluencer(app, 'Siddharth Rai');

    // 1. CSRF rejection when token missing.
    const noCsrf = await request(app)
      .post('/api/auth/staff/login')
      .send({ email: 'owner@ayodhya.test', password: 'AdminPass#2026Strong' });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe('CSRF_TOKEN_MISSING');

    // 2. NoSQL $ operator key rejection.
    const agent = request.agent(app);
    const csrf = await getCsrfToken(agent);
    const nosqlAttempt = await agent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf)
      .send({ email: { $ne: null }, password: 'x' });
    expect(nosqlAttempt.status).toBe(400);
    expect(nosqlAttempt.body.error.code).toBe('UNSAFE_INPUT_KEY');

    // 3. Mediator cannot access Admin-only endpoints.
    const { agent: medAgent, csrf: medCsrf } = await loginAs(
      app,
      'mediator@ayodhya.test',
      'MediatorPass#2026Strong'
    );
    const forbiddenOverview = await medAgent.get('/api/admin/overview');
    expect(forbiddenOverview.status).toBe(403);
    expect(forbiddenOverview.body.error.code).toBe('FORBIDDEN');

    const forbiddenPause = await medAgent
      .patch('/api/admin/event/pause')
      .set('X-CSRF-Token', medCsrf)
      .send({});
    expect(forbiddenPause.status).toBe(403);

    // 4. Turnstile failure blocks vote.
    const voterAgent = request.agent(app);
    const voterCsrf = await getCsrfToken(voterAgent);
    await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', voterCsrf)
      .send({ idToken: 'token:voter-gamma' });

    const badTurnstile = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', voterCsrf)
      .send({
        influencerSlug: influencer.slug,
        turnstileToken: 'bad-turnstile-token',
      });
    expect(badTurnstile.status).toBe(403);
    expect(badTurnstile.body.error.code).toBe('TURNSTILE_VERIFICATION_FAILED');

    // 5. Voter cannot access staff/admin APIs.
    const voterToAdmin = await voterAgent.get('/api/admin/overview');
    expect(voterToAdmin.status).toBe(401);

    // 6. High device-risk signals (tampered install cookie + repeated IP velocity) log flag without blocking valid Google vote.
    await DeviceRiskRecord.insertMany(
      Array.from({ length: 6 }, (_, i) => ({
        installIdHash: `prior-install-${i}`,
        signalHash: null,
        ipHash: '1f'.repeat(32), // placeholder for other tests; tested directly via submitVote below
        riskScore: 15,
        riskSignals: ['MISSING_INSTALL_COOKIE'],
        action: 'allow',
        expiresAt: new Date(Date.now() + 86400_000),
      }))
    );

    const riskVoter = TEST_USERS['token:voter-risk']!;
    await seedVoterProfileForTest({
      env,
      sub: riskVoter.sub,
      fullName: riskVoter.name,
      email: riskVoter.email,
      phone: '+919876543218',
    });

    const riskyVote = await submitVote({
      env,
      voter: riskVoter,
      influencerSlug: influencer.slug,
      turnstileToken: 'valid-turnstile-token',
      remoteIp: '198.51.100.77',
      installContext: {
        installId: 'fresh-after-tamper',
        wasMissing: true,
        wasTampered: true,
      },
      clientSignals: {
        timezone: 'Asia/Kolkata',
        language: 'en-IN',
        platform: 'Android',
        screenBucket: 'mobile',
      },
      turnstileVerifier: fakeTurnstileVerifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
    expect(riskyVote.influencerSlug).toBe(influencer.slug);

    // Check DeviceRiskRecord recorded signals and admin overview reflects real data.
    const riskDocs = await DeviceRiskRecord.find({
      riskSignals: mongoose.trusted({
        $all: ['MISSING_INSTALL_COOKIE', 'TAMPERED_INSTALL_COOKIE'],
      }),
    }).lean();
    expect(riskDocs.length).toBeGreaterThanOrEqual(1);
    expect(riskDocs[0]!.riskScore).toBe(45);

    const { agent: adminAgent } = await loginAs(
      app,
      'owner@ayodhya.test',
      'AdminPass#2026Strong'
    );
    const overviewRes = await adminAgent.get('/api/admin/overview');
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.metrics.totalVotes).toBe(1);
    expect(overviewRes.body.metrics.approvedInfluencers).toBe(1);
  });

  it('prevents concurrent access-code reuse and locks accounts after repeated failed logins', async () => {
    const app = buildTestApp();
    const { agent: adminAgent, csrf: adminCsrf } = await loginAs(
      app,
      'owner@ayodhya.test',
      'AdminPass#2026Strong'
    );

    const codeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', adminCsrf)
      .send({ label: 'Concurrent Race Entry', expiresInHours: 24 });
    expect(codeRes.status).toBe(201);
    const plainCode = codeRes.body.plainCode as string;

    const agent1 = request.agent(app);
    const agent2 = request.agent(app);
    const [csrf1, csrf2] = await Promise.all([
      getCsrfToken(agent1),
      getCsrfToken(agent2),
    ]);

    await Promise.all([
      agent1
        .post('/api/creators/validate-code')
        .set('X-CSRF-Token', csrf1)
        .send({ accessCode: plainCode })
        .expect(200),
      agent2
        .post('/api/creators/validate-code')
        .set('X-CSRF-Token', csrf2)
        .send({ accessCode: plainCode })
        .expect(200),
    ]);
    await Promise.all([
      agent1
        .post('/api/creators/auth/google')
        .set('X-CSRF-Token', csrf1)
        .send({ idToken: 'token:creator-alpha' })
        .expect(200),
      agent2
        .post('/api/creators/auth/google')
        .set('X-CSRF-Token', csrf2)
        .send({ idToken: 'token:creator-beta' })
        .expect(200),
    ]);

    const [reg1, reg2] = await Promise.all([
      agent1
        .post('/api/creators/register')
        .set('X-CSRF-Token', csrf1)
        .send({
          fullName: 'Race Creator One',
          awardCategory: 'Best Influencer Award',
          profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/a.jpg',
          instagramUrl: 'https://instagram.com/race_one',
          email: 'race1@creator.test',
          phone: '9876500111',
          accessCode: plainCode,
        }),
      agent2
        .post('/api/creators/register')
        .set('X-CSRF-Token', csrf2)
        .send({
          fullName: 'Race Creator Two',
          awardCategory: 'Best Vlogger Award',
          profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/b.jpg',
          instagramUrl: 'https://instagram.com/race_two',
          email: 'race2@creator.test',
          phone: '9876500222',
          accessCode: plainCode,
        }),
    ]);

    const statuses = [reg1.status, reg2.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(await Influencer.countDocuments({})).toBe(1);

    // 5 failed login attempts trigger temporary lockout (423).
    const badAgent = request.agent(app);
    const badCsrf = await getCsrfToken(badAgent);
    for (let i = 0; i < 5; i += 1) {
      const failRes = await badAgent
        .post('/api/auth/staff/login')
        .set('X-CSRF-Token', badCsrf)
        .send({ email: 'owner@ayodhya.test', password: 'WrongPassword!' });
      expect(failRes.status).toBe(401);
    }

    const lockedRes = await badAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', badCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'AdminPass#2026Strong' });
    expect(lockedRes.status).toBe(423);
    expect(lockedRes.body.error.code).toBe('ACCOUNT_LOCKED');
  });
});
