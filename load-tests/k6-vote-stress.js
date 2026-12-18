import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

/**
 * Isolated STAGING-ONLY vote stress test.
 * Requires a staging server configured with synthetic test Google/Turnstile verifiers.
 * NEVER run against live production.
 */
const BASE_URL = __ENV.LOAD_TEST_BASE_URL || 'http://127.0.0.1:5000';
const SLUG = __ENV.LOAD_TEST_SLUG || 'sample-creator';
const ALLOW_STAGING = __ENV.ALLOW_STAGING_TARGET === 'true';
const PEAK_VOTE_VUS = Number(__ENV.PEAK_VOTE_VUS || 500); // Scale up to 10000 on distributed staging cluster

if (/ayodhya-mahotsav\.(onrender\.com|netlify\.app)/i.test(BASE_URL)) {
  throw new Error('Blocked: automated vote tests must NEVER run against production.');
}
if (!BASE_URL.includes('127.0.0.1') && !BASE_URL.includes('localhost') && !ALLOW_LIVE_CHECK()) {
  throw new Error('Set ALLOW_STAGING_TARGET=true for isolated staging targets.');
}

function ALLOW_LIVE_CHECK() {
  return ALLOW_STAGING;
}

const serverErrors = new Rate('vote_5xx_rate');
const duplicateRejections = new Counter('vote_duplicate_409_count');
const successfulVotes = new Counter('vote_success_201_count');

export const options = {
  scenarios: {
    // Realistic mixed workload: ~85% profile browsers, ~15% vote submissions + duplicate contention
    browse_only_visitors: {
      executor: 'ramping-vus',
      exec: 'browseOnly',
      startVUs: 0,
      stages: [
        { duration: '20s', target: PEAK_VOTE_VUS },
        { duration: '40s', target: PEAK_VOTE_VUS * 2 },
        { duration: '20s', target: 0 },
      ],
    },
    vote_submissions: {
      executor: 'ramping-vus',
      exec: 'submitSyntheticVote',
      startVUs: 0,
      stages: [
        { duration: '20s', target: Math.max(10, Math.floor(PEAK_VOTE_VUS * 0.25)) },
        { duration: '30s', target: PEAK_VOTE_VUS },
        { duration: '20s', target: 0 },
      ],
    },
  },
  thresholds: {
    vote_5xx_rate: ['rate<0.01'],
    http_req_duration: ['p(95)<1500'],
  },
};

export function browseOnly() {
  const res = http.get(`${BASE_URL}/api/public/influencers/${encodeURIComponent(SLUG)}`, {
    headers: { 'X-Forwarded-For': `198.51.101.${(__VU % 240) + 1}` },
  });
  serverErrors.add(res.status >= 500);
  check(res, { 'browse 200': (r) => r.status === 200 });
  sleep(1);
}

export function submitSyntheticVote() {
  const jar = http.cookieJar();
  const fakeIp = `203.0.113.${((__VU * 7 + __ITER) % 240) + 1}`;
  const commonHeaders = {
    'Content-Type': 'application/json',
    'X-Forwarded-For': fakeIp,
  };

  // 1. Fetch CSRF cookie/token
  const csrfRes = http.get(`${BASE_URL}/api/auth/csrf`, { headers: { 'X-Forwarded-For': fakeIp } });
  const csrfToken = csrfRes.json('csrfToken');
  if (!csrfToken) {
    serverErrors.add(1);
    return;
  }

  // 2. Verify synthetic Google ID token (10% intentional duplicate sub pool, 90% unique)
  const isDuplicatePool = __ITER % 10 === 0;
  const subKey = isDuplicatePool
    ? `synthetic-dup-vu-${__VU % 25}`
    : `synthetic-vu-${__VU}-iter-${__ITER}`;

  const authRes = http.post(
    `${BASE_URL}/api/auth/google/verify`,
    JSON.stringify({ idToken: `synthetic:${subKey}` }),
    { headers: { ...commonHeaders, 'X-CSRF-Token': csrfToken } }
  );
  if (authRes.status !== 200) {
    serverErrors.add(authRes.status >= 500);
    return;
  }

  // 3. Submit vote
  const voteRes = http.post(
    `${BASE_URL}/api/votes`,
    JSON.stringify({
      influencerSlug: SLUG,
      turnstileToken: __ENV.SYNTHETIC_TURNSTILE_TOKEN || 'valid-turnstile-token',
    }),
    { headers: { ...commonHeaders, 'X-CSRF-Token': csrfToken } }
  );

  serverErrors.add(voteRes.status >= 500);
  if (voteRes.status === 201) successfulVotes.add(1);
  if (voteRes.status === 409) duplicateRejections.add(1);

  check(voteRes, {
    'vote accepted or blocked duplicate': (r) => r.status === 201 || r.status === 409,
  });

  jar.clear(BASE_URL);
  sleep(0.2);
}
