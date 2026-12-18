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
  AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
} from '../src/constants/awards.js';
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
import { migrateParticipantAwardCategories } from '../src/services/categoryMigration.service.js';
import type {
  GoogleTokenVerifier,
  VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import { hashPassword } from '../src/utils/crypto.js';

function buildTestEnv(mongoUri: string): AppEnv {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '5000',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: 'ayodhya_mahotsav_awards_test',
    STAFF_JWT_SECRET: 'awards-staff-jwt-min-32-chars-secret-01',
    VOTER_JWT_SECRET: 'awards-voter-jwt-min-32-chars-secret-02',
    COOKIE_SECRET: 'awards-cookie-min-32-chars-secret-00003',
    CSRF_SECRET: 'awards-csrf-min-32-chars-secret-0000004',
    VOTER_IDENTITY_HMAC_SECRET: 'awards-voter-hmac-min-32-chars-00000005',
    ACCESS_CODE_HMAC_SECRET: 'awards-code-hmac-min-32-chars-000000006',
    DEVICE_HMAC_SECRET: 'awards-device-hmac-min-32-chars-0000007',
    IP_HASH_SALT: 'awards-ip-salt-min-32-chars-00000000008',
    EVENT_START_ISO: '2026-12-18T00:00:00+05:30',
    EVENT_END_ISO: '2027-01-06T23:59:59+05:30',
    EVENT_TIMEZONE: 'Asia/Kolkata',
  });
}

async function getCsrf(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf').expect(200);
  return res.body.csrfToken as string;
}

describe('Award Categories, Admin Review, Audit Trail, Leaderboard & Migration', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();

    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_mahotsav_awards_test',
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

  function createTestApp() {
    const env = buildTestEnv(mongoUri);
    const googleVerifier: GoogleTokenVerifier = {
      async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
        return {
          sub: `sub:${idToken}`,
          email: `${idToken.replace(/[^a-z0-9]/gi, '')}@voter.test`,
          name: `Voter ${idToken}`,
          emailVerified: true,
        };
      },
    };
    return createApp(env, {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: { verify: async (tok) => tok === 'valid-turnstile' },
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });
  }

  async function seedAdminAndLogin(app: ReturnType<typeof createApp>) {
    const passwordHash = await hashPassword('OwnerPass#2026Strong');
    await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Mahotsav Owner',
      passwordHash,
      role: 'admin',
      isActive: true,
    });
    const agent = request.agent(app);
    const csrf = await getCsrf(agent);
    await agent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerPass#2026Strong' })
      .expect(200);
    return { agent, csrf };
  }

  async function issueCode(
    agent: ReturnType<typeof request.agent>,
    csrf: string,
    label: string
  ) {
    const res = await agent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', csrf)
      .send({ label, expiresInHours: 48 })
      .expect(201);
    return res.body.plainCode as string;
  }

  async function authenticateCreatorSession(
    agent: ReturnType<typeof request.agent>,
    csrf: string,
    accessCode: string,
    tokenId: string
  ) {
    await agent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', csrf)
      .send({ accessCode })
      .expect(200);
    await agent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', csrf)
      .send({ idToken: tokenId })
      .expect(200);
  }

  it('requires one of the 3 exact canonical award categories on registration and rejects missing or removed labels', async () => {
    const app = createTestApp();
    const { agent: adminAgent, csrf: adminCsrf } = await seedAdminAndLogin(app);

    const code1 = await issueCode(adminAgent, adminCsrf, 'Invalid Cat Test');
    const code2 = await issueCode(adminAgent, adminCsrf, 'Valid Cat Test');

    const regAgent = request.agent(app);
    const regCsrf = await getCsrf(regAgent);

    await authenticateCreatorSession(regAgent, regCsrf, code1, 'cat-creator-0');

    // 1. Missing category -> 400 without consuming access code
    await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: code1,
        fullName: 'Missing Cat Creator',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/a.jpg',
        instagramUrl: 'https://instagram.com/missing_cat',
        email: 'missingcat@example.test',
        phone: '+919876500001',
      })
      .expect(400);

    // 2. Old removed category labels & 'Unassigned' must be rejected -> 400
    for (const forbidden of [
      'Influencer Award',
      'Best Content Creation Award',
      'Unassigned',
      '',
    ]) {
      await regAgent
        .post('/api/creators/register')
        .set('X-CSRF-Token', regCsrf)
        .send({
          accessCode: code1,
          fullName: 'Old Label Creator',
          awardCategory: forbidden,
          profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/a.jpg',
          instagramUrl: 'https://instagram.com/old_label',
          email: 'oldlabel@example.test',
          phone: '+919876500002',
        })
        .expect(400);
    }

    // Code1 should still be untouched/valid because all invalid requests failed schema validation
    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: code1 })
      .expect(200);

    // 3. Valid canonical categories succeed
    for (const [idx, category] of AWARD_CATEGORIES.entries()) {
      const code = idx === 0 ? code1 : idx === 1 ? code2 : await issueCode(adminAgent, adminCsrf, `Cat ${idx}`);
      await authenticateCreatorSession(
        regAgent,
        regCsrf,
        code,
        `cat-creator-${idx + 1}`
      );
      const regRes = await regAgent
        .post('/api/creators/register')
        .set('X-CSRF-Token', regCsrf)
        .send({
          accessCode: code,
          fullName: `Creator ${idx + 1}`,
          awardCategory: category,
          profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/ok.jpg',
          instagramUrl: `https://instagram.com/creator_${idx + 1}`,
          email: `creator${idx + 1}@example.test`,
          phone: `+91987650010${idx}`,
        })
        .expect(201);

      expect(regRes.body.registration.awardCategory).toBe(category);
    }
  });

  it('displays pending category, permits admin category edits pre/post approval with audit logs, blocks mediator/voter edits, and uses MongoDB category exclusively for leaderboard across global 1-vote rule', async () => {
    const app = createTestApp();
    const { agent: adminAgent, csrf: adminCsrf } = await seedAdminAndLogin(app);

    // Create an active mediator to verify RBAC enforcement on category edits
    const medRes = await adminAgent
      .post('/api/admin/mediators')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        name: 'Mediator One',
        email: 'med@ayodhya.test',
        password: 'MediatorPass#2026Strong',
      })
      .expect(201);
    expect(medRes.body.ok).toBe(true);

    const medAgent = request.agent(app);
    const medCsrf = await getCsrf(medAgent);
    await medAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', medCsrf)
      .send({ email: 'med@ayodhya.test', password: 'MediatorPass#2026Strong' })
      .expect(200);

    const codeA = await issueCode(medAgent, medCsrf, 'Creator Alpha Invite');
    const codeB = await issueCode(medAgent, medCsrf, 'Creator Beta Invite');

    const regAgent = request.agent(app);
    const regCsrf = await getCsrf(regAgent);

    await authenticateCreatorSession(regAgent, regCsrf, codeA, 'cat-creator-a');
    const regA = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: codeA,
        fullName: 'Asha Tiwari',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/asha.jpg',
        instagramUrl: 'https://instagram.com/asha_tiwari',
        email: 'asha@example.test',
        phone: '+919876511111',
      })
      .expect(201);
    const idA = regA.body.registration.id as string;

    await authenticateCreatorSession(regAgent, regCsrf, codeB, 'cat-creator-b');
    const regB = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: codeB,
        fullName: 'Vikram Patel',
        awardCategory: 'Best Content Creator Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/vikram.jpg',
        instagramUrl: 'https://instagram.com/vikram_patel',
        email: 'vikram@example.test',
        phone: '+919876522222',
      })
      .expect(201);
    const idB = regB.body.registration.id as string;

    // Pending review list shows saved categories
    const pendingList = await adminAgent
      .get('/api/staff/influencers?status=pending')
      .expect(200);
    expect(pendingList.body.items).toHaveLength(2);
    const itemA = pendingList.body.items.find((x: { id: string }) => x.id === idA);
    expect(itemA.awardCategory).toBe('Best Influencer Award');

    // Mediator CANNOT change category before or after approval
    await medAgent
      .patch(`/api/admin/influencers/${idA}`)
      .set('X-CSRF-Token', medCsrf)
      .send({ awardCategory: 'Best Vlogger Award' })
      .expect(403);

    // Admin changes Creator A category BEFORE approving (Best Influencer Award -> Best Vlogger Award)
    const approveA = await adminAgent
      .patch(`/api/admin/influencers/${idA}/approve`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ awardCategory: 'Best Vlogger Award' })
      .expect(200);
    expect(approveA.body.influencer.awardCategory).toBe('Best Vlogger Award');
    const slugA = approveA.body.influencer.slug as string;

    const approveB = await adminAgent
      .patch(`/api/admin/influencers/${idB}/approve`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);
    expect(approveB.body.influencer.awardCategory).toBe('Best Content Creator Award');
    const slugB = approveB.body.influencer.slug as string;

    // Verify audit log captured pre-approval category change with admin identity & timestamp
    const preChangeLogs = await AuditLog.find({
      action: 'INFLUENCER_CATEGORY_CHANGED',
      targetId: idA,
    }).lean();
    expect(preChangeLogs).toHaveLength(1);
    expect(preChangeLogs[0]!.metadata).toMatchObject({
      oldCategory: 'Best Influencer Award',
      newCategory: 'Best Vlogger Award',
      adminEmail: 'owner@ayodhya.test',
    });
    expect(typeof preChangeLogs[0]!.metadata.changedAt).toBe('string');

    // Voter 1 authenticates and attempts to send spoofed awardCategory on /api/votes
    const voter1 = request.agent(app);
    const v1Csrf = await getCsrf(voter1);
    await voter1
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', v1Csrf)
      .send({ idToken: 'voter-global-1' })
      .expect(200);

    await voter1
      .post('/api/voter/profile')
      .set('X-CSRF-Token', v1Csrf)
      .send({
        fullName: 'Voter Global One',
        age: 25,
        residentialAddress: '12 Guptar Ghat Road, Ayodhya, UP 224001',
        phone: '+919876543210',
      })
      .expect(201);

    await voter1
      .post('/api/votes')
      .set('X-CSRF-Token', v1Csrf)
      .send({
        influencerSlug: slugA,
        turnstileToken: 'valid-turnstile',
        awardCategory: 'Best Influencer Award', // Spoofed by client — must be ignored!
        category: 'Best Content Creator Award', // Spoofed by client — must be ignored!
      })
      .expect(201);

    // Global 1-vote rule across categories: same Google account CANNOT vote in Best Content Creator Award
    const crossCatVote = await voter1
      .post('/api/votes')
      .set('X-CSRF-Token', v1Csrf)
      .send({
        influencerSlug: slugB,
        turnstileToken: 'valid-turnstile',
      })
      .expect(409);
    expect(crossCatVote.body.error.code).toBe('ALREADY_VOTED');

    // Voter cannot access admin endpoints or change participant category
    await voter1
      .patch(`/api/admin/influencers/${idA}`)
      .set('X-CSRF-Token', v1Csrf)
      .send({ awardCategory: 'Best Influencer Award' })
      .expect(401);

    // Leaderboard aggregates Voter 1's vote under Participant A's saved MongoDB category ('Best Vlogger Award')
    const lb1 = await adminAgent.get('/api/admin/awards/leaderboard').expect(200);
    const vloggerBucket = lb1.body.categories.find(
      (c: { category: string }) => c.category === 'Best Vlogger Award'
    );
    expect(vloggerBucket.totalVotes).toBe(1);
    expect(vloggerBucket.leader.influencerId).toBe(idA);

    // Admin updates approved Participant A's category AFTER votes exist -> Best Content Creator Award
    const postEdit = await adminAgent
      .patch(`/api/admin/influencers/${idA}`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ awardCategory: 'Best Content Creator Award' })
      .expect(200);
    expect(postEdit.body.influencer.awardCategory).toBe('Best Content Creator Award');

    const allCatLogs = await AuditLog.find({
      action: 'INFLUENCER_CATEGORY_CHANGED',
      targetId: idA,
    })
      .sort({ createdAt: 1 })
      .lean();
    expect(allCatLogs).toHaveLength(2);
    expect(allCatLogs[1]!.metadata).toMatchObject({
      oldCategory: 'Best Vlogger Award',
      newCategory: 'Best Content Creator Award',
      approvalStatus: 'approved',
      adminEmail: 'owner@ayodhya.test',
    });

    // Leaderboard immediately moves Participant A and all their votes to the saved category
    const lb2 = await adminAgent.get('/api/admin/awards/leaderboard').expect(200);
    const vloggerAfter = lb2.body.categories.find(
      (c: { category: string }) => c.category === 'Best Vlogger Award'
    );
    const creatorAfter = lb2.body.categories.find(
      (c: { category: string }) => c.category === 'Best Content Creator Award'
    );
    expect(vloggerAfter.totalVotes).toBe(0);
    expect(creatorAfter.totalVotes).toBe(1);
    expect(creatorAfter.leader.influencerId).toBe(idA);

    // Leaderboard rejects removed old category query filter
    await adminAgent
      .get('/api/admin/awards/leaderboard?category=Influencer%20Award')
      .expect(400);

    // Export CSV includes saved Award Category
    const csvExport = await adminAgent
      .get('/api/admin/exports/download?dataset=leaderboard&format=csv')
      .expect(200);
    expect(csvExport.text).toContain('Best Content Creator Award');
    expect(csvExport.text).toContain('Asha Tiwari');
  });

  it('migrates legacy participants without deleting participants or votes, preserving unambiguous assignments and marking missing/ambiguous ones as Unassigned', async () => {
    const app = createTestApp();
    const { agent: adminAgent } = await seedAdminAndLogin(app);

    const db = mongoose.connection.db!;
    const infCol = db.collection('influencers');

    const missingId = new mongoose.Types.ObjectId();
    const unambiguousId = new mongoose.Types.ObjectId();
    const ambiguousId = new mongoose.Types.ObjectId();
    const keptVloggerId = new mongoose.Types.ObjectId();

    await infCol.insertMany([
      {
        _id: missingId,
        fullName: 'Legacy Missing Category',
        slug: 'legacy-missing',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/1.jpg',
        instagramUrl: 'https://instagram.com/legacy_missing',
        email: 'legacymissing@example.test',
        phone: '+919876500010',
        registrationCodeId: new mongoose.Types.ObjectId(),
        approvalStatus: 'approved',
        isActive: true,
        publicLinkActive: true,
        voteCount: 3,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: unambiguousId,
        fullName: 'Legacy Content Creation Rename',
        slug: 'legacy-content-rename',
        awardCategory: 'Best Content Creation Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/2.jpg',
        instagramUrl: 'https://instagram.com/legacy_rename',
        email: 'legacyrename@example.test',
        phone: '+919876500011',
        registrationCodeId: new mongoose.Types.ObjectId(),
        approvalStatus: 'approved',
        isActive: true,
        publicLinkActive: true,
        voteCount: 2,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: ambiguousId,
        fullName: 'Legacy Ambiguous Label',
        slug: 'legacy-ambiguous',
        awardCategory: 'Special Creator Jury',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/3.jpg',
        instagramUrl: 'https://instagram.com/legacy_ambig',
        email: 'legacyambig@example.test',
        phone: '+919876500012',
        registrationCodeId: new mongoose.Types.ObjectId(),
        approvalStatus: 'approved',
        isActive: true,
        publicLinkActive: true,
        voteCount: 1,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: keptVloggerId,
        fullName: 'Canonical Vlogger',
        slug: 'canonical-vlogger',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/4.jpg',
        instagramUrl: 'https://instagram.com/canonical_vlogger',
        email: 'canonicalvlogger@example.test',
        phone: '+919876500013',
        registrationCodeId: new mongoose.Types.ObjectId(),
        approvalStatus: 'approved',
        isActive: true,
        publicLinkActive: true,
        voteCount: 1,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    // Seed vote documents tied to these participants and verify none are deleted/reset
    await Vote.create({
      voterIdentityId: new mongoose.Types.ObjectId(),
      googleSubHash: 'hash-mig-1',
      voterName: 'Mig Voter 1',
      voterEmail: 'mv1@example.test',
      influencerId: missingId,
      influencerNameSnapshot: 'Legacy Missing Category',
      turnstileVerifiedAt: new Date(),
      votedAt: new Date(),
    });

    const drySummary = await migrateParticipantAwardCategories({ dryRun: true });
    expect(drySummary.scannedCount).toBe(4);
    expect(drySummary.updatedCount).toBe(3);

    const migSummary = await migrateParticipantAwardCategories({ dryRun: false });
    expect(migSummary.scannedCount).toBe(4);
    expect(migSummary.updatedCount).toBe(3);
    expect(migSummary.alreadyCanonicalCount).toBe(1);
    expect(migSummary.preservedRenameCount).toBe(1);
    expect(migSummary.markedUnassignedFromMissingCount).toBe(1);
    expect(migSummary.markedUnassignedFromAmbiguousCount).toBe(1);

    // Running migration a second time must be idempotent
    const secondRun = await migrateParticipantAwardCategories({ dryRun: false });
    expect(secondRun.updatedCount).toBe(0);

    // Participants & votes preserved intact
    expect(await Influencer.countDocuments({})).toBe(4);
    expect(await Vote.countDocuments({})).toBe(1);

    const missingDoc = await Influencer.findById(missingId).lean();
    const renamedDoc = await Influencer.findById(unambiguousId).lean();
    const ambiguousDoc = await Influencer.findById(ambiguousId).lean();
    const keptDoc = await Influencer.findById(keptVloggerId).lean();

    expect(missingDoc!.awardCategory).toBe(UNASSIGNED_AWARD_CATEGORY);
    expect(ambiguousDoc!.awardCategory).toBe(UNASSIGNED_AWARD_CATEGORY);
    expect(renamedDoc!.awardCategory).toBe('Best Content Creator Award');
    expect(keptDoc!.awardCategory).toBe('Best Vlogger Award');

    // Filter Unassigned in admin UI endpoint returns the 2 unassigned participants
    const unassignedFilterRes = await adminAgent
      .get('/api/staff/influencers?status=approved&category=Unassigned')
      .expect(200);
    expect(unassignedFilterRes.body.items).toHaveLength(2);

    // Leaderboard Unassigned bucket exposes those votes transparently
    const lbRes = await adminAgent.get('/api/admin/awards/leaderboard').expect(200);
    const unassignedBucket = lbRes.body.categories.find(
      (b: { category: string }) => b.category === UNASSIGNED_AWARD_CATEGORY
    );
    expect(unassignedBucket.participantCount).toBe(2);
    expect(unassignedBucket.totalVotes).toBe(1);
    expect(lbRes.body.totals.unassignedParticipants).toBe(2);
  });
});
