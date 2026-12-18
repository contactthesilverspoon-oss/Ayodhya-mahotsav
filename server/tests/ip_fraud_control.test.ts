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
import { getAuthoritativeAwardLeaderboard } from '../src/services/leaderboard.service.js';
import type {
  GoogleTokenVerifier,
  VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import type { TurnstileVerifier } from '../src/services/turnstile.service.js';
import { submitVote as rawSubmitVote } from '../src/services/vote.service.js';
import { hashPassword, hmacSha256, normalizeIpAddress } from '../src/utils/crypto.js';
import { seedVoterProfileForTest } from './helpers/voterProfileTestHelper.js';

async function submitVote(params: Parameters<typeof rawSubmitVote>[0]) {
  await seedVoterProfileForTest({
    env: params.env,
    sub: params.voter.sub,
    fullName: params.voter.name,
    email: params.voter.email,
  });
  return rawSubmitVote(params);
}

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
    MONGODB_DB_NAME: 'ayodhya_ip_fraud_test',
    STAFF_JWT_SECRET: 'fraud-staff-jwt-secret-min-32-chars001',
    VOTER_JWT_SECRET: 'fraud-voter-jwt-secret-min-32-chars002',
    COOKIE_SECRET: 'fraud-cookie-secret-min-32-chars000003',
    CSRF_SECRET: 'fraud-csrf-secret-min-32-chars00000004',
    VOTER_IDENTITY_HMAC_SECRET: 'fraud-voter-hmac-min-32-chars000000005',
    ACCESS_CODE_HMAC_SECRET: 'fraud-code-hmac-min-32-chars0000000006',
    DEVICE_HMAC_SECRET: 'fraud-device-hmac-min-32-chars00000007',
    IP_HASH_SALT: 'fraud-ip-salt-min-32-chars000000000008',
    NETLIFY_PROXY_SECRET: 'fraud-netlify-proxy-secret-min-32-ch09',
    EVENT_START_ISO: '2026-12-18T00:00:00+05:30',
    EVENT_END_ISO: '2027-01-06T23:59:59+05:30',
    EVENT_TIMEZONE: 'Asia/Kolkata',
    IP_RISK_NORMAL_MAX: '3',
    IP_RISK_SUSPICIOUS_MAX: '7',
    IP_RISK_HIGH_MAX: '15',
    INSTALL_SWITCH_REVIEW_THRESHOLD: '3',
    ...overrides,
  });
}

async function getCsrf(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf').expect(200);
  return res.body.csrfToken as string;
}

describe('Smart Zero-Cost IP & Installation Voting Fraud Control', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;

  const turnstileOk: TurnstileVerifier = { verify: async () => true };
  const dynamicGoogleVerifier: GoogleTokenVerifier = {
    async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
      const slugSafe = idToken.replace(/[^a-z0-9_-]/gi, '').toLowerCase();
      return {
        sub: idToken.startsWith('google-sub-') ? idToken : `sub-${slugSafe}`,
        email: `${slugSafe}@example.test`,
        name: `Voter ${slugSafe}`,
        emailVerified: true,
      };
    },
  };

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();
    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_ip_fraud_test',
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
    await replSet.stop();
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

  async function seedAdminAndParticipant() {
    const admin = await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Owner',
      passwordHash: await hashPassword('OwnerFraudPass#2026'),
      role: 'admin',
      isActive: true,
      tokenVersion: 1,
    });

    const participantA = await Influencer.create({
      fullName: 'Participant Alpha',
      slug: 'participant-alpha-001',
      awardCategory: 'Best Influencer Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/alpha.jpg',
      instagramUrl: 'https://www.instagram.com/participant_alpha',
      email: 'alpha@creator.test',
      phone: '+919800000001',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      voteCount: 0,
      reviewedById: admin._id,
      reviewedAt: new Date(),
    });

    const participantB = await Influencer.create({
      fullName: 'Participant Beta',
      slug: 'participant-beta-002',
      awardCategory: 'Best Vlogger Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/beta.jpg',
      instagramUrl: 'https://www.instagram.com/participant_beta',
      email: 'beta@creator.test',
      phone: '+919800000002',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      voteCount: 0,
      reviewedById: admin._id,
      reviewedAt: new Date(),
    });

    return { admin, participantA, participantB };
  }

  function makeVoter(i: number): VerifiedGoogleIdentity {
    return {
      sub: `google-sub-ip-${i}`,
      email: `voter.${i}@example.test`,
      name: `Voter ${i}`,
      emailVerified: true,
    };
  }

  it('normalizes IPv4, IPv4-mapped IPv6, and IPv6 addresses consistently', () => {
    expect(normalizeIpAddress('203.0.113.10')).toBe('203.0.113.10');
    expect(normalizeIpAddress('::ffff:203.0.113.10')).toBe('203.0.113.10');
    expect(normalizeIpAddress('[::ffff:203.0.113.10]:443')).toBe('203.0.113.10');
    expect(normalizeIpAddress('2001:0DB8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::1');
    expect(normalizeIpAddress('2001:db8::1%eth0')).toBe('2001:db8::1');
  });

  it('allows 1-3 distinct accounts from one IP as normal and counts all 3 immediately', async () => {
    const env = buildEnv(mongoUri);
    const { participantA } = await seedAdminAndParticipant();

    const ips = ['203.0.113.10', '::ffff:203.0.113.10', '203.0.113.10:52310'];
    for (let i = 1; i <= 3; i += 1) {
      const res = await submitVote({
        env,
        voter: makeVoter(i),
        influencerSlug: participantA.slug,
        turnstileToken: 'ok',
        remoteIp: ips[i - 1]!,
        installContext: { installId: `inst-norm-${i}`, wasMissing: false, wasTampered: false },
        turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      });
      expect(res.riskLevel).toBe('normal');
      expect(res.reviewStatus).toBe('approved');
    }

    const freshInf = await Influencer.findById(participantA._id).lean();
    expect(freshInf!.voteCount).toBe(3);

    const lb = await getAuthoritativeAwardLeaderboard('Best Influencer Award');
    expect(lb.categories[0]!.totalVotes).toBe(3);
  });

  it('marks 4th-7th accounts on shared IP with distinct devices as suspicious monitoring without rejecting genuine shared-IP voters', async () => {
    const env = buildEnv(mongoUri);
    const { participantA } = await seedAdminAndParticipant();

    const results = [];
    for (let i = 1; i <= 5; i += 1) {
      const res = await submitVote({
        env,
        voter: makeVoter(i),
        influencerSlug: participantA.slug,
        turnstileToken: 'ok',
        remoteIp: '2001:0DB8:0000:0000::0001',
        installContext: { installId: `inst-shared-wifi-${i}`, wasMissing: false, wasTampered: false },
        turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      });
      results.push(res);
    }

    expect(results[2]!.riskLevel).toBe('normal');
    expect(results[3]!.riskLevel).toBe('suspicious');
    expect(results[3]!.reviewStatus).toBe('approved');
    expect(results[4]!.riskLevel).toBe('suspicious');
    expect(results[4]!.reviewStatus).toBe('approved');

    const vote4 = await Vote.findById(results[3]!.voteId).lean();
    expect(vote4!.ipDistinctAccounts24h).toBe(4);
    expect(vote4!.riskSignals).toContain('IP_SUSPICIOUS_ACCOUNT_CLUSTER');

    const riskAudit = await AuditLog.findOne({ action: 'SUSPICIOUS_VOTE_RISK' }).lean();
    expect(riskAudit).not.toBeNull();

    // Genuine shared-IP voters (5 distinct browsers on shared IPv6) all succeed without blocking
    expect(await Influencer.findById(participantA._id).lean()).toMatchObject({ voteCount: 5 });
  });

  it('holds 8th-15th (high_risk) and 16th+ (critical) accounts from one IP in pending_review, excludes them from leaderboard, and updates leaderboard only upon admin approval', async () => {
    const env = buildEnv(mongoUri);
    const { participantA, participantB } = await seedAdminAndParticipant();
    const app = createApp(env, {
      googleTokenVerifier: dynamicGoogleVerifier,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const castVotes = [];
    for (let i = 1; i <= 10; i += 1) {
      const res = await submitVote({
        env,
        voter: makeVoter(i),
        influencerSlug: participantA.slug,
        turnstileToken: 'ok',
        remoteIp: '198.51.100.77',
        installContext: { installId: `inst-ten-${i}`, wasMissing: false, wasTampered: false },
        turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      });
      castVotes.push(res);
    }

    // Votes 1..7 approved, Votes 8..10 high_risk & pending_review
    for (let i = 0; i < 7; i += 1) {
      expect(castVotes[i]!.reviewStatus).toBe('approved');
    }
    for (let i = 7; i < 10; i += 1) {
      expect(castVotes[i]!.riskLevel).toBe('high_risk');
      expect(castVotes[i]!.reviewStatus).toBe('pending_review');
    }

    // Votes 11..16 hit critical review threshold (>15)
    for (let i = 11; i <= 16; i += 1) {
      const res = await submitVote({
        env,
        voter: makeVoter(i),
        influencerSlug: participantA.slug,
        turnstileToken: 'ok',
        remoteIp: '198.51.100.77',
        installContext: { installId: `inst-ten-${i}`, wasMissing: false, wasTampered: false },
        turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      });
      if (i === 16) {
        expect(res.riskLevel).toBe('critical');
        expect(res.reviewStatus).toBe('pending_review');
      }
    }

    // Official leaderboard and Influencer.voteCount exclude all pending_review votes (only 7 counted)
    expect((await Influencer.findById(participantA._id).lean())!.voteCount).toBe(7);
    const lbBefore = await getAuthoritativeAwardLeaderboard('Best Influencer Award');
    expect(lbBefore.categories[0]!.totalVotes).toBe(7);

    // Pending-review voter (voter #8) cannot submit a second vote on another IP or participant
    await expect(
      submitVote({
        env,
        voter: makeVoter(8),
        influencerSlug: participantB.slug,
        turnstileToken: 'ok',
        remoteIp: '203.0.113.222',
        installContext: { installId: 'inst-other-device', wasMissing: false, wasTampered: false },
        turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ALREADY_VOTED' });

    // Pending-review voter /auth/google/verify and /auth/voter/me communicate voteReviewStatus = pending_review
    const voter8Agent = request.agent(app);
    const v8Csrf = await getCsrf(voter8Agent);
    const v8Verify = await voter8Agent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', v8Csrf)
      .send({ idToken: 'google-sub-ip-8' })
      .expect(200);
    expect(v8Verify.body.voter.hasVoted).toBe(true);
    expect(v8Verify.body.voter.voteReviewStatus).toBe('pending_review');

    const v8Me = await voter8Agent.get('/api/auth/voter/me').expect(200);
    expect(v8Me.body.voter.hasVoted).toBe(true);
    expect(v8Me.body.voter.voteReviewStatus).toBe('pending_review');

    // Admin filters (Normal, Suspicious, High Risk, Pending Review, Reviewed) + RBAC check
    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerFraudPass#2026' })
      .expect(200);

    const med = await Mediator.create({
      email: 'med@ayodhya.test',
      name: 'Mediator',
      passwordHash: await hashPassword('MediatorPass#2026'),
      role: 'mediator',
      isActive: true,
      createdByAdminId: new mongoose.Types.ObjectId(),
    });
    const medAgent = request.agent(app);
    const medCsrf = await getCsrf(medAgent);
    await medAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', medCsrf)
      .send({ email: med.email, password: 'MediatorPass#2026' })
      .expect(200);

    // Non-admin blocked from vote/risk review controls
    await medAgent.get('/api/admin/votes').expect(403);
    await medAgent.get('/api/admin/device-risks').expect(403);
    await medAgent
      .patch(`/api/admin/votes/${castVotes[7]!.voteId}/review`)
      .set('X-CSRF-Token', medCsrf)
      .send({ decision: 'approved' })
      .expect(403);

    const pendingVotesRes = await adminAgent
      .get('/api/admin/votes?reviewStatus=pending_review')
      .expect(200);
    expect(pendingVotesRes.body.items).toHaveLength(9);

    const highRiskVotesRes = await adminAgent
      .get('/api/admin/votes?riskLevel=high_risk,critical')
      .expect(200);
    expect(highRiskVotesRes.body.items).toHaveLength(9);

    const suspiciousVotesRes = await adminAgent
      .get('/api/admin/votes?riskLevel=suspicious')
      .expect(200);
    expect(suspiciousVotesRes.body.items).toHaveLength(4); // accounts 4..7

    const normalVotesRes = await adminAgent
      .get('/api/admin/votes?riskLevel=normal')
      .expect(200);
    expect(normalVotesRes.body.items).toHaveLength(3); // accounts 1..3

    // Approve vote #8 -> leaderboard updates from 7 to 8 immediately
    const approveRes = await adminAgent
      .patch(`/api/admin/votes/${castVotes[7]!.voteId}/review`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ decision: 'approved', reason: 'Verified hostel resident' })
      .expect(200);
    expect(approveRes.body.vote.reviewStatus).toBe('approved');
    expect(approveRes.body.vote.influencerVoteCount).toBe(8);

    // Reject vote #9 without reason -> 400; with reason -> rejected and excluded from leaderboard
    await adminAgent
      .patch(`/api/admin/votes/${castVotes[8]!.voteId}/review`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ decision: 'rejected', reason: ' ' })
      .expect(400);

    const rejectRes = await adminAgent
      .patch(`/api/admin/votes/${castVotes[8]!.voteId}/review`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ decision: 'rejected', reason: 'Confirmed coordinated multi-account farm' })
      .expect(200);
    expect(rejectRes.body.vote.reviewStatus).toBe('rejected');
    expect(rejectRes.body.vote.influencerVoteCount).toBe(8);

    const reviewedRes = await adminAgent
      .get('/api/admin/votes?reviewStatus=reviewed')
      .expect(200);
    expect(reviewedRes.body.items).toHaveLength(2);

    const lbAfter = await getAuthoritativeAwardLeaderboard('Best Influencer Award');
    expect(lbAfter.categories[0]!.totalVotes).toBe(8);

    // Audit log recorded review decisions
    const reviewLogs = await AuditLog.find({
      action: mongoose.trusted({ $in: ['VOTE_REVIEW_APPROVED', 'VOTE_REVIEW_REJECTED'] }),
    }).lean();
    expect(reviewLogs).toHaveLength(2);
  }, 20_000);

  it('flags multiple Google accounts sharing one am_install_id and holds repeated account switching for review', async () => {
    const env = buildEnv(mongoUri);
    const { participantA } = await seedAdminAndParticipant();

    const sharedInstall = {
      installId: 'shared-browser-cookie-001',
      wasMissing: false,
      wasTampered: false,
    };

    // Each voter comes from a DIFFERENT carrier IP, but reuses exact same browser am_install_id
    const v1 = await submitVote({
      env,
      voter: makeVoter(1),
      influencerSlug: participantA.slug,
      turnstileToken: 'ok',
      remoteIp: '198.51.100.1',
      installContext: sharedInstall,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
    expect(v1.riskLevel).toBe('normal');
    expect(v1.reviewStatus).toBe('approved');

    const v2 = await submitVote({
      env,
      voter: makeVoter(2),
      influencerSlug: participantA.slug,
      turnstileToken: 'ok',
      remoteIp: '198.51.100.2',
      installContext: sharedInstall,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
    expect(v2.riskLevel).toBe('suspicious');
    const doc2 = await Vote.findById(v2.voteId).lean();
    expect(doc2!.installDistinctAccounts24h).toBe(2);
    expect(doc2!.riskSignals).toContain('REPEATED_INSTALL_ID');

    const v3 = await submitVote({
      env,
      voter: makeVoter(3),
      influencerSlug: participantA.slug,
      turnstileToken: 'ok',
      remoteIp: '198.51.100.3',
      installContext: sharedInstall,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
    expect(v3.riskLevel).toBe('high_risk');
    expect(v3.reviewStatus).toBe('pending_review');
    const doc3 = await Vote.findById(v3.voteId).lean();
    expect(doc3!.installDistinctAccounts24h).toBe(3);
    expect(doc3!.riskSignals).toContain('REPEATED_ACCOUNT_SWITCHING');

    // Only votes 1 and 2 counted; 3rd account-switch vote is held pending_review
    expect((await Influencer.findById(participantA._id).lean())!.voteCount).toBe(2);
  });

  it('blocks the same Google account from voting across different IPs and prevents duplicate concurrent submissions', async () => {
    const env = buildEnv(mongoUri);
    const { participantA, participantB } = await seedAdminAndParticipant();

    const alice = makeVoter(99);
    await submitVote({
      env,
      voter: alice,
      influencerSlug: participantA.slug,
      turnstileToken: 'ok',
      remoteIp: '198.51.100.11',
      installContext: { installId: 'alice-phone', wasMissing: false, wasTampered: false },
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    // Different IP & different device, same Google sub -> strictly blocked 409 ALREADY_VOTED
    await expect(
      submitVote({
        env,
        voter: alice,
        influencerSlug: participantB.slug,
        turnstileToken: 'ok',
        remoteIp: '203.0.113.88',
        installContext: { installId: 'alice-laptop', wasMissing: false, wasTampered: false },
        turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ALREADY_VOTED' });

    // 10 simultaneous submissions from 10 DIFFERENT Google accounts on SAME IP cannot bypass high-risk review
    const concurrentBurst = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        submitVote({
          env,
          voter: makeVoter(200 + idx),
          influencerSlug: participantB.slug,
          turnstileToken: 'ok',
          remoteIp: '203.0.113.250',
          installContext: {
            installId: `burst-inst-${idx}`,
            wasMissing: false,
            wasTampered: false,
          },
          turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
        })
      )
    );

    const countedInBurst = concurrentBurst.filter(
      (r) => r.reviewStatus === 'approved'
    ).length;
    const pendingInBurst = concurrentBurst.filter(
      (r) => r.reviewStatus === 'pending_review'
    ).length;
    expect(countedInBurst + pendingInBurst).toBe(10);
    // At most 7 could ever count without review under 1-7 threshold; 8th+ must be held pending_review
    expect(countedInBurst).toBeLessThanOrEqual(7);
    expect(pendingInBurst).toBeGreaterThanOrEqual(3);

    const freshBeta = await Influencer.findById(participantB._id).lean();
    expect(freshBeta!.voteCount).toBe(countedInBurst);
    const lbBeta = await getAuthoritativeAwardLeaderboard('Best Vlogger Award');
    expect(lbBeta.categories[0]!.totalVotes).toBe(countedInBurst);
  }, 20_000);

  it('ignores spoofed X-Forwarded-For and unsigned Netlify headers so IP fraud tracking cannot be bypassed', async () => {
    const env = buildEnv(mongoUri);
    const { participantA } = await seedAdminAndParticipant();
    const app = createApp(env, {
      googleTokenVerifier: dynamicGoogleVerifier,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const forgedJwt = jwt.sign(
      { iss: 'netlify', site_url: 'https://ayodhya-mahotsav.netlify.app' },
      'wrong-forged-secret-0000000000000000',
      { algorithm: 'HS256', expiresIn: '2m' }
    );

    // 9 voters spoof random X-Forwarded-For + invalid x-nf-sign while actually hitting from localhost
    const voteResponses = [];
    for (let i = 1; i <= 9; i += 1) {
      const voterAgent = request.agent(app);
      const csrf = await getCsrf(voterAgent);
      await voterAgent
        .post('/api/auth/google/verify')
        .set('X-CSRF-Token', csrf)
        .set('X-Forwarded-For', `198.51.100.${i}, 127.0.0.1`)
        .set('X-Nf-Sign', forgedJwt)
        .set('X-Nf-Client-Connection-Ip', `203.0.113.${i}`)
        .send({ idToken: `spoof-voter-${i}` })
        .expect(200);

      await voterAgent
        .post('/api/voter/profile')
        .set('X-CSRF-Token', csrf)
        .set('X-Forwarded-For', `198.51.100.${i}, 127.0.0.1`)
        .set('X-Nf-Sign', forgedJwt)
        .set('X-Nf-Client-Connection-Ip', `203.0.113.${i}`)
        .send({
          fullName: `Spoof Voter ${i}`,
          age: 24 + i,
          residentialAddress: `${i} Spoof Guard Lane, Ayodhya, UP 224001`,
          phone: `+91987654390${i}`,
        })
        .expect(201);

      const vRes = await voterAgent
        .post('/api/votes')
        .set('X-CSRF-Token', csrf)
        .set('X-Forwarded-For', `198.51.100.${i}, 127.0.0.1`)
        .set('X-Nf-Sign', forgedJwt)
        .set('X-Nf-Client-Connection-Ip', `203.0.113.${i}`)
        .send({
          influencerSlug: participantA.slug,
          turnstileToken: 'valid-turnstile',
        })
        .expect(201);
      voteResponses.push(vRes.body.vote);
    }

    // Spoofed headers did not bypass real connection IP -> accounts 8 & 9 tripped high_risk pending_review!
    expect(voteResponses[7].riskLevel).toBe('high_risk');
    expect(voteResponses[7].reviewStatus).toBe('pending_review');
    expect(voteResponses[8].riskLevel).toBe('high_risk');
    expect(voteResponses[8].reviewStatus).toBe('pending_review');
    expect((await Influencer.findById(participantA._id).lean())!.voteCount).toBe(7);

    // Verify all votes share the exact HMAC of trusted normalized IP (never spoofed IPs)
    const distinctIpHashes = await Vote.distinct('ipHash', { deletedAt: null });
    expect(distinctIpHashes).toHaveLength(1);
    expect(distinctIpHashes[0]).toBe(hmacSha256(env.ipHashSalt, '127.0.0.1'));
  });

  it('tracks rolling 24h AND event-lifetime windows and preserves backward compatibility with legacy Vote docs lacking reviewStatus', async () => {
    const env = buildEnv(mongoUri);
    const { participantA } = await seedAdminAndParticipant();

    // Seed a pre-existing legacy vote document (no reviewStatus, no riskLevel, no ipHash)
    const legacyVoterId = new mongoose.Types.ObjectId();
    const legacyVoteId = new mongoose.Types.ObjectId();
    await VoterIdentity.create({
      _id: legacyVoterId,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'legacy-sub-no-fields'),
      emailHash: hmacSha256(env.voterIdentityHmacSecret, 'legacy@example.test'),
      hasVoted: true,
      votedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
      voteId: legacyVoteId,
      deviceRiskScore: 0,
    });
    await Vote.collection.insertOne({
      _id: legacyVoteId,
      voterIdentityId: legacyVoterId,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'legacy-sub-no-fields'),
      voterName: 'Legacy Official Voter',
      voterEmail: 'legacy@example.test',
      influencerId: participantA._id,
      influencerNameSnapshot: participantA.fullName,
      deviceRecordId: null,
      turnstileVerifiedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
      votedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
      deletedAt: null,
    });

    // Leaderboard counts the legacy vote cleanly
    const lbLegacy = await getAuthoritativeAwardLeaderboard('Best Influencer Award');
    expect(lbLegacy.categories[0]!.totalVotes).toBe(1);

    // Seed 8 votes from the same IP stamped 48 hours ago (outside 24h window, inside event lifetime)
    const targetIp = '198.51.100.155';
    const targetIpHash = hmacSha256(env.ipHashSalt, targetIp);
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    for (let i = 1; i <= 8; i += 1) {
      const vid = new mongoose.Types.ObjectId();
      const voteObjId = new mongoose.Types.ObjectId();
      const subHash = hmacSha256(env.voterIdentityHmacSecret, `old-sub-${i}`);
      await VoterIdentity.create({
        _id: vid,
        googleSubHash: subHash,
        emailHash: subHash,
        hasVoted: true,
        votedAt: oldTime,
        voteId: voteObjId,
        deviceRiskScore: 0,
      });
      await Vote.create({
        _id: voteObjId,
        voterIdentityId: vid,
        googleSubHash: subHash,
        voterName: `Old Voter ${i}`,
        voterEmail: `old${i}@example.test`,
        influencerId: participantA._id,
        influencerNameSnapshot: participantA.fullName,
        ipHash: targetIpHash,
        installIdHash: hmacSha256(env.deviceHmacSecret, `old-inst-${i}`),
        votedAt: oldTime,
        turnstileVerifiedAt: oldTime,
        reviewStatus: 'approved',
      });
    }

    // New voter on that IP today: 24h distinct = 1, lifetime distinct = 9 (>7) -> lifetime monitor flag!
    const freshVote = await submitVote({
      env,
      voter: makeVoter(500),
      influencerSlug: participantA.slug,
      turnstileToken: 'ok',
      remoteIp: targetIp,
      installContext: { installId: 'new-inst-today', wasMissing: false, wasTampered: false },
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
    const savedFresh = await Vote.findById(freshVote.voteId).lean();
    expect(savedFresh!.ipDistinctAccounts24h).toBe(1);
    expect(savedFresh!.ipDistinctAccountsLifetime).toBe(9);
    expect(savedFresh!.riskSignals).toContain('IP_LIFETIME_HIGH_DISTINCT_ACCOUNTS');
    expect(savedFresh!.riskLevel).toBe('suspicious');
  });
});
