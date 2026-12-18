process.env.MONGOMS_VERSION = process.env.MONGOMS_VERSION || '8.0.4';

import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const require = createRequire(
  path.resolve('c:/Users/sahil/Desktop/Ayodhya Mahaotsav/server/package.json')
);
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const { createApp } = await import('../server/dist/app.js');
const { connectDatabase, disconnectDatabase } = await import(
  '../server/dist/config/database.js'
);
const { parseEnv } = await import('../server/dist/config/env.js');
const {
  Admin,
  DeviceRiskRecord,
  EventConfiguration,
  Influencer,
  RegistrationAccessCode,
  Vote,
  VoterIdentity,
} = await import('../server/dist/models/index.js');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function runPool(totalTasks, concurrency, workerFn) {
  let nextIdx = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= totalTasks) break;
      await workerFn(idx);
    }
  });
  await Promise.all(workers);
}

function summarizeLatencies(latenciesMs, durationMs, statusCounts) {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const total = latenciesMs.length;
  const sec = durationMs / 1000;
  const status4xx = Object.entries(statusCounts)
    .filter(([code]) => Number(code) >= 400 && Number(code) < 500)
    .reduce((acc, [, n]) => acc + n, 0);
  const status5xx = Object.entries(statusCounts)
    .filter(([code]) => Number(code) >= 500)
    .reduce((acc, [, n]) => acc + n, 0);
  const transportErr = statusCounts.ERR || 0;

  return {
    totalRequests: total,
    durationSec: Number(sec.toFixed(2)),
    rps: Number((total / sec).toFixed(1)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    statusCounts,
    rate4xxPct: Number(((status4xx / Math.max(1, total)) * 100).toFixed(2)),
    rate5xxPct: Number((((status5xx + transportErr) / Math.max(1, total)) * 100).toFixed(2)),
  };
}

async function main() {
  console.error('[bench] Starting MongoMemoryReplSet (8.0.4)...');
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  console.error('[bench] MongoMemoryReplSet ready. Connecting Mongoose...');

  let server;
  try {
    const uri = replSet.getUri();
    await connectDatabase(uri, 'ayodhya_load_benchmark');

    await Promise.all([
      Admin.init(),
      Influencer.init(),
      RegistrationAccessCode.init(),
      Vote.init(),
      VoterIdentity.init(),
      DeviceRiskRecord.init(),
      EventConfiguration.init(),
    ]);

    await EventConfiguration.create({
      key: 'primary',
      eventName: 'Ayodhya Mahotsav Load Benchmark',
      startAt: new Date(Date.now() - 3600_000),
      endAt: new Date(Date.now() + 86400_000),
      timezone: 'Asia/Kolkata',
      isPaused: false,
    });

    const code = await RegistrationAccessCode.create({
      label: 'Benchmark Creator Code',
      codeHash: 'bench-hash-000000000000000000000000000000000000000000000000000',
      codeLast4: '9999',
      status: 'redeemed',
      issuedById: crypto.randomBytes(12).toString('hex'),
      issuedByRole: 'admin',
      expiresAt: new Date(Date.now() + 86400_000),
    });

    const creator = await Influencer.create({
      fullName: 'Benchmark Creator',
      slug: 'benchmark-creator',
      profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/bench.jpg',
      instagramUrl: 'https://instagram.com/benchmark.creator',
      email: 'bench@example.test',
      phone: '+919876543210',
      registrationCodeId: code._id,
      approvalStatus: 'approved',
      isActive: true,
      publicLinkActive: true,
      voteCount: 0,
    });

    const env = parseEnv({
      NODE_ENV: 'development',
      PORT: '5055',
      CLIENT_ORIGIN: 'http://127.0.0.1:5173',
      TRUST_PROXY: '1',
      MONGODB_URI: uri,
      MONGODB_DB_NAME: 'ayodhya_load_benchmark',
      STAFF_JWT_SECRET: 'bench-staff-secret-at-least-32-chars-01',
      VOTER_JWT_SECRET: 'bench-voter-secret-at-least-32-chars-02',
      COOKIE_SECRET: 'bench-cookie-secret-at-least-32-chars-3',
      CSRF_SECRET: 'bench-csrf-secret-at-least-32-chars-004',
      VOTER_IDENTITY_HMAC_SECRET: 'bench-voter-hmac-32-chars-min-0000005',
      ACCESS_CODE_HMAC_SECRET: 'bench-code-hmac-32-chars-min-00000006',
      DEVICE_HMAC_SECRET: 'bench-device-hmac-32-chars-min-000007',
      IP_HASH_SALT: 'bench-ip-hash-salt-32-chars-min-00008',
    });

    const app = createApp(env, {
      googleTokenVerifier: {
        async verifyIdToken(idToken) {
          return {
            sub: idToken,
            email: `${idToken.replace(/[^a-z0-9]/gi, '')}@example.test`,
            name: `Voter ${idToken}`,
            emailVerified: true,
          };
        },
      },
      turnstileVerifier: {
        async verify() {
          return true;
        },
      },
    });

    server = http.createServer(app);
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    server.listen({ port: 0, host: '127.0.0.1', backlog: 2048 });
    await new Promise((resolve) => server.once('listening', resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    console.error(`[bench] Started isolated server at ${baseUrl}`);

    // Warm-up read
    await fetch(`${baseUrl}/api/public/influencers/${creator.slug}`, {
      signal: AbortSignal.timeout(10_000),
    });

    // Scenario 1: Gradual ramp + sustained + spike read-heavy traffic
    const readResults = [];
    for (const stage of [
      { label: 'read_ramp_100_concurrency', total: 1000, concurrency: 100 },
      { label: 'read_sustained_500_concurrency', total: 3000, concurrency: 500 },
      { label: 'read_spike_1000_concurrency', total: 4000, concurrency: 1000 },
    ]) {
      console.error(`[bench] Running ${stage.label}...`);
      const latencies = [];
      const statuses = {};
      const t0 = performance.now();
      await runPool(stage.total, stage.concurrency, async (i) => {
        const fakeIp = `198.51.${Math.floor(i / 250) % 250}.${(i % 250) + 1}`;
        const s0 = performance.now();
        try {
          const res = await fetch(`${baseUrl}/api/public/influencers/${creator.slug}`, {
            headers: { 'X-Forwarded-For': fakeIp },
            signal: AbortSignal.timeout(15_000),
          });
          await res.arrayBuffer();
          statuses[res.status] = (statuses[res.status] || 0) + 1;
        } catch (err) {
          const code = err?.cause?.code || err?.name || 'ERR';
          statuses[`ERR_${code}`] = (statuses[`ERR_${code}`] || 0) + 1;
          statuses.ERR = (statuses.ERR || 0) + 1;
        }
        latencies.push(performance.now() - s0);
      });
      const dt = performance.now() - t0;
      readResults.push({ label: stage.label, concurrency: stage.concurrency, ...summarizeLatencies(latencies, dt, statuses) });
    }

    // Scenario 2: Vote submission stress (distributed fake client IPs + intentional duplicate pool)
    const voteStages = [
      { label: 'votes_sustained_50_concurrency', uniqueCount: 250, dupCount: 50, concurrency: 50 },
      { label: 'votes_spike_150_concurrency', uniqueCount: 450, dupCount: 100, concurrency: 150 },
    ];

    const voteResults = [];
    let globalVoterOffset = 0;

    for (const stage of voteStages) {
      console.error(`[bench] Running ${stage.label}...`);
      const totalJobs = stage.uniqueCount + stage.dupCount;
      const offsetBase = globalVoterOffset;
      globalVoterOffset += stage.uniqueCount;

      const flowLatencies = [];
      const voteOnlyLatencies = [];
      const statuses = {};
      const cpuBefore = process.cpuUsage();
      const t0 = performance.now();

      await runPool(totalJobs, stage.concurrency, async (i) => {
        const fakeIp = `203.0.${Math.floor((offsetBase + i) / 200) % 250}.${((offsetBase + i) % 200) + 1}`;
        const sub =
          i < stage.uniqueCount
            ? `bench-sub-${offsetBase + i}`
            : `bench-sub-${offsetBase + (i % 10)}`; // intentional duplicate race pool

        const s0 = performance.now();
        try {
          const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
            headers: { 'X-Forwarded-For': fakeIp },
            signal: AbortSignal.timeout(15_000),
          });
          const csrfSetCookie = csrfRes.headers.get('set-cookie')?.split(';')[0] ?? '';
          const csrfJson = await csrfRes.json();

          const authRes = await fetch(`${baseUrl}/api/auth/google/verify`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: csrfSetCookie,
              'X-CSRF-Token': csrfJson.csrfToken,
              'X-Forwarded-For': fakeIp,
            },
            body: JSON.stringify({ idToken: sub }),
            signal: AbortSignal.timeout(15_000),
          });
          const authCookies = authRes.headers.getSetCookie
            ? authRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
            : '';

          const v0 = performance.now();
          const voteRes = await fetch(`${baseUrl}/api/votes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: [csrfSetCookie, authCookies].filter(Boolean).join('; '),
              'X-CSRF-Token': csrfJson.csrfToken,
              'X-Forwarded-For': fakeIp,
            },
            body: JSON.stringify({
              influencerSlug: creator.slug,
              turnstileToken: 'valid-turnstile-token',
            }),
            signal: AbortSignal.timeout(20_000),
          });
          await voteRes.arrayBuffer();
          voteOnlyLatencies.push(performance.now() - v0);
          statuses[voteRes.status] = (statuses[voteRes.status] || 0) + 1;
        } catch {
          statuses.ERR = (statuses.ERR || 0) + 1;
        }
        flowLatencies.push(performance.now() - s0);
      });

      const dt = performance.now() - t0;
      const cpuDelta = process.cpuUsage(cpuBefore);
      const sortedVoteOnly = [...voteOnlyLatencies].sort((a, b) => a - b);
      voteResults.push({
        label: stage.label,
        concurrency: stage.concurrency,
        expectedNewVotes: stage.uniqueCount,
        expectedDupAttempts: stage.dupCount,
        cpuUserMs: Math.round(cpuDelta.user / 1000),
        cpuSystemMs: Math.round(cpuDelta.system / 1000),
        voteEndpointLatencyMs: {
          p50Ms: percentile(sortedVoteOnly, 50),
          p95Ms: percentile(sortedVoteOnly, 95),
          p99Ms: percentile(sortedVoteOnly, 99),
        },
        ...summarizeLatencies(flowLatencies, dt, statuses),
      });
    }

    // Scenario 3: Concurrent registration code validations + single-IP auth rate-limit verification
    console.error('[bench] Running concurrent_registration_validation...');
    const regLatencies = [];
    const regStatuses = {};
    const regStart = performance.now();
    await runPool(100, 25, async (i) => {
      const fakeIp = `198.18.0.${(i % 25) + 1}`;
      const r0 = performance.now();
      try {
        const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
          headers: { 'X-Forwarded-For': fakeIp },
          signal: AbortSignal.timeout(10_000),
        });
        const cookie = csrfRes.headers.get('set-cookie')?.split(';')[0] ?? '';
        const { csrfToken } = await csrfRes.json();
        const valRes = await fetch(`${baseUrl}/api/creators/validate-code`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: cookie,
            'X-CSRF-Token': csrfToken,
            'X-Forwarded-For': fakeIp,
          },
          body: JSON.stringify({ accessCode: `BENCH-CODE-${String(i).padStart(4, '0')}` }),
          signal: AbortSignal.timeout(10_000),
        });
        await valRes.arrayBuffer();
        regStatuses[valRes.status] = (regStatuses[valRes.status] || 0) + 1;
      } catch {
        regStatuses.ERR = (regStatuses.ERR || 0) + 1;
      }
      regLatencies.push(performance.now() - r0);
    });
    const regDuration = performance.now() - regStart;

    const rateLimitIp = '198.18.99.99';
    const rlCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: { 'X-Forwarded-For': rateLimitIp },
    });
    const rlCookie = rlCsrfRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    const { csrfToken: rlCsrfToken } = await rlCsrfRes.json();
    let rateLimitedAtAttempt = null;
    for (let attempt = 1; attempt <= 22; attempt += 1) {
      const resp = await fetch(`${baseUrl}/api/creators/validate-code`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: rlCookie,
          'X-CSRF-Token': rlCsrfToken,
          'X-Forwarded-For': rateLimitIp,
        },
        body: JSON.stringify({ accessCode: `RL-CHECK-${attempt}` }),
      });
      await resp.arrayBuffer();
      if (resp.status === 429 && rateLimitedAtAttempt === null) {
        rateLimitedAtAttempt = attempt;
      }
    }

    console.error('[bench] Collecting DB stats...');
    const [totalVotes, totalIdentities, updatedCreator, serverStatus] = await Promise.all([
      Vote.countDocuments({}),
      VoterIdentity.countDocuments({}),
      Influencer.findById(creator._id).lean(),
      Vote.db.db.admin().serverStatus(),
    ]);

    const mem = process.memoryUsage();
    console.log(
      JSON.stringify(
        {
          hostEnv: {
            platform: os.platform(),
            cpus: os.cpus().length,
            nodeVersion: process.version,
          },
          readScenarios: readResults,
          votePipelineScenarios: voteResults,
          registrationValidationScenario: {
            concurrency: 25,
            ...summarizeLatencies(regLatencies, regDuration, regStatuses),
            singleIpRateLimitedAtAttempt: rateLimitedAtAttempt,
          },
          integrityCheck: {
            expectedUniqueVotes: globalVoterOffset,
            actualVotesInDb: totalVotes,
            actualVoterIdentities: totalIdentities,
            actualInfluencerVoteCount: updatedCreator?.voteCount ?? -1,
            duplicatesPreventedExactly:
              totalVotes === globalVoterOffset &&
              totalIdentities === globalVoterOffset &&
              updatedCreator?.voteCount === globalVoterOffset,
          },
          nodeMemoryMb: {
            rss: Math.round(mem.rss / 1024 / 1024),
            heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
          },
          mongoServerMetrics: {
            connectionsCurrent: serverStatus.connections?.current,
            connectionsAvailable: serverStatus.connections?.available,
            opcounters: serverStatus.opcounters,
            transactionsRetried: serverStatus.transactions?.retriedCommandsCount ?? 0,
            transactionsCommitted: serverStatus.transactions?.totalCommitted ?? 0,
            transactionsAborted: serverStatus.transactions?.totalAborted ?? 0,
          },
        },
        null,
        2
      )
    );
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    await disconnectDatabase();
    await replSet.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
