# Ayodhya Mahotsav — Stage 6 Load & Stress Testing

## Safety Rules
- **NEVER run automated vote or spike tests against production (`https://ayodhya-mahotsav.onrender.com` / `https://ayodhya-mahotsav.netlify.app`).**
- Target only `http://127.0.0.1:<port>` or an isolated staging environment configured with synthetic Google/Turnstile test verifiers and a dedicated non-production MongoDB database.

## 1. Local Controlled Benchmark (Node + MongoMemoryReplSet)
Runs completely isolated in-memory (`MongoMemoryReplSet`) with compiled `server/dist` and reports measured RPS, p50/p95/p99 latency, 4xx/5xx rates, duplicate vote enforcement, Node CPU/RAM, and MongoDB `serverStatus()` connection/operation counters:

```bash
cd server && npm run build && cd ..
node load-tests/run-local-benchmark.mjs
```

## 2. Distributed Staging k6 Tests (`k6-public-reads.js`, `k6-vote-stress.js`)
Requires `k6` installed and an isolated staging target:

```bash
# Read-heavy public profile traffic (example: ramp to 1,000 VUs; scale PEAK_READ_VUS up to 100000 across distributed runners)
LOAD_TEST_BASE_URL=http://127.0.0.1:5055 LOAD_TEST_SLUG=<approved-slug> PEAK_READ_VUS=1000 k6 run load-tests/k6-public-reads.js

# Mixed browsing + vote submission stress test against isolated staging
LOAD_TEST_BASE_URL=https://your-staging-api.example.com ALLOW_STAGING_TARGET=true LOAD_TEST_SLUG=<approved-slug> PEAK_VOTE_VUS=500 k6 run load-tests/k6-vote-stress.js
```
