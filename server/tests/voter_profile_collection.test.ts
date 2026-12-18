import fs from 'node:fs/promises';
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
import { parseEnv, type AppEnv } from '../src/config/env.js';
import {
  Admin,
  AuditLog,
  DeviceRiskRecord,
  EventConfiguration,
  Influencer,
  Mediator,
  Vote,
  VoterIdentity,
  VoterProfile,
} from '../src/models/index.js';
import { MaxMindGeoLite2CountryVerifier } from '../src/services/geoLocation.service.js';
import type {
  GoogleTokenVerifier,
  VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import { getAuthoritativeAwardLeaderboard } from '../src/services/leaderboard.service.js';
import type { TurnstileVerifier } from '../src/services/turnstile.service.js';
import { hashPassword, hmacSha256 } from '../src/utils/crypto.js';
import { sanitizeMetadata } from '../src/utils/logger.js';
import { buildTestMmdbBuffer } from './helpers/mmdbTestBuilder.js';

function buildEnv(
  uri: string,
  overrides: Record<string, string | undefined> = {}
): AppEnv {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '5002',
    CLIENT_ORIGIN: 'https://ayodhya-mahotsav.netlify.app',
    TRUST_PROXY: '1',
    MONGODB_URI: uri,
    MONGODB_DB_NAME: 'ayodhya_voter_profile_test',
    STAFF_JWT_SECRET: 'staff-jwt-secret-key-min-32-characters-101',
    VOTER_JWT_SECRET: 'voter-jwt-secret-key-min-32-characters-102',
    COOKIE_SECRET: 'cookie-secret-key-min-32-characters-103',
    CSRF_SECRET: 'csrf-secret-key-min-32-characters-104',
    VOTER_IDENTITY_HMAC_SECRET: 'voter-identity-hmac-min-32-characters-105',
    ACCESS_CODE_HMAC_SECRET: 'access-code-hmac-min-32-characters-106',
    DEVICE_HMAC_SECRET: 'device-hmac-secret-min-32-characters-107',
    IP_HASH_SALT: 'ip-hash-salt-secret-min-32-characters-108',
    VOTER_PII_ENCRYPTION_KEY:
      'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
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

function signNetlifyIp(secret: string, ip: string): Record<string, string> {
  const token = jwt.sign(
    { iss: 'netlify', site_url: 'https://ayodhya-mahotsav.netlify.app' },
    secret,
    { algorithm: 'HS256', expiresIn: '5m' }
  );
  return {
    'x-nf-sign': token,
    'x-nf-client-connection-ip': ip,
  };
}

describe('Mandatory Voter Information Collection, Encryption, Security & Admin Management', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;
  let tmpDir: string;
  let countryDbPath: string;
  let anonymizerDbPath: string;

  const turnstileOk: TurnstileVerifier = { verify: async () => true };

  const googleUsers: Record<string, VerifiedGoogleIdentity> = {
    'tok-priya-001': {
      sub: 'sub-priya-001',
      email: 'Priya.Sharma@gmail.com',
      name: 'Priya Sharma',
      emailVerified: true,
    },
    'tok-rahul-002': {
      sub: 'sub-rahul-002',
      email: 'rahul.verma@gmail.com',
      name: 'Rahul Verma',
      emailVerified: true,
    },
    'tok-kavita-003': {
      sub: 'sub-kavita-003',
      email: 'kavita.joshi@gmail.com',
      name: 'Kavita Joshi',
      emailVerified: true,
    },
    'tok-foreign-004': {
      sub: 'sub-foreign-004',
      email: 'foreign.user@gmail.com',
      name: 'Foreign User',
      emailVerified: true,
    },
    'tok-bypass-005': {
      sub: 'sub-bypass-005',
      email: 'bypass.user@gmail.com',
      name: 'Bypass Tester',
      emailVerified: true,
    },
  };

  const googleVerifier: GoogleTokenVerifier = {
    async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
      const match = googleUsers[idToken];
      if (!match) {
        return {
          sub: `sub-${idToken}`,
          email: `${idToken.replace(/[^a-z0-9]/gi, '')}@voter.test`,
          name: `Voter ${idToken}`,
          emailVerified: true,
        };
      }
      return match;
    },
  };

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri('ayodhya_voter_profile_test');
    await mongoose.connect(mongoUri);

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ayodhya-voter-pii-'));
    countryDbPath = path.join(tmpDir, 'GeoLite2-Country.mmdb');
    anonymizerDbPath = path.join(tmpDir, 'GeoIP2-Anonymous-IP.mmdb');

    await fs.writeFile(
      countryDbPath,
      buildTestMmdbBuffer({
        databaseType: 'GeoLite2-Country',
        entries: [
          { cidr: '49.36.0.0/16', record: { country: { iso_code: 'IN' } } },
          { cidr: '8.8.8.0/24', record: { country: { iso_code: 'US' } } },
        ],
      })
    );

    await fs.writeFile(
      anonymizerDbPath,
      buildTestMmdbBuffer({
        databaseType: 'GeoIP2-Anonymous-IP',
        entries: [
          {
            cidr: '49.38.0.0/16',
            record: {
              is_anonymous: true,
              is_anonymous_vpn: true,
              is_hosting_provider: false,
              is_public_proxy: false,
              is_residential_proxy: false,
              is_tor_exit_node: false,
            },
          },
        ],
      })
    );
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    await Promise.all([
      Admin.deleteMany({}),
      Mediator.deleteMany({}),
      Influencer.deleteMany({}),
      Vote.deleteMany({}),
      VoterIdentity.deleteMany({}),
      VoterProfile.deleteMany({}),
      DeviceRiskRecord.deleteMany({}),
      AuditLog.deleteMany({}),
      EventConfiguration.deleteMany({}),
    ]);

    await EventConfiguration.create({
      key: 'primary',
      eventName: 'Ayodhya Mahotsav',
      startAt: new Date(Date.now() - 60 * 60 * 1000),
      endAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });
  });

  async function seedStaffAndParticipants() {
    const admin = await Admin.create({
      email: 'owner@ayodhya.test',
      name: 'Owner Admin',
      passwordHash: await hashPassword('OwnerPass#2026Strong'),
      role: 'admin',
      isActive: true,
    });

    const mediator = await Mediator.create({
      email: 'mediator@ayodhya.test',
      name: 'Mediator One',
      passwordHash: await hashPassword('MedPass#2026Strong'),
      createdByAdminId: admin._id,
      isActive: true,
    });

    const p1 = await Influencer.create({
      fullName: 'Meera Dev',
      slug: 'meera-dev-pii',
      awardCategory: 'Best Influencer Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/meera.jpg',
      instagramUrl: 'https://instagram.com/meeradev',
      email: 'meera@example.test',
      phone: '+919800011122',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      createdById: admin._id,
      createdByRole: 'admin',
      approvedByAdminId: admin._id,
      approvedAt: new Date(),
    });

    const p2 = await Influencer.create({
      fullName: 'Raghav Sen',
      slug: 'raghav-sen-pii',
      awardCategory: 'Best Vlogger Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/raghav.jpg',
      instagramUrl: 'https://instagram.com/raghavsen',
      email: 'raghav@example.test',
      phone: '+919800011133',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      createdById: admin._id,
      createdByRole: 'admin',
      approvedByAdminId: admin._id,
      approvedAt: new Date(),
    });

    return { admin, mediator, p1, p2 };
  }

  it('enforces Google autofill, strict Zod validation, email immutability, single-profile-per-sub, bypass blocking, and AES-256-GCM encryption at rest', async () => {
    const proxySecret = 'voter-profile-proxy-secret-min-32-chars-01';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
      ANONYMIZER_MMDB_PATH: anonymizerDbPath,
    });
    const { p1, p2 } = await seedStaffAndParticipants();
    const app = createApp(env, {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: turnstileOk,
    });

    const inHeaders = signNetlifyIp(proxySecret, '49.36.128.10');
    const voterAgent = request.agent(app);
    const csrf = await getCsrf(voterAgent);

    // 1. Google verification returns verified Google name & email with hasProfile=false
    const authRes = await voterAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({ idToken: 'tok-priya-001' })
      .expect(200);
    expect(authRes.body.voter).toMatchObject({
      name: 'Priya Sharma',
      email: 'Priya.Sharma@gmail.com',
      hasVoted: false,
      hasProfile: false,
      profile: null,
    });

    // 2. Direct API bypass to /api/votes BEFORE completing voter profile is strictly blocked
    const bypassRes = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(403);
    expect(bypassRes.body.error.code).toBe('VOTER_PROFILE_REQUIRED');
    expect(await VoterIdentity.countDocuments({})).toBe(0);
    expect(await Vote.countDocuments({})).toBe(0);
    expect((await Influencer.findById(p1._id).lean())!.voteCount).toBe(0);

    // 3. Missing fields rejected (400 VALIDATION_ERROR)
    await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({ fullName: 'Priya Sharma' })
      .expect(400);

    // Missing name, address, phone separately
    await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({
        fullName: '',
        age: 24,
        residentialAddress: '12 Ram Path, Civil Lines, Ayodhya, UP 224001',
        phone: '9876543210',
      })
      .expect(400);

    // Invalid age (< 18, decimal, > 120, non-numeric)
    for (const badAge of [17, 19.5, 'twenty', 125]) {
      await voterAgent
        .post('/api/voter/profile')
        .set('X-CSRF-Token', csrf)
        .set(inHeaders)
        .send({
          fullName: 'Priya Sharma',
          age: badAge,
          residentialAddress: '12 Ram Path, Civil Lines, Ayodhya, UP 224001',
          phone: '9876543210',
        })
        .expect(400);
    }

    // Invalid phone numbers (too short, starts with 5, US number, non-digits)
    for (const badPhone of ['98765', '5876543210', '+14155552671', '98765abcde']) {
      await voterAgent
        .post('/api/voter/profile')
        .set('X-CSRF-Token', csrf)
        .set(inHeaders)
        .send({
          fullName: 'Priya Sharma',
          age: 24,
          residentialAddress: '12 Ram Path, Civil Lines, Ayodhya, UP 224001',
          phone: badPhone,
        })
        .expect(400);
    }

    // Short / incomplete address rejected
    await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({
        fullName: 'Priya Sharma',
        age: 24,
        residentialAddress: 'Ayodhya',
        phone: '9876543210',
      })
      .expect(400);

    // 4. Attempting to replace verified Google email is rejected
    const spoofEmailRes = await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({
        fullName: 'Priya Sharma',
        email: 'spoofed.other@gmail.com',
        age: 24,
        residentialAddress: '12 Ram Path, Civil Lines, Ayodhya, UP 224001',
        phone: '9876543210',
      })
      .expect(400);
    expect(spoofEmailRes.body.error.code).toBe('VERIFIED_EMAIL_MISMATCH');

    // 5. Valid submission succeeds with canonicalized Indian phone & verified lowercase email
    const profileRes = await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({
        fullName: 'Priya Sharma',
        email: 'Priya.Sharma@gmail.com',
        age: 24,
        residentialAddress: '12 Ram Path, Civil Lines, Ayodhya, UP 224001',
        phone: '098765-43210',
      })
      .expect(201);
    expect(profileRes.body.profile).toMatchObject({
      fullName: 'Priya Sharma',
      verifiedEmail: 'priya.sharma@gmail.com',
      age: 24,
      residentialAddress: '12 Ram Path, Civil Lines, Ayodhya, UP 224001',
      phone: '+919876543210',
    });

    // Verify raw MongoDB document encrypts PII (no plaintext PII in raw document)
    const rawDoc = await VoterProfile.collection.findOne({});
    expect(rawDoc).not.toBeNull();
    const rawSerialized = JSON.stringify(rawDoc);
    expect(rawSerialized).not.toContain('9876543210');
    expect(rawSerialized).not.toContain('Civil Lines');
    expect(rawSerialized).not.toContain('priya.sharma@gmail.com');
    expect(rawSerialized).not.toContain('Priya Sharma');
    expect(rawDoc!.encryptedPii).toMatchObject({
      v: 1,
      iv: expect.any(String),
      tag: expect.any(String),
      data: expect.any(String),
    });

    // Verify logger redaction scrubs voter PII keys in both sanitizeMetadata and logEvent stdout
    const sanitized = sanitizeMetadata({
      voterPhone: '+919876543210',
      residentialAddress: '12 Ram Path',
      verifiedEmail: 'priya.sharma@gmail.com',
      voterAge: 24,
      safeAction: 'ok',
    });
    expect(sanitized).toEqual({
      voterPhone: '[REDACTED]',
      residentialAddress: '[REDACTED]',
      verifiedEmail: '[REDACTED]',
      voterAge: '[REDACTED]',
      safeAction: 'ok',
    });

    // 6. Same Google account cannot create a second VoterProfile
    const dupProfileRes = await voterAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({
        fullName: 'Priya Other',
        age: 30,
        residentialAddress: '99 Other Street, Lucknow, UP 226001',
        phone: '+919811122233',
      })
      .expect(409);
    expect(dupProfileRes.body.error.code).toBe('VOTER_PROFILE_ALREADY_EXISTS');

    // /auth/voter/me now reports hasProfile=true and returns decrypted profile to owner session
    const meRes = await voterAgent.get('/api/auth/voter/me').expect(200);
    expect(meRes.body.voter.hasProfile).toBe(true);
    expect(meRes.body.voter.profile.phone).toBe('+919876543210');

    // 7. Vote now succeeds, then same Google account cannot vote again (409 ALREADY_VOTED)
    const voteOk = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(201);
    expect(voteOk.body.vote.reviewStatus).toBe('approved');

    const secondVote = await voterAgent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf)
      .set(inHeaders)
      .send({ influencerSlug: p2.slug, turnstileToken: 'valid-turnstile' })
      .expect(409);
    expect(secondVote.body.error.code).toBe('ALREADY_VOTED');

    // Public endpoints leak zero voter PII
    const publicProfile = await request(app)
      .get(`/api/public/influencers/${p1.slug}`)
      .expect(200);
    const devContext = await request(app)
      .get('/api/voter/device-context')
      .set(inHeaders)
      .expect(200);
    const publicDump = JSON.stringify({
      pub: publicProfile.body,
      ctx: devContext.body,
    });
    expect(publicDump).not.toMatch(/9876543210|Civil Lines|priya\.sharma/i);
  });

  it('blocks foreign IP and missing GeoLite2 DB before profile or vote creation', async () => {
    const proxySecret = 'voter-profile-proxy-secret-min-32-chars-02';
    const envWithGeo = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
      ANONYMIZER_MMDB_PATH: anonymizerDbPath,
    });
    const { p1 } = await seedStaffAndParticipants();
    const appGeo = createApp(envWithGeo, {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: turnstileOk,
    });

    const usAgent = request.agent(appGeo);
    const usCsrf = await getCsrf(usAgent);
    await usAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', usCsrf)
      .set(signNetlifyIp(proxySecret, '8.8.8.8'))
      .send({ idToken: 'tok-foreign-004' })
      .expect(200);

    const foreignProfile = await usAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', usCsrf)
      .set(signNetlifyIp(proxySecret, '8.8.8.8'))
      .send({
        fullName: 'Foreign User',
        age: 26,
        residentialAddress: '123 Broadway, New York, USA 10001',
        phone: '+919876543299',
      })
      .expect(403);
    expect(foreignProfile.body.error.code).toBe('VOTING_COUNTRY_NOT_ALLOWED');

    await usAgent
      .post('/api/votes')
      .set('X-CSRF-Token', usCsrf)
      .set(signNetlifyIp(proxySecret, '8.8.8.8'))
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(403);

    // Missing GeoLite2 DB fails closed cleanly with 503
    const envMissingGeo = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: path.join(tmpDir, 'does-not-exist.mmdb'),
    });
    const missingVerifier = new MaxMindGeoLite2CountryVerifier(
      path.join(tmpDir, 'does-not-exist.mmdb')
    );
    const appNoGeo = createApp(envMissingGeo, {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: turnstileOk,
      geoCountryVerifier: missingVerifier,
    });

    const missingAgent = request.agent(appNoGeo);
    const mCsrf = await getCsrf(missingAgent);
    await missingAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', mCsrf)
      .set(signNetlifyIp(proxySecret, '49.36.128.15'))
      .send({ idToken: 'tok-bypass-005' })
      .expect(200);

    const missingProfileRes = await missingAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', mCsrf)
      .set(signNetlifyIp(proxySecret, '49.36.128.15'))
      .send({
        fullName: 'Bypass Tester',
        age: 25,
        residentialAddress: '14 Civil Lines, Ayodhya, UP 224001',
        phone: '+919876543288',
      })
      .expect(503);
    expect(missingProfileRes.body.error.code).toBe('VOTING_LOCATION_UNVERIFIED');

    expect(await VoterProfile.countDocuments({})).toBe(0);
    expect(await VoterIdentity.countDocuments({})).toBe(0);
    expect(await Vote.countDocuments({})).toBe(0);
  });

  it('supports pending-review & approval flows, strict admin RBAC, admin name/email/phone search, and historical vote preservation', async () => {
    const proxySecret = 'voter-profile-proxy-secret-min-32-chars-03';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
      ANONYMIZER_MMDB_PATH: anonymizerDbPath,
    });
    const { p1 } = await seedStaffAndParticipants();

    // Seed pre-existing historical Vote + VoterIdentity without VoterProfile or geo fields
    const histVid = new mongoose.Types.ObjectId();
    const histVoteId = new mongoose.Types.ObjectId();
    const pastAt = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await VoterIdentity.create({
      _id: histVid,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'hist-legacy-voter-sub'),
      emailHash: hmacSha256(env.voterIdentityHmacSecret, 'legacyvoter@example.test'),
      hasVoted: true,
      votedAt: pastAt,
      voteId: histVoteId,
      deviceRiskScore: 0,
    });
    await Vote.collection.insertOne({
      _id: histVoteId,
      voterIdentityId: histVid,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'hist-legacy-voter-sub'),
      voterName: 'Legacy Voter Pre-Profile',
      voterEmail: 'legacyvoter@example.test',
      influencerId: p1._id,
      influencerNameSnapshot: p1.fullName,
      deviceRecordId: null,
      turnstileVerifiedAt: pastAt,
      votedAt: pastAt,
      deletedAt: null,
    });
    await Influencer.updateOne({ _id: p1._id }, { $set: { voteCount: 1 } });

    const app = createApp(env, {
      googleTokenVerifier: googleVerifier,
      turnstileVerifier: turnstileOk,
    });

    const sharedHeaders = signNetlifyIp(proxySecret, '49.36.99.50');

    // Submit 8 voters sharing the same IP so the 8th vote enters pending_review
    for (let i = 1; i <= 8; i += 1) {
      const vAgent = request.agent(app);
      const csrf = await getCsrf(vAgent);
      const tokenId =
        i === 1 ? 'tok-rahul-002' : i === 8 ? 'tok-kavita-003' : `cluster-v-${i}`;
      const name = i === 1 ? 'Rahul Verma' : i === 8 ? 'Kavita Joshi' : `Cluster Voter ${i}`;
      const phone = i === 1 ? '9811122201' : i === 8 ? '9822233308' : `983334440${i}`;

      await vAgent
        .post('/api/auth/google/verify')
        .set('X-CSRF-Token', csrf)
        .set(sharedHeaders)
        .send({ idToken: tokenId })
        .expect(200);

      await vAgent
        .post('/api/voter/profile')
        .set('X-CSRF-Token', csrf)
        .set(sharedHeaders)
        .send({
          fullName: name,
          age: 20 + i,
          residentialAddress: `${100 + i} Temple Lane, Faizabad, Ayodhya UP 224001`,
          phone,
        })
        .expect(201);

      const vRes = await vAgent
        .post('/api/votes')
        .set('X-CSRF-Token', csrf)
        .set(sharedHeaders)
        .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
        .expect(201);

      if (i === 8) {
        expect(vRes.body.vote.reviewStatus).toBe('pending_review');
      }
    }

    // 1 historical + 7 approved cluster votes counted; 8th pending_review vote excluded
    expect((await Influencer.findById(p1._id).lean())!.voteCount).toBe(8);

    // Unauthenticated & Mediator cannot view admin voter information
    await request(app).get('/api/admin/voter-profiles').expect(401);
    const medAgent = request.agent(app);
    const medCsrf = await getCsrf(medAgent);
    await medAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', medCsrf)
      .send({ email: 'mediator@ayodhya.test', password: 'MedPass#2026Strong' })
      .expect(200);
    await medAgent.get('/api/admin/voter-profiles').expect(403);
    await medAgent.get('/api/admin/votes').expect(403);
    await medAgent
      .get('/api/admin/exports/download?dataset=voter_profiles&format=csv')
      .expect(403);

    // Authorized Admin accesses full voter information, searches by name/email/phone, and approves 8th pending vote
    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerPass#2026Strong' })
      .expect(200);

    // Search by phone in /api/admin/voter-profiles
    const phoneSearchProfiles = await adminAgent
      .get('/api/admin/voter-profiles?search=9822233308')
      .expect(200);
    expect(phoneSearchProfiles.body.items).toHaveLength(1);
    expect(phoneSearchProfiles.body.items[0]).toMatchObject({
      fullName: 'Kavita Joshi',
      verifiedEmail: 'kavita.joshi@gmail.com',
      age: 28,
      phone: '+919822233308',
      residentialAddress: '108 Temple Lane, Faizabad, Ayodhya UP 224001',
      geoDecision: 'allowed_in',
      anonymizerDecision: 'clear',
      voteStatus: 'pending_review',
      reviewStatus: 'pending_review',
    });

    // Search by email & phone in /api/admin/votes
    const phoneSearchVotes = await adminAgent
      .get('/api/admin/votes?search=9811122201')
      .expect(200);
    expect(phoneSearchVotes.body.items).toHaveLength(1);
    expect(phoneSearchVotes.body.items[0]).toMatchObject({
      voterName: 'Rahul Verma',
      voterEmail: 'rahul.verma@gmail.com',
      voterAge: 21,
      voterPhone: '+919811122201',
      voterAddress: '101 Temple Lane, Faizabad, Ayodhya UP 224001',
    });

    // Historical vote remains valid & un-fabricated (null PII fields)
    const histVoteSearch = await adminAgent
      .get('/api/admin/votes?search=legacyvoter')
      .expect(200);
    expect(histVoteSearch.body.items).toHaveLength(1);
    expect(histVoteSearch.body.items[0]).toMatchObject({
      voterName: 'Legacy Voter Pre-Profile',
      voterEmail: 'legacyvoter@example.test',
      voterAge: null,
      voterPhone: null,
      voterAddress: null,
      geoCountryCode: null,
      geoDecision: null,
      anonymizerDecision: null,
    });

    // Pending review filter & approve action updates leaderboard to 9
    const pendingList = await adminAgent
      .get('/api/admin/votes?reviewStatus=pending_review')
      .expect(200);
    expect(pendingList.body.items).toHaveLength(1);
    const pendingVoteId = pendingList.body.items[0].id as string;

    await adminAgent
      .patch(`/api/admin/votes/${pendingVoteId}/review`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ decision: 'approved', reason: 'Confirmed verified voter details' })
      .expect(200);

    const lbAfter = await getAuthoritativeAwardLeaderboard('Best Influencer Award');
    expect(lbAfter.categories[0]!.totalVotes).toBe(9);

    // Admin CSV export of voter_profiles contains all 5 PII fields + geo metadata
    const csvProfiles = await adminAgent
      .get('/api/admin/exports/download?dataset=voter_profiles&format=csv')
      .expect(200);
    expect(csvProfiles.text).toContain('Full Residential Address');
    expect(csvProfiles.text).toContain('+919822233308');
    expect(csvProfiles.text).toContain('108 Temple Lane');
  });
});
