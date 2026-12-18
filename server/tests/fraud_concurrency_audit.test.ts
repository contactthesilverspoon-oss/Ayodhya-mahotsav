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
  vi,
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
import {
  reviewVoteDecision,
  submitVote as rawSubmitVote,
} from '../src/services/vote.service.js';
import { hashPassword, hmacSha256 } from '../src/utils/crypto.js';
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

function buildEnv(mongoUri: string): AppEnv {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '5000',
    CLIENT_ORIGIN: 'https://ayodhya-mahotsav.netlify.app',
    TRUST_PROXY: '1',
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: 'ayodhya_fraud_audit_test',
    STAFF_JWT_SECRET: 'audit-staff-jwt-secret-min-32-chars001',
    VOTER_JWT_SECRET: 'audit-voter-jwt-secret-min-32-chars002',
    COOKIE_SECRET: 'audit-cookie-secret-min-32-chars000003',
    CSRF_SECRET: 'audit-csrf-secret-min-32-chars00000004',
    VOTER_IDENTITY_HMAC_SECRET: 'audit-voter-hmac-min-32-chars000000005',
    ACCESS_CODE_HMAC_SECRET: 'audit-code-hmac-min-32-chars0000000006',
    DEVICE_HMAC_SECRET: 'audit-device-hmac-min-32-chars00000007',
    IP_HASH_SALT: 'audit-ip-salt-min-32-chars000000000008',
    NETLIFY_PROXY_SECRET: 'audit-netlify-proxy-secret-min-32-ch09',
    EVENT_START_ISO: '2026-12-18T00:00:00+05:30',
    EVENT_END_ISO: '2027-01-06T23:59:59+05:30',
    EVENT_TIMEZONE: 'Asia/Kolkata',
    IP_RISK_NORMAL_MAX: '3',
    IP_RISK_SUSPICIOUS_MAX: '7',
    IP_RISK_HIGH_MAX: '15',
    INSTALL_SWITCH_REVIEW_THRESHOLD: '3',
  });
}

async function getCsrf(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf').expect(200);
  return res.body.csrfToken as string;
}

describe('Adversarial Pre-Deployment Security & Concurrency Audit — IP Fraud Control', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;

  const turnstileOk: TurnstileVerifier = { verify: async () => true };
  const googleVerifier: GoogleTokenVerifier = {
    async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
      return {
        sub: idToken,
        email: `${idToken.replace(/[^a-z0-9_-]/gi, '').toLowerCase()}@example.test`,
        name: `Audit Voter ${idToken}`,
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
      dbName: 'ayodhya_fraud_audit_test',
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
    vi.restoreAllMocks();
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

  async function seedActors() {
    const admin = await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Audit Owner',
      passwordHash: await hashPassword('AuditOwnerPass#2026'),
      role: 'admin',
      isActive: true,
      tokenVersion: 1,
    });
    const mediator = await Mediator.create({
      email: 'med@ayodhya.test',
      name: 'Audit Mediator',
      passwordHash: await hashPassword('AuditMedPass#2026'),
      role: 'mediator',
      isActive: true,
      createdByAdminId: admin._id,
    });
    const infA = await Influencer.create({
      fullName: 'Audit Candidate A',
      slug: 'audit-candidate-a',
      awardCategory: 'Best Influencer Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/a.jpg',
      instagramUrl: 'https://www.instagram.com/audit_a',
      email: 'audita@example.test',
      phone: '+919800001001',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      voteCount: 0,
      reviewedById: admin._id,
      reviewedAt: new Date(),
    });
    const infB = await Influencer.create({
      fullName: 'Audit Candidate B',
      slug: 'audit-candidate-b',
      awardCategory: 'Best Vlogger Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/b.jpg',
      instagramUrl: 'https://www.instagram.com/audit_b',
      email: 'auditb@example.test',
      phone: '+919800001002',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      voteCount: 0,
      reviewedById: admin._id,
      reviewedAt: new Date(),
    });
    return { admin, mediator, infA, infB };
  }

  it('Audit 1: handles 45 simultaneous distinct Google accounts from one IP safely with zero drift between votes, voteCount, and leaderboard', async () => {
    const env = buildEnv(mongoUri);
    const { infA } = await seedActors();
    const sharedAttackIp = '203.0.113.200';

    const burst = await Promise.all(
      Array.from({ length: 45 }, (_, idx) =>
        submitVote({
          env,
          voter: {
            sub: `burst-45-sub-${idx + 1}`,
            email: `burst45.${idx + 1}@example.test`,
            name: `Burst Voter ${idx + 1}`,
            emailVerified: true,
          },
          influencerSlug: infA.slug,
          turnstileToken: 'ok',
          // Mix IPv4 and IPv4-mapped IPv6 to verify unified tracking under burst
          remoteIp: idx % 2 === 0 ? sharedAttackIp : `::ffff:${sharedAttackIp}`,
          installContext: {
            installId: `burst45-inst-${idx + 1}`,
            wasMissing: false,
            wasTampered: false,
          },
          turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
        })
      )
    );

    expect(burst).toHaveLength(45);
    expect(await Vote.countDocuments({ deletedAt: null })).toBe(45);
    expect(await VoterIdentity.countDocuments({})).toBe(45);
    expect(await DeviceRiskRecord.countDocuments({})).toBe(45);
    expect(await DeviceRiskRecord.countDocuments({ voterIdentityId: null })).toBe(0);

    const approvedVotes = await Vote.countDocuments({
      deletedAt: null,
      reviewStatus: 'approved',
    });
    const pendingVotes = await Vote.countDocuments({
      deletedAt: null,
      reviewStatus: 'pending_review',
    });
    expect(approvedVotes + pendingVotes).toBe(45);
    expect(approvedVotes).toBeLessThanOrEqual(7);
    expect(pendingVotes).toBeGreaterThanOrEqual(38);

    const freshInf = await Influencer.findById(infA._id).lean();
    expect(freshInf!.voteCount).toBe(approvedVotes);

    const lb = await getAuthoritativeAwardLeaderboard('Best Influencer Award');
    expect(lb.categories[0]!.totalVotes).toBe(approvedVotes);

    // Every pending vote has matching pending_review on its linked DeviceRiskRecord
    const pendingVoteDocs = await Vote.find({
      reviewStatus: 'pending_review',
    })
      .select('deviceRecordId')
      .lean();
    const pendingRiskRecords = await DeviceRiskRecord.countDocuments({
      _id: mongoose.trusted({
        $in: pendingVoteDocs.map((v) => v.deviceRecordId!),
      }),
      reviewStatus: 'pending_review',
    });
    expect(pendingRiskRecords).toBe(pendingVotes);
  }, 30_000);

  it('Audit 2 & 3: enforces strictly one winning state transition on simultaneous approve/reject and approve/approve races, and keeps identity permanence after rejection', async () => {
    const env = buildEnv(mongoUri);
    const { infA, infB } = await seedActors();
    const app = createApp(env, {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    // Trigger 9 votes on same install/IP path so votes #8 and #9 enter pending_review
    const createdVotes = [];
    for (let i = 1; i <= 9; i += 1) {
      createdVotes.push(
        await submitVote({
          env,
          voter: {
            sub: `race-review-sub-${i}`,
            email: `race.review.${i}@example.test`,
            name: `Race Review ${i}`,
            emailVerified: true,
          },
          influencerSlug: infA.slug,
          turnstileToken: 'ok',
          remoteIp: '198.51.100.88',
          installContext: {
            installId: `race-review-inst-${i}`,
            wasMissing: false,
            wasTampered: false,
          },
          turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
        })
      );
    }

    const pendingVote8 = createdVotes[7]!;
    const pendingVote9 = createdVotes[8]!;
    expect(pendingVote8.reviewStatus).toBe('pending_review');
    expect(pendingVote9.reviewStatus).toBe('pending_review');
    expect((await Influencer.findById(infA._id).lean())!.voteCount).toBe(7);

    const adminAgent1 = request.agent(app);
    const csrf1 = await getCsrf(adminAgent1);
    await adminAgent1
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf1)
      .send({ email: 'owner@ayodhya.test', password: 'AuditOwnerPass#2026' })
      .expect(200);

    const adminAgent2 = request.agent(app);
    const csrf2 = await getCsrf(adminAgent2);
    await adminAgent2
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf2)
      .send({ email: 'owner@ayodhya.test', password: 'AuditOwnerPass#2026' })
      .expect(200);

    // 2A: Simultaneous APPROVE vs REJECT race on pendingVote8 -> strictly one 200 and one 409 REVIEW_CONFLICT!
    const [resApprove, resReject] = await Promise.all([
      adminAgent1
        .patch(`/api/admin/votes/${pendingVote8.voteId}/review`)
        .set('X-CSRF-Token', csrf1)
        .send({
          decision: 'approved',
          expectedStatus: 'pending_review',
          reason: 'Approve attempt',
        }),
      adminAgent2
        .patch(`/api/admin/votes/${pendingVote8.voteId}/review`)
        .set('X-CSRF-Token', csrf2)
        .send({
          decision: 'rejected',
          expectedStatus: 'pending_review',
          reason: 'Reject attempt during race',
        }),
    ]);

    expect([resApprove.status, resReject.status].sort()).toEqual([200, 409]);
    const winnerRes = resApprove.status === 200 ? resApprove : resReject;
    const loserRes = resApprove.status === 409 ? resApprove : resReject;
    expect(loserRes.body.error.code).toBe('REVIEW_CONFLICT');

    const vote8After = await Vote.findById(pendingVote8.voteId).lean();
    expect(vote8After!.reviewStatus).toBe(winnerRes.body.vote.reviewStatus);

    const expectedAfterRace1 = winnerRes.body.vote.reviewStatus === 'approved' ? 8 : 7;
    expect((await Influencer.findById(infA._id).lean())!.voteCount).toBe(
      expectedAfterRace1
    );

    const vote8Audits = await AuditLog.find({
      targetType: 'Vote',
      targetId: pendingVote8.voteId,
    }).lean();
    expect(vote8Audits).toHaveLength(1);
    expect(vote8Audits[0]!.action).toBe(
      winnerRes.body.vote.reviewStatus === 'approved'
        ? 'VOTE_REVIEW_APPROVED'
        : 'VOTE_REVIEW_REJECTED'
    );

    // 2B: Simultaneous APPROVE vs APPROVE race WITHOUT explicit expectedStatus -> still strictly one 200 (+1) and one 409!
    const [dupApp1, dupApp2] = await Promise.all([
      adminAgent1
        .patch(`/api/admin/votes/${pendingVote9.voteId}/review`)
        .set('X-CSRF-Token', csrf1)
        .send({ decision: 'approved' }),
      adminAgent2
        .patch(`/api/admin/votes/${pendingVote9.voteId}/review`)
        .set('X-CSRF-Token', csrf2)
        .send({ decision: 'approved' }),
    ]);
    expect([dupApp1.status, dupApp2.status].sort()).toEqual([200, 409]);
    expect((await Influencer.findById(infA._id).lean())!.voteCount).toBe(
      expectedAfterRace1 + 1
    );
    const vote9Audits = await AuditLog.find({
      targetType: 'Vote',
      targetId: pendingVote9.voteId,
    }).lean();
    expect(vote9Audits).toHaveLength(1);

    // Audit 3: Reject vote #9 afterwards and confirm that Google identity CANNOT re-vote on any IP/category
    await adminAgent1
      .patch(`/api/admin/votes/${pendingVote9.voteId}/review`)
      .set('X-CSRF-Token', csrf1)
      .send({ decision: 'rejected', reason: 'Confirmed fake cluster' })
      .expect(200);

    const rejectedVoterAgent = request.agent(app);
    const rvCsrf = await getCsrf(rejectedVoterAgent);
    const rvLogin = await rejectedVoterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', rvCsrf)
      .send({ idToken: 'race-review-sub-9' })
      .expect(200);
    expect(rvLogin.body.voter.hasVoted).toBe(true);
    expect(rvLogin.body.voter.voteReviewStatus).toBe('rejected');

    const rejectedAttemptRes = await rejectedVoterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', rvCsrf)
      .send({ influencerSlug: infB.slug, turnstileToken: 'valid-turnstile' })
      .expect(409);
    expect(rejectedAttemptRes.body.error.code).toBe('ALREADY_VOTED');
  }, 20_000);

  it('Audit 4, 5 & 6: enforces admin RBAC, protects raw IP privacy, rolls back failed reviews cleanly, and reconciles drifted voteCounts', async () => {
    const env = buildEnv(mongoUri);
    const { admin, infA } = await seedActors();
    const app = createApp(env, {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    // Legacy vote inserted directly without reviewStatus/riskLevel/ipHash
    const legacyVid = new mongoose.Types.ObjectId();
    const legacyVoteId = new mongoose.Types.ObjectId();
    await VoterIdentity.create({
      _id: legacyVid,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'audit-legacy-sub'),
      emailHash: hmacSha256(env.voterIdentityHmacSecret, 'auditlegacy@example.test'),
      hasVoted: true,
      votedAt: new Date(),
      voteId: legacyVoteId,
      deviceRiskScore: 0,
    });
    await Vote.collection.insertOne({
      _id: legacyVoteId,
      voterIdentityId: legacyVid,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'audit-legacy-sub'),
      voterName: 'Legacy User',
      voterEmail: 'auditlegacy@example.test',
      influencerId: infA._id,
      influencerNameSnapshot: infA.fullName,
      deviceRecordId: null,
      turnstileVerifiedAt: new Date(),
      votedAt: new Date(),
      deletedAt: null,
    });
    await Influencer.updateOne({ _id: infA._id }, { $set: { voteCount: 1 } });

    // Trigger one high-risk vote via multi-account install switching (3rd account on same install ID)
    const rawSecretIp = '198.51.100.222';
    for (let i = 1; i <= 3; i += 1) {
      await submitVote({
        env,
        voter: {
          sub: `audit-install-sub-${i}`,
          email: `inst${i}@example.test`,
          name: `Inst ${i}`,
          emailVerified: true,
        },
        influencerSlug: infA.slug,
        turnstileToken: 'ok',
        remoteIp: rawSecretIp,
        installContext: {
          installId: 'audit-shared-install',
          wasMissing: false,
          wasTampered: false,
        },
        turnstileVerifier: turnstileOk,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
      });
    }
    const pendingSwitchVote = await Vote.findOne({ reviewStatus: 'pending_review' }).lean();
    expect(pendingSwitchVote).not.toBeNull();
    // 1 legacy + 2 counted switch = 3 approved, 1 pending_review
    expect((await Influencer.findById(infA._id).lean())!.voteCount).toBe(3);

    // Audit 5: RBAC check — mediator & anonymous blocked from review/reconcile/risk endpoints
    await request(app).get('/api/admin/votes').expect(401);
    const medAgent = request.agent(app);
    const medCsrf = await getCsrf(medAgent);
    await medAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', medCsrf)
      .send({ email: 'med@ayodhya.test', password: 'AuditMedPass#2026' })
      .expect(200);
    await medAgent.get('/api/admin/votes').expect(403);
    await medAgent
      .patch(`/api/admin/votes/${pendingSwitchVote!._id.toString()}/review`)
      .set('X-CSRF-Token', medCsrf)
      .send({ decision: 'approved' })
      .expect(403);
    await medAgent
      .post('/api/admin/votes/reconcile')
      .set('X-CSRF-Token', medCsrf)
      .send({ dryRun: false })
      .expect(403);

    // Audit 5: Ensure raw IP never leaks in API responses or DB telemetry
    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'AuditOwnerPass#2026' })
      .expect(200);

    const votesResp = await adminAgent.get('/api/admin/votes').expect(200);
    const riskResp = await adminAgent.get('/api/admin/device-risks').expect(200);
    const logsResp = await adminAgent.get('/api/admin/audit-logs').expect(200);
    const serializedAll = JSON.stringify({
      votes: votesResp.body,
      risks: riskResp.body,
      logs: logsResp.body,
    });
    expect(serializedAll).not.toContain(rawSecretIp);

    // Audit 6A: Simulated mid-transaction failure during review leaves Vote, DeviceRiskRecord & voteCount completely unchanged
    const spyUpdate = vi
      .spyOn(Influencer, 'findOneAndUpdate')
      .mockImplementationOnce(() => {
        throw new Error('Simulated DB mid-transaction write failure');
      });

    await expect(
      reviewVoteDecision({
        voteId: pendingSwitchVote!._id.toString(),
        decision: 'approved',
        expectedStatus: 'pending_review',
        adminId: admin._id.toString(),
        ipHash: null,
      })
    ).rejects.toThrow('Simulated DB mid-transaction write failure');
    spyUpdate.mockRestore();

    const voteAfterFail = await Vote.findById(pendingSwitchVote!._id).lean();
    const riskAfterFail = await DeviceRiskRecord.findById(
      pendingSwitchVote!.deviceRecordId
    ).lean();
    expect(voteAfterFail!.reviewStatus).toBe('pending_review');
    expect(riskAfterFail!.reviewStatus).toBe('pending_review');
    expect((await Influencer.findById(infA._id).lean())!.voteCount).toBe(3);

    // Audit 6B: Reconciliation repairs artificial drift cleanly and preserves legacy + active votes
    await Influencer.updateOne({ _id: infA._id }, { $set: { voteCount: 999 } });
    const dryRec = await adminAgent
      .post('/api/admin/votes/reconcile')
      .set('X-CSRF-Token', adminCsrf)
      .send({ dryRun: true })
      .expect(200);
    expect(dryRec.body.reconciliation.mismatchedCount).toBe(1);
    expect(dryRec.body.reconciliation.updatedCount).toBe(0);
    expect((await Influencer.findById(infA._id).lean())!.voteCount).toBe(999);

    const execRec = await adminAgent
      .post('/api/admin/votes/reconcile')
      .set('X-CSRF-Token', adminCsrf)
      .send({ dryRun: false })
      .expect(200);
    expect(execRec.body.reconciliation.mismatchedCount).toBe(1);
    expect(execRec.body.reconciliation.updatedCount).toBe(1);
    expect((await Influencer.findById(infA._id).lean())!.voteCount).toBe(3);

    const recAudit = await AuditLog.findOne({ action: 'VOTE_COUNTS_RECONCILED' }).lean();
    expect(recAudit).not.toBeNull();
  });
});
