import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const BASE_URL = __ENV.LOAD_TEST_BASE_URL || 'http://127.0.0.1:5000';
const SLUG = __ENV.LOAD_TEST_SLUG || 'sample-creator';
const ALLOW_LIVE = __ENV.ALLOW_STAGING_TARGET === 'true';
const PEAK_VUS = Number(__ENV.PEAK_READ_VUS || 1000); // Set up to 100000 on distributed k6 staging cluster

if (
  (/ayodhya-mahotsav\.(onrender\.com|netlify\.app)/i.test(BASE_URL)) &&
  !ALLOW_LIVE
) {
  throw new Error(
    `Refusing load test against production URL (${BASE_URL}). Target staging or localhost.`
  );
}

const errors5xx = new Rate('http_5xx_rate');
const profileHits = new Counter('profile_reads_total');

export const options = {
  stages: [
    { duration: '30s', target: Math.max(10, Math.floor(PEAK_VUS * 0.1)) },  // Gradual ramp-up
    { duration: '1m', target: Math.max(25, Math.floor(PEAK_VUS * 0.5)) },   // Sustained load
    { duration: '30s', target: PEAK_VUS },                                   // Short peak spike
    { duration: '30s', target: Math.max(10, Math.floor(PEAK_VUS * 0.25)) }, // Recovery
    { duration: '15s', target: 0 },                                          // Ramp-down
  ],
  thresholds: {
    http_req_failed: ['rate<0.02'],
    http_5xx_rate: ['rate<0.005'],
    http_req_duration: ['p(95)<500', 'p(99)<1200'],
  },
};

export default function () {
  const res = http.get(`${BASE_URL}/api/public/influencers/${encodeURIComponent(SLUG)}`, {
    headers: {
      Accept: 'application/json',
      'X-Forwarded-For': `198.51.100.${(__VU % 240) + 1}`,
    },
  });

  profileHits.add(1);
  errors5xx.add(res.status >= 500);

  check(res, {
    'status is 200': (r) => r.status === 200,
    'has cache-control header': (r) =>
      String(r.headers['Cache-Control'] || '').includes('max-age='),
  });

  sleep(0.5);
}
