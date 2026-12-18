import fs from 'node:fs/promises';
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

const syntheticTurnstileVerifier: TurnstileVerifier = {
  async verify(): Promise<boolean> {
    return true;
  },
};

function makeEnv(
  mongoUri: string,
  overrides: Record<string, string> = {}
): AppEnv {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '5000',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: 'ayodhya_mahotsav_final_test',
    STAFF_JWT_SECRET: 'final-modules-staff-jwt-secret-32chars-1',
    VOTER_JWT_SECRET: 'final-modules-voter-jwt-secret-32chars-2',
    COOKIE_SECRET: 'final-modules-cookie-secret-32-chars-003',
    CSRF_SECRET: 'final-modules-csrf-secret-32-chars-00004',
    VOTER_IDENTITY_HMAC_SECRET: 'final-modules-voter-hmac-32chars-min-005',
    ACCESS_CODE_HMAC_SECRET: 'final-modules-code-hmac-32chars-min-0006',
    DEVICE_HMAC_SECRET: 'final-modules-device-hmac-32chars-min-07',
    IP_HASH_SALT: 'final-modules-ip-salt-32-chars-min-00008',
    EVENT_START_ISO: '2026-12-18T00:00:00+05:30',
    EVENT_END_ISO: '2027-01-06T23:59:59+05:30',
    EVENT_TIMEZONE: 'Asia/Kolkata',
    ...overrides,
  });
}

async function getCsrfToken(
  agent: ReturnType<typeof request.agent>
): Promise<string> {
  const res = await agent.get('/api/auth/csrf');
  expect(res.status).toBe(200);
  return res.body.csrfToken as string;
}

describe('Final Modules (1, 2 & 3) — Full End-to-End & Security Verification', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;
  const createdArchiveFiles: string[] = [];

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri();

    await mongoose.connect(mongoUri, {
      dbName: 'ayodhya_mahotsav_final_test',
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
    const archiveDir = path.resolve(process.cwd(), 'exports_archive');
    for (const filename of createdArchiveFiles) {
      await fs.rm(path.join(archiveDir, filename), { force: true });
    }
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
      name: 'Final Test Owner',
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

  it('handles Cloudinary upload-signature checks, duplicate registration protection, and participant portal flow', async () => {
    const syntheticGoogleVerifier: GoogleTokenVerifier = {
      async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
        return {
          sub: `final-sub-${idToken}`,
          email: `${idToken.replace(/[^a-z0-9]/gi, '')}@example.test`,
          name: `Participant ${idToken}`,
          emailVerified: true,
        };
      },
    };

    // 1. Unconfigured Cloudinary returns honest 503 CLOUDINARY_UNCONFIGURED
    const envUnconfigured = makeEnv(mongoUri);
    const appUnconfigured = createApp(envUnconfigured, {
      googleTokenVerifier: syntheticGoogleVerifier,
      turnstileVerifier: syntheticTurnstileVerifier,
    });

    const adminAgent = request.agent(appUnconfigured);
    const csrf1 = await getCsrfToken(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', csrf1)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);

    const codeRes1 = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', csrf1)
      .send({ label: 'Participant 1 Invite', expiresInHours: 48 })
      .expect(201);
    const accessCode1 = codeRes1.body.plainCode as string;

    const codeRes2 = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', csrf1)
      .send({ label: 'Participant 2 Invite', expiresInHours: 48 })
      .expect(201);
    const accessCode2 = codeRes2.body.plainCode as string;

    const unconfAgent = request.agent(appUnconfigured);
    const unconfCsrf = await getCsrfToken(unconfAgent);
    await unconfAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', unconfCsrf)
      .send({ accessCode: accessCode1 })
      .expect(200);
    await unconfAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', unconfCsrf)
      .send({ idToken: 'unconf-creator-tok' })
      .expect(200);

    const unconfSigRes = await unconfAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', unconfCsrf)
      .send({ accessCode: accessCode1 });
    expect(unconfSigRes.status).toBe(503);
    expect(unconfSigRes.body.error.code).toBe('CLOUDINARY_UNCONFIGURED');

    // 2. Configured Cloudinary returns signed parameters without exposing apiSecret
    const envConfigured = makeEnv(mongoUri, {
      CLOUDINARY_CLOUD_NAME: 'testcloud',
      CLOUDINARY_API_KEY: '1234567890',
      CLOUDINARY_API_SECRET: 'super-secret-cloudinary-key',
    });
    const appConfigured = createApp(envConfigured, {
      googleTokenVerifier: syntheticGoogleVerifier,
      turnstileVerifier: syntheticTurnstileVerifier,
    });
    const creatorAgent = request.agent(appConfigured);
    const creatorCsrf = await getCsrfToken(creatorAgent);

    // Unverified session cannot call upload-signature directly
    const unverifiedSig = await creatorAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', creatorCsrf)
      .send({});
    expect(unverifiedSig.status).toBe(403);

    const invalidCodeCheck = await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: 'INVALID-CODE-9999' });
    expect(invalidCodeCheck.status).toBe(404);

    await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: accessCode1 })
      .expect(200);
    await creatorAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ idToken: 'conf-creator-1' })
      .expect(200);

    const validSig = await creatorAgent
      .post('/api/creators/upload-signature')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: accessCode1 });
    expect(validSig.status).toBe(200);
    expect(validSig.body.upload.cloudName).toBe('testcloud');
    expect(validSig.body.upload.apiKey).toBe('1234567890');
    expect(validSig.body.upload.folder).toBe('ayodhya-mahotsav/participants');
    expect(validSig.body.upload.signature).toMatch(/^[a-f0-9]{40}$/);
    expect(JSON.stringify(validSig.body)).not.toContain('super-secret-cloudinary-key');

    // Untrusted non-Cloudinary URL rejected when Cloudinary is configured
    const untrustedPhotoRes = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        accessCode: accessCode1,
        fullName: 'Aarav Sharma',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://evil.example.com/photo.jpg',
        instagramUrl: 'https://instagram.com/aarav.official',
        email: 'aarav@example.test',
        phone: '+919876543210',
      });
    expect(untrustedPhotoRes.status).toBe(400);
    expect(untrustedPhotoRes.body.error.code).toBe('UNTRUSTED_PHOTO_ORIGIN');

    // Valid Cloudinary URL succeeds
    const registerRes = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        accessCode: accessCode1,
        fullName: 'Aarav Sharma',
        awardCategory: 'Best Content Creator Award',
        profilePhotoUrl:
          'https://res.cloudinary.com/testcloud/image/upload/v1/sample.jpg',
        instagramUrl: 'https://instagram.com/aarav.official',
        email: 'aarav@example.test',
        phone: '+919876543210',
        bio: 'Cultural storyteller from Ayodhya',
      });
    expect(registerRes.status).toBe(201);
    expect(registerRes.body.registration.approvalStatus).toBe('pending');
    expect(registerRes.body.registration.slug).toBeUndefined();

    // Duplicate registration with same email (case-insensitive) fails 409 WITHOUT burning accessCode2
    await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: accessCode2 })
      .expect(200);
    await creatorAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ idToken: 'conf-creator-2' })
      .expect(200);

    const dupRegRes = await creatorAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', creatorCsrf)
      .send({
        accessCode: accessCode2,
        fullName: 'Aarav Clone',
        awardCategory: 'Best Vlogger Award',
        profilePhotoUrl:
          'https://res.cloudinary.com/testcloud/image/upload/v1/sample2.jpg',
        instagramUrl: 'https://instagram.com/aarav.clone',
        email: 'AARAV@example.test',
        phone: '+919876543211',
      });
    expect(dupRegRes.status).toBe(409);
    expect(dupRegRes.body.error.code).toBe('DUPLICATE_REGISTRATION');

    // accessCode2 must still be redeemable by another participant
    const checkCode2 = await creatorAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', creatorCsrf)
      .send({ accessCode: accessCode2 });
    expect(checkCode2.status).toBe(200);
    expect(checkCode2.body.ok).toBe(true);
  });

  it('supports mediator edit + session revocation, overview voter stats, voter views, streaming exports, batch verification, and two-step deletions preserving VoterIdentity', async () => {
    const subMap: Record<string, VerifiedGoogleIdentity> = {
      'token-voter-1': {
        sub: 'google-sub-final-voter-1',
        email: 'voter1@example.test',
        name: 'First Voter',
        emailVerified: true,
      },
      'token-voter-2': {
        sub: 'google-sub-final-voter-2',
        email: '=SUM(1,1)@example.test', // formula injection test in CSV export
        name: '=HYPERLINK("http://x","Evil")',
        emailVerified: true,
      },
      'token-creator-meera': {
        sub: 'google-sub-creator-meera',
        email: 'meera@example.test',
        name: 'Meera Dev',
        emailVerified: true,
      },
    };

    const googleVerifier: GoogleTokenVerifier = {
      async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
        const match = subMap[idToken];
        if (!match) {
          throw new Error('Invalid synthetic token');
        }
        return match;
      },
    };

    const app = createApp(makeEnv(mongoUri), {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: syntheticTurnstileVerifier,
      geoCountryVerifier: new SyntheticIndiaGeoVerifier(),
    });

    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrfToken(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerSecret#2026' })
      .expect(200);

    // 1. Create mediator, log in as mediator, edit mediator + reset password -> revokes existing session
    const medCreateRes = await adminAgent
      .post('/api/admin/mediators')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        name: 'Mediator Old Name',
        email: 'med.edit@ayodhya.test',
        phone: '+919999888877',
        password: 'MediatorPass#2026',
      })
      .expect(201);
    const mediatorId = medCreateRes.body.mediator.id as string;

    const mediatorAgent = request.agent(app);
    const medCsrf = await getCsrfToken(mediatorAgent);
    await mediatorAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', medCsrf)
      .send({ email: 'med.edit@ayodhya.test', password: 'MediatorPass#2026' })
      .expect(200);

    // Mediator must get 403 on newly added admin endpoints
    await mediatorAgent.get('/api/admin/votes').expect(403);
    await mediatorAgent.get('/api/admin/voter-identities').expect(403);
    await mediatorAgent.get('/api/admin/exports/batches').expect(403);
    await mediatorAgent
      .post('/api/admin/deletions/preview')
      .set('X-CSRF-Token', medCsrf)
      .send({ resource: 'votes', mode: 'soft' })
      .expect(403);

    // Edit mediator details & reset password
    const medPatchRes = await adminAgent
      .patch(`/api/admin/mediators/${mediatorId}`)
      .set('X-CSRF-Token', adminCsrf)
      .send({
        name: 'Mediator Updated Name',
        phone: '+919999888800',
        password: 'MediatorNewPass#2026',
      })
      .expect(200);
    expect(medPatchRes.body.mediator.name).toBe('Mediator Updated Name');

    // Old mediator session must now be invalidated due to tokenVersion bump
    const staleMedSession = await mediatorAgent.get('/api/auth/staff/me');
    expect(staleMedSession.status).toBe(401);

    // 2. Register and approve a participant via full API flow
    const meeraCodeRes = await adminAgent
      .post('/api/staff/codes')
      .set('X-CSRF-Token', adminCsrf)
      .send({ label: 'Meera Dev Invite', expiresInHours: 48 })
      .expect(201);
    const meeraCode = meeraCodeRes.body.plainCode as string;

    const regAgent = request.agent(app);
    const regCsrf = await getCsrfToken(regAgent);
    await regAgent
      .post('/api/creators/validate-code')
      .set('X-CSRF-Token', regCsrf)
      .send({ accessCode: meeraCode })
      .expect(200);
    await regAgent
      .post('/api/creators/auth/google')
      .set('X-CSRF-Token', regCsrf)
      .send({ idToken: 'token-creator-meera' })
      .expect(200);
    const regRes = await regAgent
      .post('/api/creators/register')
      .set('X-CSRF-Token', regCsrf)
      .send({
        accessCode: meeraCode,
        fullName: 'Meera Dev',
        awardCategory: 'Best Influencer Award',
        profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/meera.jpg',
        instagramUrl: 'https://instagram.com/meera.dev',
        email: 'meera@example.test',
        phone: '+919876500001',
        bio: 'Classical musician',
      })
      .expect(201);
    const participantId = regRes.body.registration.id as string;

    const approveRes = await adminAgent
      .patch(`/api/admin/influencers/${participantId}/approve`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);
    const meeraSlug = approveRes.body.influencer.slug as string;

    // Voter 1 authenticates and votes
    const voter1Agent = request.agent(app);
    const v1Csrf = await getCsrfToken(voter1Agent);
    await voter1Agent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', v1Csrf)
      .send({ idToken: 'token-voter-1' })
      .expect(200);

    await voter1Agent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', v1Csrf)
      .send({
        fullName: 'First Voter',
        age: 28,
        residentialAddress: '21 Ram Path, Civil Lines, Ayodhya, UP 224001',
        phone: '+919876543211',
      })
      .expect(201);

    const vote1Res = await voter1Agent
      .post('/api/votes')
      .set('X-CSRF-Token', v1Csrf)
      .send({
        influencerSlug: meeraSlug,
        turnstileToken: 'turnstile-valid-token',
      })
      .expect(201);
    const vote1Id = vote1Res.body.vote.voteId as string;

    // Duplicate vote attempt by Voter 1
    await voter1Agent
      .post('/api/votes')
      .set('X-CSRF-Token', v1Csrf)
      .send({
        influencerSlug: meeraSlug,
        turnstileToken: 'turnstile-valid-token',
      })
      .expect(409);

    // Voter 2 votes (has formula characters in Google profile for CSV injection check)
    const voter2Agent = request.agent(app);
    const v2Csrf = await getCsrfToken(voter2Agent);
    await voter2Agent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', v2Csrf)
      .send({ idToken: 'token-voter-2' })
      .expect(200);
    await voter2Agent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', v2Csrf)
      .send({
        fullName: '=HYPERLINK("http://x","Evil")',
        age: 30,
        residentialAddress: '22 Saryu Vihar, Ayodhya, UP 224001',
        phone: '+919876543212',
      })
      .expect(201);
    await voter2Agent
      .post('/api/votes')
      .set('X-CSRF-Token', v2Csrf)
      .send({
        influencerSlug: meeraSlug,
        turnstileToken: 'turnstile-valid-token',
      })
      .expect(201);

    // Unauthenticated/voter session cannot access admin endpoints
    await voter1Agent.get('/api/admin/overview').expect(401);
    await voter1Agent.get('/api/admin/votes').expect(401);

    // 3. Admin overview exposes real voter & duplicate metrics
    const overviewRes = await adminAgent.get('/api/admin/overview').expect(200);
    expect(overviewRes.body.metrics.totalVotes).toBe(2);
    expect(overviewRes.body.metrics.totalVoterIdentities).toBe(2);
    expect(overviewRes.body.metrics.duplicateVoteAttempts).toBe(1);

    // 4. GET /api/admin/votes and /api/admin/voter-identities
    const votesRes = await adminAgent
      .get('/api/admin/votes?search=First&page=1&limit=10')
      .expect(200);
    expect(votesRes.body.items).toHaveLength(1);
    expect(votesRes.body.items[0].voterName).toBe('First Voter');
    expect(votesRes.body.duplicateAttemptCount).toBe(1);
    expect(votesRes.body.participantSummary[0].voteCount).toBe(2);

    const identitiesRes = await adminAgent
      .get('/api/admin/voter-identities')
      .expect(200);
    expect(identitiesRes.body.items).toHaveLength(2);
    expect(identitiesRes.body.items[0].protectedSubPrefix).toMatch(/\.\.\.$/);
    expect(identitiesRes.body.items[0].googleSubHash).toBeUndefined();

    // 5. Streaming CSV export neutralizes spreadsheet formula injection
    const csvExportRes = await adminAgent
      .get('/api/admin/exports/download?dataset=votes&format=csv')
      .expect(200);
    expect(csvExportRes.headers['content-type']).toContain('text/csv');
    expect(csvExportRes.text).toContain("'=HYPERLINK(");
    expect(csvExportRes.text).toContain("'=sum(1,1)@example.test");
    expect(csvExportRes.text).not.toContain('google-sub-final-voter');

    // Streaming multi-sheet complete XLSX report succeeds with PK zip signature
    const xlsxRes = await adminAgent
      .get('/api/admin/exports/download?dataset=complete_report&format=xlsx')
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((xlsxRes.body as Buffer).subarray(0, 2).toString('utf8')).toBe('PK');

    // 6. Batch archive creation, checksum verification, and download
    const batchCreateRes = await adminAgent
      .post('/api/admin/exports/batches')
      .set('X-CSRF-Token', adminCsrf)
      .send({ format: 'csv', batchSizeLimit: 300000 })
      .expect(201);
    const batchId = batchCreateRes.body.batch.id as string;
    const batchCode = batchCreateRes.body.batch.batchCode as string;
    createdArchiveFiles.push(`${batchCode}.csv`);

    expect(batchCreateRes.body.batch.recordCount).toBe(2);
    expect(batchCreateRes.body.batch.verificationStatus).toBe('verified');
    expect(batchCreateRes.body.batch.archiveStatus).toBe('archived');

    const verifyRes = await adminAgent
      .patch(`/api/admin/exports/batches/${batchId}/verify`)
      .set('X-CSRF-Token', adminCsrf)
      .send({})
      .expect(200);
    expect(verifyRes.body.batch.checksumMatches).toBe(true);

    const downloadBatchRes = await adminAgent
      .get(`/api/admin/exports/batches/${batchId}/download`)
      .expect(200);
    expect(downloadBatchRes.text).toContain('First Voter');

    // 7. Deletion protection: VoterIdentity cannot be deleted (403 LEDGER_PROTECTED)
    const protectedRes = await adminAgent
      .post('/api/admin/deletions/preview')
      .set('X-CSRF-Token', adminCsrf)
      .send({ resource: 'voter_identities', mode: 'soft' });
    expect(protectedRes.status).toBe(403);
    expect(protectedRes.body.error.code).toBe('LEDGER_PROTECTED');

    // 8. Soft delete one vote -> decrements Influencer.voteCount, preserves VoterIdentity
    const softPreview = await adminAgent
      .post('/api/admin/deletions/preview')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        resource: 'votes',
        mode: 'soft',
        filter: { ids: [vote1Id] },
      })
      .expect(200);
    expect(softPreview.body.preview.affectedCount).toBe(1);

    // Count mismatch check (rejects stale confirmCount)
    await adminAgent
      .post('/api/admin/deletions/execute')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        resource: 'votes',
        mode: 'soft',
        confirmCount: 99,
        reason: 'Wrong count check',
        filter: { ids: [vote1Id] },
      })
      .expect(409);

    await adminAgent
      .post('/api/admin/deletions/execute')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        resource: 'votes',
        mode: 'soft',
        confirmCount: 1,
        reason: 'Test operational vote soft archive',
        filter: { ids: [vote1Id] },
      })
      .expect(200);

    const refreshedParticipant = await Influencer.findById(participantId).lean();
    expect(refreshedParticipant?.voteCount).toBe(1);

    // Voter 1 STILL cannot vote again because VoterIdentity was preserved!
    const retryAfterSoftDelete = await voter1Agent
      .post('/api/votes')
      .set('X-CSRF-Token', v1Csrf)
      .send({
        influencerSlug: meeraSlug,
        turnstileToken: 'turnstile-valid-token',
      });
    expect(retryAfterSoftDelete.status).toBe(409);

    // 9. Permanent delete of votes without a verified archive batch fails with 409 BACKUP_VERIFICATION_REQUIRED
    await ExportBatch.updateOne(
      { _id: batchId },
      { $set: { verificationStatus: 'unverified' } }
    );
    const blockedPermPreview = await adminAgent
      .post('/api/admin/deletions/preview')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        resource: 'votes',
        mode: 'permanent',
        filter: { ids: [vote1Id] },
      })
      .expect(200);
    expect(blockedPermPreview.body.preview.requiresVerifiedBackup).toBe(true);
    expect(blockedPermPreview.body.preview.canProceed).toBe(false);

    const blockedPermExec = await adminAgent
      .post('/api/admin/deletions/execute')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        resource: 'votes',
        mode: 'permanent',
        confirmCount: 1,
        permanentConfirm: 'PERMANENTLY_DELETE',
        reason: 'Should fail without verified batch',
        filter: { ids: [vote1Id] },
      });
    expect(blockedPermExec.status).toBe(409);
    expect(blockedPermExec.body.error.code).toBe('BACKUP_VERIFICATION_REQUIRED');

    // Re-verify batch -> permanent delete of soft-deleted vote succeeds, VoterIdentity count stays 2
    await ExportBatch.updateOne(
      { _id: batchId },
      { $set: { verificationStatus: 'verified' } }
    );
    await adminAgent
      .post('/api/admin/deletions/execute')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        resource: 'votes',
        mode: 'permanent',
        confirmCount: 1,
        permanentConfirm: 'PERMANENTLY_DELETE',
        reason: 'Verified archive purge test',
        filter: { ids: [vote1Id] },
      })
      .expect(200);

    expect(await VoterIdentity.countDocuments({})).toBe(2);
    expect(await Vote.countDocuments({})).toBe(1);
  }, 45_000);
});
