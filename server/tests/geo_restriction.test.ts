import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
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
  Vote,
  VoterIdentity,
} from '../src/models/index.js';
import {
  MaxMindGeoLite2CountryVerifier,
  ServerAnonymizerDetector,
  assertGeoIpReadyForServer,
  evaluateVoterLocationAndPrivacy,
  verifyGeoIpDatabaseIntegrity,
} from '../src/services/geoLocation.service.js';
import type {
  GoogleTokenVerifier,
  VerifiedGoogleIdentity,
} from '../src/services/googleAuth.service.js';
import type { TurnstileVerifier } from '../src/services/turnstile.service.js';
import {
  hashPassword,
  hmacSha256,
  isPublicRoutableIp,
} from '../src/utils/crypto.js';
import { buildTestMmdbBuffer } from './helpers/mmdbTestBuilder.js';

function buildEnv(
  uri: string,
  overrides: Record<string, string | undefined> = {}
): AppEnv {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '5001',
    CLIENT_ORIGIN: 'https://ayodhya-mahotsav.netlify.app',
    TRUST_PROXY: '1',
    MONGODB_URI: uri,
    MONGODB_DB_NAME: 'ayodhya_geo_test',
    STAFF_JWT_SECRET: 'staff-jwt-secret-key-min-32-characters-001',
    VOTER_JWT_SECRET: 'voter-jwt-secret-key-min-32-characters-002',
    COOKIE_SECRET: 'cookie-secret-key-min-32-characters-003',
    CSRF_SECRET: 'csrf-secret-key-min-32-characters-004',
    VOTER_IDENTITY_HMAC_SECRET: 'voter-identity-hmac-min-32-characters-005',
    ACCESS_CODE_HMAC_SECRET: 'access-code-hmac-min-32-characters-006',
    DEVICE_HMAC_SECRET: 'device-hmac-secret-min-32-characters-007',
    IP_HASH_SALT: 'ip-hash-salt-secret-min-32-characters-008',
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

describe('India-only geo-restriction and anonymizer detection', () => {
  let replSet: MongoMemoryReplSet;
  let mongoUri: string;
  let tmpDir: string;
  let countryDbPath: string;
  let anonymizerDbPath: string;
  let blocklistPath: string;

  const turnstileOk: TurnstileVerifier = { verify: async () => true };

  const dynamicGoogleVerifier: GoogleTokenVerifier = {
    async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
      return {
        sub: `geo-sub:${idToken}`,
        email: `${idToken.replace(/[^a-z0-9]/gi, '')}@voter.test`,
        name: `Geo Voter ${idToken}`,
        emailVerified: true,
      };
    },
  };

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    mongoUri = replSet.getUri('ayodhya_geo_test');
    await mongoose.connect(mongoUri);

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ayodhya-geo-'));
    countryDbPath = path.join(tmpDir, 'GeoLite2-Country.mmdb');
    anonymizerDbPath = path.join(tmpDir, 'GeoIP2-Anonymous-IP.mmdb');
    blocklistPath = path.join(tmpDir, 'anonymizer-blocklist.txt');

    // Genuine binary MaxMind DB files constructed for IPv4 + IPv6 test CIDRs
    const countryBuf = buildTestMmdbBuffer({
      databaseType: 'GeoLite2-Country',
      entries: [
        { cidr: '49.36.0.0/16', record: { country: { iso_code: 'IN' } } },
        { cidr: '49.37.0.0/16', record: { country: { iso_code: 'IN' } } },
        { cidr: '49.38.0.0/16', record: { country: { iso_code: 'IN' } } },
        { cidr: '49.39.0.0/16', record: { country: { iso_code: 'IN' } } },
        { cidr: '49.40.0.0/16', record: { country: { iso_code: 'IN' } } },
        { cidr: '106.215.0.0/16', record: { country: { iso_code: 'IN' } } },
        { cidr: '2405:201::/32', record: { country: { iso_code: 'IN' } } },
        { cidr: '8.8.8.0/24', record: { country: { iso_code: 'US' } } },
        { cidr: '2001:4860::/32', record: { country: { iso_code: 'US' } } },
        // Registered country IN ONLY (no country field) must NOT pass as IN
        {
          cidr: '199.19.10.0/24',
          record: { registered_country: { iso_code: 'IN' } },
        },
      ],
    });
    await fs.writeFile(countryDbPath, countryBuf);

    const anonBuf = buildTestMmdbBuffer({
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
        {
          cidr: '49.39.0.0/16',
          record: {
            is_anonymous: true,
            is_anonymous_vpn: false,
            is_hosting_provider: true,
            is_public_proxy: false,
            is_residential_proxy: false,
            is_tor_exit_node: false,
          },
        },
      ],
    });
    await fs.writeFile(anonymizerDbPath, anonBuf);

    await fs.writeFile(
      blocklistPath,
      [
        '# Sample local anonymizer feeds',
        'tor:49.37.1.5',
        'proxy:49.40.0.0/16',
      ].join('\n'),
      'utf8'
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
      Influencer.deleteMany({}),
      Vote.deleteMany({}),
      VoterIdentity.deleteMany({}),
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

  async function seedAdminAndParticipants(adminId?: mongoose.Types.ObjectId) {
    const admin = await Admin.create({
      ...(adminId ? { _id: adminId } : {}),
      email: 'owner@ayodhya.test',
      name: 'Owner Admin',
      passwordHash: await hashPassword('OwnerPass#2026Strong'),
      role: 'admin',
      isActive: true,
    });

    const p1 = await Influencer.create({
      fullName: 'Aarav Shastri',
      slug: 'aarav-shastri-geo',
      awardCategory: 'Best Influencer Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/aarav.jpg',
      instagramUrl: 'https://instagram.com/aaravshastri',
      email: 'aarav@example.test',
      phone: '+919876543210',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      createdById: admin._id,
      createdByRole: 'admin',
      approvedByAdminId: admin._id,
      approvedAt: new Date(),
    });

    const p2 = await Influencer.create({
      fullName: 'Diya Mishra',
      slug: 'diya-mishra-geo',
      awardCategory: 'Best Vlogger Award',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/diya.jpg',
      instagramUrl: 'https://instagram.com/diyamishra',
      email: 'diya@example.test',
      phone: '+919876543211',
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      createdById: admin._id,
      createdByRole: 'admin',
      approvedByAdminId: admin._id,
      approvedAt: new Date(),
    });

    return { admin, p1, p2 };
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

  it('rejects private/loopback/reserved/invalid IPs via isPublicRoutableIp and fails closed when GeoLite2 MMDB is missing', async () => {
    expect(isPublicRoutableIp('49.36.128.45')).toBe(true);
    expect(isPublicRoutableIp('2405:201:4000::55')).toBe(true);
    expect(isPublicRoutableIp('8.8.8.8')).toBe(true);

    expect(isPublicRoutableIp('127.0.0.1')).toBe(false);
    expect(isPublicRoutableIp('::1')).toBe(false);
    expect(isPublicRoutableIp('10.0.0.1')).toBe(false);
    expect(isPublicRoutableIp('172.16.0.1')).toBe(false);
    expect(isPublicRoutableIp('192.168.1.50')).toBe(false);
    expect(isPublicRoutableIp('100.64.10.2')).toBe(false);
    expect(isPublicRoutableIp('169.254.1.1')).toBe(false);
    expect(isPublicRoutableIp('fc00::1')).toBe(false);
    expect(isPublicRoutableIp('fe80::1')).toBe(false);
    expect(isPublicRoutableIp('unknown')).toBe(false);
    expect(isPublicRoutableIp('')).toBe(false);
    expect(isPublicRoutableIp('not-an-ip')).toBe(false);

    const missingVerifier = new MaxMindGeoLite2CountryVerifier(
      path.join(tmpDir, 'does-not-exist.mmdb')
    );
    expect(await missingVerifier.isAvailable()).toBe(false);
    const unavailableRes = await missingVerifier.verifyCountry('49.36.128.45');
    expect(unavailableRes).toMatchObject({
      status: 'unavailable',
      countryCode: null,
      decision: 'blocked_unverified',
    });

    const missingAnon = new ServerAnonymizerDetector({});
    expect(await missingAnon.isAvailable()).toBe(false);
    const anonRes = await missingAnon.detect('49.36.128.45');
    expect(anonRes).toMatchObject({
      status: 'unavailable',
      isAnonymizer: false,
      provider: 'none',
    });

    // Registered country IN without country.isoCode still fails closed
    const liveGeo = new MaxMindGeoLite2CountryVerifier(countryDbPath);
    const regOnly = await liveGeo.verifyCountry('199.19.10.5');
    expect(regOnly).toMatchObject({
      status: 'unresolved',
      countryCode: null,
      decision: 'blocked_unverified',
    });
  });

  it('allows Indian IPv4 and IPv6 voters behind signed Netlify proxy and preserves global 1-vote rule', async () => {
    const proxySecret = 'signed-netlify-proxy-secret-min-32-chars-01';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
      ANONYMIZER_MMDB_PATH: anonymizerDbPath,
      ANONYMIZER_BLOCKLIST_PATH: blocklistPath,
    });
    const { p1, p2 } = await seedAdminAndParticipants();
    const app = createApp(env, {
      googleTokenVerifier: dynamicGoogleVerifier,
      turnstileVerifier: turnstileOk,
    });

    // Public profile endpoint stays CDN-cacheable & geo-agnostic; device-context is no-store
    const publicProfileRes = await request(app)
      .get(`/api/public/influencers/${p1.slug}`)
      .expect(200);
    expect(publicProfileRes.headers['cache-control']).toContain('public');

    // 1. Indian IPv4 succeeds
    const in4Agent = request.agent(app);
    const in4Headers = signNetlifyIp(proxySecret, '49.36.128.45');
    const ctx4 = await in4Agent
      .get('/api/voter/device-context')
      .set(in4Headers)
      .expect(200);
    expect(ctx4.headers['cache-control']).toBe('no-store');
    expect(ctx4.body.geo).toEqual({
      votingAllowed: true,
      code: 'OK',
      message: 'Location verified for voting in India.',
    });
    expect(JSON.stringify(ctx4.body)).not.toContain('49.36.128.45');

    const csrf4 = await getCsrf(in4Agent);
    await in4Agent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrf4)
      .set(in4Headers)
      .send({ idToken: 'in-ipv4-voter' })
      .expect(200);

    await in4Agent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf4)
      .set(in4Headers)
      .send({
        fullName: 'Geo Voter IN IPv4',
        age: 26,
        residentialAddress: '10 Civil Lines, Ayodhya, UP 224001',
        phone: '+919876543220',
      })
      .expect(201);

    const vote4Res = await in4Agent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf4)
      .set(in4Headers)
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(201);
    expect(vote4Res.body.vote.reviewStatus).toBe('approved');

    // Same Indian voter cannot vote again even from another Indian IP or participant
    const secondAttempt = await in4Agent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf4)
      .set(signNetlifyIp(proxySecret, '49.36.200.99'))
      .send({ influencerSlug: p2.slug, turnstileToken: 'valid-turnstile' })
      .expect(409);
    expect(secondAttempt.body.error.code).toBe('ALREADY_VOTED');

    // 2. Indian IPv6 succeeds
    const in6Agent = request.agent(app);
    const in6Headers = signNetlifyIp(proxySecret, '2405:201:4000::55');
    const csrf6 = await getCsrf(in6Agent);
    await in6Agent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrf6)
      .set(in6Headers)
      .send({ idToken: 'in-ipv6-voter' })
      .expect(200);

    await in6Agent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf6)
      .set(in6Headers)
      .send({
        fullName: 'Geo Voter IN IPv6',
        age: 28,
        residentialAddress: '11 Ram Path, Ayodhya, UP 224001',
        phone: '+919876543221',
      })
      .expect(201);

    await in6Agent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf6)
      .set(in6Headers)
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(201);

    expect((await Influencer.findById(p1._id).lean())!.voteCount).toBe(2);
    const storedVotes = await Vote.find({}).sort({ votedAt: 1 }).lean();
    expect(storedVotes).toHaveLength(2);
    expect(storedVotes[0]).toMatchObject({
      geoCountryCode: 'IN',
      geoDecision: 'allowed_in',
      anonymizerDecision: 'clear',
    });
    expect(storedVotes[1]).toMatchObject({
      geoCountryCode: 'IN',
      geoDecision: 'allowed_in',
      anonymizerDecision: 'clear',
    });
  });

  it('rejects foreign IPs, VPN/Tor/proxy/hosting IPs, unknown IPs, private IPs, and spoofed country/XFF headers without creating VoterIdentity', async () => {
    const proxySecret = 'signed-netlify-proxy-secret-min-32-chars-02';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
      ANONYMIZER_MMDB_PATH: anonymizerDbPath,
      ANONYMIZER_BLOCKLIST_PATH: blocklistPath,
    });
    const { p1 } = await seedAdminAndParticipants();
    const app = createApp(env, {
      googleTokenVerifier: dynamicGoogleVerifier,
      turnstileVerifier: turnstileOk,
    });

    const attemptVote = async (
      idToken: string,
      headers: Record<string, string>
    ) => {
      const agent = request.agent(app);
      const csrf = await getCsrf(agent);
      await agent
        .post('/api/auth/google/verify')
        .set('X-CSRF-Token', csrf)
        .set(headers)
        .send({ idToken })
        .expect(200);

      const precheck = await agent.get('/api/voter/device-context').set(headers).expect(200);
      const res = await agent
        .post('/api/votes')
        .set('X-CSRF-Token', csrf)
        .set(headers)
        .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' });
      return { precheck: precheck.body.geo, res };
    };

    // 1. Foreign IPv4 (US) + forged country/XFF headers ignored!
    const forgedForeign = await attemptVote('foreign-us-v4', {
      ...signNetlifyIp(proxySecret, '8.8.8.8'),
      'CF-IPCountry': 'IN',
      'X-Country': 'IN',
      'X-Appengine-Country': 'IN',
      'X-Forwarded-For': '49.36.10.10, 127.0.0.1',
    });
    expect(forgedForeign.precheck).toMatchObject({
      votingAllowed: false,
      code: 'VOTING_COUNTRY_NOT_ALLOWED',
    });
    expect(forgedForeign.res.status).toBe(403);
    expect(forgedForeign.res.body.error.code).toBe('VOTING_COUNTRY_NOT_ALLOWED');
    expect(forgedForeign.res.body.error.message).not.toMatch(/8\.8\.8\.8|GeoLite2|US/);

    // 2. Foreign IPv6 (US)
    const foreignV6 = await attemptVote(
      'foreign-us-v6',
      signNetlifyIp(proxySecret, '2001:4860::8888')
    );
    expect(foreignV6.res.status).toBe(403);
    expect(foreignV6.res.body.error.code).toBe('VOTING_COUNTRY_NOT_ALLOWED');

    // 3. Forged x-nf-sign & spoofed left-chain X-Forwarded-For fall back to trusted proxy rightmost hop (127.0.0.1 -> fail closed 503; 8.8.8.8 -> 403)
    const forgedJwt = jwt.sign(
      { iss: 'netlify', site_url: 'https://ayodhya-mahotsav.netlify.app' },
      'wrong-secret-000000000000000000000000',
      { algorithm: 'HS256', expiresIn: '2m' }
    );
    const spoofedSig = await attemptVote('spoofed-nf-sig', {
      'x-nf-sign': forgedJwt,
      'x-nf-client-connection-ip': '49.36.128.45',
      'X-Forwarded-For': '49.36.128.45, 127.0.0.1',
    });
    expect(spoofedSig.res.status).toBe(503);
    expect(spoofedSig.res.body.error.code).toBe('VOTING_LOCATION_UNVERIFIED');

    const spoofedWithForeignEdge = await attemptVote('spoofed-xff-foreign-hop', {
      'x-nf-sign': forgedJwt,
      'x-nf-client-connection-ip': '49.36.128.45',
      'X-Forwarded-For': '49.36.128.45, 8.8.8.8',
    });
    expect(spoofedWithForeignEdge.res.status).toBe(403);
    expect(spoofedWithForeignEdge.res.body.error.code).toBe(
      'VOTING_COUNTRY_NOT_ALLOWED'
    );

    // 4. Known VPN & Hosting MMDB IPs in India CIDR -> blocked as VOTING_ANONYMIZER_NOT_ALLOWED
    const vpnAttempt = await attemptVote(
      'vpn-in-voter-tok',
      signNetlifyIp(proxySecret, '49.38.15.20')
    );
    expect(vpnAttempt.precheck).toMatchObject({
      votingAllowed: false,
      code: 'VOTING_ANONYMIZER_NOT_ALLOWED',
    });
    expect(vpnAttempt.res.status).toBe(403);
    expect(vpnAttempt.res.body.error.code).toBe('VOTING_ANONYMIZER_NOT_ALLOWED');

    const hostingAttempt = await attemptVote(
      'hosting-in-voter-tok',
      signNetlifyIp(proxySecret, '49.39.10.10')
    );
    expect(hostingAttempt.res.status).toBe(403);
    expect(hostingAttempt.res.body.error.code).toBe('VOTING_ANONYMIZER_NOT_ALLOWED');

    // 5. Known Tor / Proxy blocklist IPs -> blocked as VOTING_ANONYMIZER_NOT_ALLOWED
    const torAttempt = await attemptVote(
      'tor-in-voter-tok',
      signNetlifyIp(proxySecret, '49.37.1.5')
    );
    expect(torAttempt.res.status).toBe(403);
    expect(torAttempt.res.body.error.code).toBe('VOTING_ANONYMIZER_NOT_ALLOWED');

    const proxyAttempt = await attemptVote(
      'proxy-in-voter-tok',
      signNetlifyIp(proxySecret, '49.40.2.3')
    );
    expect(proxyAttempt.res.status).toBe(403);
    expect(proxyAttempt.res.body.error.code).toBe('VOTING_ANONYMIZER_NOT_ALLOWED');

    // 6. Unknown public IP (not in MMDB) -> fails closed 503 VOTING_LOCATION_UNVERIFIED
    const unknownPublic = await attemptVote(
      'unknown-public',
      signNetlifyIp(proxySecret, '122.160.1.5')
    );
    expect(unknownPublic.res.status).toBe(503);
    expect(unknownPublic.res.body.error.code).toBe('VOTING_LOCATION_UNVERIFIED');

    // 7. Private RFC 1918 IP -> fails closed 503 VOTING_LOCATION_UNVERIFIED
    const privateAttempt = await attemptVote(
      'private-rfc1918',
      signNetlifyIp(proxySecret, '10.20.30.40')
    );
    expect(privateAttempt.res.status).toBe(503);
    expect(privateAttempt.res.body.error.code).toBe('VOTING_LOCATION_UNVERIFIED');

    // CRITICAL: Zero VoterIdentity, Zero Vote, Zero DeviceRiskRecord, unchanged voteCount
    expect(await VoterIdentity.countDocuments({})).toBe(0);
    expect(await Vote.countDocuments({})).toBe(0);
    expect(await DeviceRiskRecord.countDocuments({})).toBe(0);
    expect((await Influencer.findById(p1._id).lean())!.voteCount).toBe(0);

    // Blocked audit events logged with ipHash and NO raw IP
    const blockedAudits = await AuditLog.find({
      action: mongoose.trusted({
        $in: [
          'VOTE_GEO_BLOCKED',
          'VOTE_ANONYMIZER_BLOCKED',
          'VOTE_GEO_UNVERIFIED_BLOCKED',
        ],
      }),
    }).lean();
    expect(blockedAudits.length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(blockedAudits)).not.toMatch(/8\.8\.8\.8|49\.38\.15\.20|49\.37\.1\.5|10\.20\.30\.40/);
  });

  it('enforces India check cleanly and records anonymizerDecision=unavailable when privacy feeds are unconfigured, and does not falsely block Indian CGNAT shared IPs', async () => {
    const proxySecret = 'signed-netlify-proxy-secret-min-32-chars-03';
    // Notice NO ANONYMIZER_MMDB_PATH and NO ANONYMIZER_BLOCKLIST_PATH configured
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
    });
    const { p1 } = await seedAdminAndParticipants();
    const app = createApp(env, {
      googleTokenVerifier: dynamicGoogleVerifier,
      turnstileVerifier: turnstileOk,
    });

    const healthRes = await request(app).get('/api/health').expect(200);
    expect(healthRes.body.integrations).toMatchObject({
      geoRestrictionEnabled: true,
      geoRestrictionCountry: 'IN',
      geoIpDatabaseAvailable: true,
      anonymizerDetectionAvailable: false,
    });

    // Foreign IP is still strictly rejected even without anonymizer dataset
    const usAgent = request.agent(app);
    const usCsrf = await getCsrf(usAgent);
    await usAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', usCsrf)
      .set(signNetlifyIp(proxySecret, '8.8.8.8'))
      .send({ idToken: 'us-without-anon' })
      .expect(200);
    const usVote = await usAgent
      .post('/api/votes')
      .set('X-CSRF-Token', usCsrf)
      .set(signNetlifyIp(proxySecret, '8.8.8.8'))
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(403);
    expect(usVote.body.error.code).toBe('VOTING_COUNTRY_NOT_ALLOWED');

    // Legitimate Indian mobile CGNAT/shared public IPv4 (106.215.5.10) allows 3 distinct accounts normally
    for (let i = 1; i <= 3; i += 1) {
      const mobileAgent = request.agent(app);
      const mobileCsrf = await getCsrf(mobileAgent);
      const mobileHeaders = signNetlifyIp(proxySecret, '106.215.5.10');
      await mobileAgent
        .post('/api/auth/google/verify')
        .set('X-CSRF-Token', mobileCsrf)
        .set(mobileHeaders)
        .send({ idToken: `in-cgnat-voter-${i}` })
        .expect(200);

      await mobileAgent
        .post('/api/voter/profile')
        .set('X-CSRF-Token', mobileCsrf)
        .set(mobileHeaders)
        .send({
          fullName: `CGNAT Voter ${i}`,
          age: 20 + i,
          residentialAddress: `Block ${i}, Saryu Nagar, Ayodhya, UP 224001`,
          phone: `+91987654323${i}`,
        })
        .expect(201);

      const res = await mobileAgent
        .post('/api/votes')
        .set('X-CSRF-Token', mobileCsrf)
        .set(mobileHeaders)
        .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
        .expect(201);
      expect(res.body.vote.reviewStatus).toBe('approved');
    }

    const recordedVotes = await Vote.find({}).lean();
    expect(recordedVotes).toHaveLength(3);
    for (const v of recordedVotes) {
      expect(v.geoCountryCode).toBe('IN');
      expect(v.geoDecision).toBe('allowed_in');
      // Never pretend VPN detection passed when privacy feeds are unavailable
      expect(v.anonymizerDecision).toBe('unavailable');
      expect(v.geoCheckedAt).toBeInstanceOf(Date);
    }
  });

  it('preserves historical votes without fabricated country data and surfaces geo telemetry in /admin/votes, /admin/device-risks, /admin/overview, and CSV exports', async () => {
    const proxySecret = 'signed-netlify-proxy-secret-min-32-chars-04';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
      ANONYMIZER_MMDB_PATH: anonymizerDbPath,
    });
    const { p1 } = await seedAdminAndParticipants();

    // Seed historical vote BEFORE geo fields existed (must stay null, never fabricated as IN)
    const histVid = new mongoose.Types.ObjectId();
    const histVoteId = new mongoose.Types.ObjectId();
    const pastTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await VoterIdentity.create({
      _id: histVid,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'hist-geo-sub'),
      emailHash: hmacSha256(env.voterIdentityHmacSecret, 'hist@voter.test'),
      hasVoted: true,
      votedAt: pastTime,
      voteId: histVoteId,
      deviceRiskScore: 0,
    });
    await Vote.collection.insertOne({
      _id: histVoteId,
      voterIdentityId: histVid,
      googleSubHash: hmacSha256(env.voterIdentityHmacSecret, 'hist-geo-sub'),
      voterName: 'Historical Pre-Geo Voter',
      voterEmail: 'hist@voter.test',
      influencerId: p1._id,
      influencerNameSnapshot: p1.fullName,
      deviceRecordId: null,
      turnstileVerifiedAt: pastTime,
      votedAt: pastTime,
      deletedAt: null,
    });
    await Influencer.updateOne({ _id: p1._id }, { $set: { voteCount: 1 } });

    const app = createApp(env, {
      googleTokenVerifier: dynamicGoogleVerifier,
      turnstileVerifier: turnstileOk,
    });

    // Submit 1 blocked foreign vote and 1 valid IN vote
    const usAgent = request.agent(app);
    const usCsrf = await getCsrf(usAgent);
    await usAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', usCsrf)
      .set(signNetlifyIp(proxySecret, '8.8.8.8'))
      .send({ idToken: 'blocked-us' })
      .expect(200);
    await usAgent
      .post('/api/votes')
      .set('X-CSRF-Token', usCsrf)
      .set(signNetlifyIp(proxySecret, '8.8.8.8'))
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(403);

    const inAgent = request.agent(app);
    const inCsrf = await getCsrf(inAgent);
    await inAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', inCsrf)
      .set(signNetlifyIp(proxySecret, '49.36.50.10'))
      .send({ idToken: 'new-in-voter' })
      .expect(200);
    await inAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', inCsrf)
      .set(signNetlifyIp(proxySecret, '49.36.50.10'))
      .send({
        fullName: 'Geo Voter New IN',
        age: 31,
        residentialAddress: '18 Station Road, Ayodhya, UP 224001',
        phone: '+919876543240',
      })
      .expect(201);
    await inAgent
      .post('/api/votes')
      .set('X-CSRF-Token', inCsrf)
      .set(signNetlifyIp(proxySecret, '49.36.50.10'))
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(201);

    // Admin login and inspect /admin/votes, /admin/device-risks, /admin/overview, /admin/exports
    const adminAgent = request.agent(app);
    const adminCsrf = await getCsrf(adminAgent);
    await adminAgent
      .post('/api/auth/staff/login')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: 'owner@ayodhya.test', password: 'OwnerPass#2026Strong' })
      .expect(200);

    const overviewRes = await adminAgent.get('/api/admin/overview').expect(200);
    expect(overviewRes.body.metrics.totalVotes).toBe(2);
    expect(overviewRes.body.metrics.blockedGeoAttempts).toBe(1);

    const votesRes = await adminAgent.get('/api/admin/votes').expect(200);
    const newVoteItem = votesRes.body.items.find(
      (i: { voterEmail: string }) => i.voterEmail === 'newinvoter@voter.test'
    );
    const histVoteItem = votesRes.body.items.find(
      (i: { voterEmail: string }) => i.voterEmail === 'hist@voter.test'
    );
    expect(newVoteItem).toMatchObject({
      geoCountryCode: 'IN',
      geoDecision: 'allowed_in',
      anonymizerDecision: 'clear',
    });
    expect(typeof newVoteItem.geoCheckedAt).toBe('string');
    expect(histVoteItem).toMatchObject({
      geoCountryCode: null,
      geoDecision: null,
      anonymizerDecision: null,
      geoCheckedAt: null,
    });

    const riskRes = await adminAgent.get('/api/admin/device-risks').expect(200);
    expect(riskRes.body.items[0]).toMatchObject({
      geoCountryCode: 'IN',
      geoDecision: 'allowed_in',
      anonymizerDecision: 'clear',
    });

    const csvRes = await adminAgent
      .get('/api/admin/exports/download?dataset=votes&format=csv')
      .expect(200);
    expect(csvRes.text).toContain('Country Code');
    expect(csvRes.text).toContain('Geo Decision');
    expect(csvRes.text).toContain('Anonymizer Check');
    expect(csvRes.text).toContain('allowed_in');

    // Direct helper fail-closed check when GeoLite2 DB disappears dynamically
    const dynamicMissingVerifier = new MaxMindGeoLite2CountryVerifier(
      path.join(tmpDir, 'nonexistent.mmdb')
    );
    const failClosedEval = await evaluateVoterLocationAndPrivacy({
      rawIp: '49.36.128.45',
      geoVerifier: dynamicMissingVerifier,
      anonymizerDetector: new ServerAnonymizerDetector({}),
    });
    expect(failClosedEval.allowed).toBe(false);
    expect(failClosedEval.httpStatus).toBe(503);
    expect(failClosedEval.errorCode).toBe('VOTING_LOCATION_UNVERIFIED');
  });

  it('verifies real visitor IP passes even over foreign Netlify/Render proxy egress IP when x-nf-sign matches, while rejecting unsigned/forged proxy hops', async () => {
    const proxySecret = 'signed-netlify-proxy-secret-min-32-chars-05';
    const env = buildEnv(mongoUri, {
      NETLIFY_PROXY_SECRET: proxySecret,
      GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
      ANONYMIZER_MMDB_PATH: anonymizerDbPath,
    });
    const { p1 } = await seedAdminAndParticipants();
    const app = createApp(env, {
      googleTokenVerifier: dynamicGoogleVerifier,
      turnstileVerifier: turnstileOk,
    });

    // Simulate US Netlify edge / proxy egress IP (`8.8.8.8`) as the trusted hop (`req.ip` when trustProxy=1)
    const validAgent = request.agent(app);
    const csrf1 = await getCsrf(validAgent);
    await validAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrf1)
      .set(signNetlifyIp(proxySecret, '49.36.128.45'))
      .set('X-Forwarded-For', '8.8.8.8')
      .send({ idToken: 'in-over-us-proxy' })
      .expect(200);

    await validAgent
      .post('/api/voter/profile')
      .set('X-CSRF-Token', csrf1)
      .set(signNetlifyIp(proxySecret, '49.36.128.45'))
      .set('X-Forwarded-For', '8.8.8.8')
      .send({
        fullName: 'Proxy Verified Voter',
        age: 27,
        residentialAddress: '25 Nayaghat Marg, Ayodhya, UP 224001',
        phone: '+919876543241',
      })
      .expect(201);

    // Must resolve verified Indian visitor IP 49.36.128.45 instead of proxy egress IP 8.8.8.8
    const precheckOk = await validAgent
      .get('/api/voter/device-context')
      .set(signNetlifyIp(proxySecret, '49.36.128.45'))
      .set('X-Forwarded-For', '8.8.8.8')
      .expect(200);
    expect(precheckOk.body.geo).toMatchObject({
      votingAllowed: true,
      code: 'OK',
    });

    await validAgent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf1)
      .set(signNetlifyIp(proxySecret, '49.36.128.45'))
      .set('X-Forwarded-For', '8.8.8.8')
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(201);

    // Unsigned or wrong-secret proxy request over US proxy egress with spoofed XFF falls back to US proxy IP -> blocked 403!
    const badAgent = request.agent(app);
    const csrf2 = await getCsrf(badAgent);
    await badAgent
      .post('/api/auth/google/verify')
      .set('X-CSRF-Token', csrf2)
      .send({ idToken: 'forged-over-us-proxy' })
      .expect(200);

    const unsignedRes = await badAgent
      .post('/api/votes')
      .set('X-CSRF-Token', csrf2)
      .set('X-Forwarded-For', '49.36.128.45, 8.8.8.8')
      .set('x-nf-client-connection-ip', '49.36.128.45')
      .send({ influencerSlug: p1.slug, turnstileToken: 'valid-turnstile' })
      .expect(403);
    expect(unsignedRes.body.error.code).toBe('VOTING_COUNTRY_NOT_ALLOWED');
  });

  it('enforces deployment & startup failure when GeoLite2 MMDB or MaxMind credentials are missing and validates MMDB integrity via CLI', async () => {
    // 1. Direct verifyGeoIpDatabaseIntegrity fails cleanly on missing, empty, or wrong-schema MMDB
    await expect(
      verifyGeoIpDatabaseIntegrity({ dbPath: path.join(tmpDir, 'missing.mmdb') })
    ).rejects.toThrow(/missing/i);

    await expect(
      verifyGeoIpDatabaseIntegrity({ dbPath: anonymizerDbPath })
    ).rejects.toThrow();

    // Passes cleanly on valid Country MMDB (IPv4 IN, IPv6 IN, US blocked, private blocked)
    const report = await verifyGeoIpDatabaseIntegrity({ dbPath: countryDbPath });
    expect(report).toMatchObject({
      ok: true,
      inIpv4Decision: 'allowed_in',
      inIpv6Decision: 'allowed_in',
      foreignCountryCode: 'US',
      foreignDecision: 'blocked_non_in',
      privateIpDecision: 'blocked_unverified',
    });

    // 2. Production startup guard refuses to boot cleanly if MMDB is missing in NODE_ENV=production
    const prodMissingEnv = buildEnv(mongoUri, {
      NODE_ENV: 'production',
      CLIENT_ORIGIN: 'https://ayodhya-mahotsav.netlify.app',
      VOTER_PII_ENCRYPTION_KEY:
        '1f2e3d4c5b6a79887766554433221100fedcba98765432100123456789abcdef',
      GEOLITE2_COUNTRY_DB_PATH: path.join(tmpDir, 'missing-prod.mmdb'),
    });
    await expect(assertGeoIpReadyForServer(prodMissingEnv)).rejects.toThrow(
      /Required GeoLite2 Country database is missing/i
    );

    const execFileAsync = promisify(execFile);
    const tsxCli = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');

    // 3. geoip:update fails deployment loudly (exit code !== 0) when MaxMind credentials are unset
    let downloadExitCode = 0;
    try {
      await execFileAsync(process.execPath, [tsxCli, 'src/scripts/downloadGeoLite2.ts'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          MAXMIND_ACCOUNT_ID: '',
          MAXMIND_LICENSE_KEY: '',
          GEOLITE2_COUNTRY_DB_PATH: path.join(tmpDir, 'should-not-create.mmdb'),
        },
      });
    } catch (err) {
      downloadExitCode = (err as { code?: number }).code ?? 1;
    }
    expect(downloadExitCode).toBeGreaterThan(0);

    // 4. geoip:verify fails deployment loudly when MMDB is missing and passes cleanly when valid MMDB exists
    let verifyFailCode = 0;
    try {
      await execFileAsync(process.execPath, [tsxCli, 'src/scripts/verifyGeoIp.ts'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          GEOLITE2_COUNTRY_DB_PATH: path.join(tmpDir, 'missing-verify.mmdb'),
        },
      });
    } catch (err) {
      verifyFailCode = (err as { code?: number }).code ?? 1;
    }
    expect(verifyFailCode).toBeGreaterThan(0);

    const verifyOkRes = await execFileAsync(
      process.execPath,
      [tsxCli, 'src/scripts/verifyGeoIp.ts'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          GEOLITE2_COUNTRY_DB_PATH: countryDbPath,
        },
      }
    );
    const parsedVerify = JSON.parse(verifyOkRes.stdout);
    expect(parsedVerify).toMatchObject({
      ok: true,
      geoRestrictionEnabled: true,
      geoRestrictionCountry: 'IN',
      geoIpDatabaseAvailable: true,
      inIpv4Decision: 'allowed_in',
      inIpv6Decision: 'allowed_in',
      foreignDecision: 'blocked_non_in',
      privateIpDecision: 'blocked_unverified',
    });
  });
});
