# Ayodhya Mahotsav — Operational Voting, Registration & Admin Platform

Production-oriented voting, participant registration, and administration platform for **Ayodhya Mahotsav** (`18 December 2026 – 6 January 2027`, timezone `Asia/Kolkata`).

---

## Functional Architecture (Three Focused Modules)

This repository intentionally omits any marketing website, public participant directory, comments, likes, feeds, or social networking features. Instead, `client/` and `server/` implement three strict functional modules:

1. **Module 1 — Private Admin Dashboard (`/admin/login`, `/admin/*`)**
   - Cookie-based administrator authentication (`POST /api/auth/staff/login`) with CSRF double-submit protection and repeated-failure lockout.
   - Real MongoDB-backed overview (`/admin/overview`) including participant, vote, today's IST vote, `VoterIdentity`, duplicate-attempt, and Turnstile-block metrics.
   - Participant moderation (`/admin/influencers`): view direct submissions, review photographs, adjust categories, approve, reject with reason, edit details, toggle active/public link status, copy `/vote/:slug` voting URLs, download CSV, and soft-delete/archive.
   - Voter & vote monitoring (`/admin/voters`): paginated vote history, search/filtering by voter/participant/date, participant vote totals, duplicate attempt counts, masked permanent `VoterIdentity` ledger (`GET /api/admin/voter-identities`), and audited single-vote soft-deletion.
   - Streaming Exports, Batch Archival & Audited Deletion Controls (`/admin/exports`):
     - Streaming CSV & multi-sheet Excel (`.xlsx`, ExcelJS) downloads across `participants`, `voters`, `votes`, `audit_logs`, `device_risks`, and `complete_report`, with CSV formula-injection escaping (`= + - @ \t \r`).
     - Batch vote archival (`ExportBatch`) up to 300,000 records per batch with SHA-256 disk checksum verification.
     - Two-step deletion preview/execute (`soft` default + `permanent` confirmation string `"PERMANENTLY_DELETE"`), requiring a verified backup batch before permanent vote purge while permanently blocking deletion of `VoterIdentity` (`403 LEDGER_PROTECTED`).
   - Event schedule (`Asia/Kolkata`, server-enforced), pause/resume controls (`/admin/event`), audit logs (`/admin/audit-logs`), and probabilistic device-risk telemetry (`/admin/device-risk`).

2. **Module 2 — Direct Participant Registration Portal (`/register`)**
   - Unauthenticated visitors open `/register` directly to submit their entry with mandatory award category (`Best Influencer Award`, `Best Vlogger Award`, `Best Content Creator Award`).
   - Profile photographs (JPG, PNG, WebP · max 5 MB) undergo client magic-byte signature validation and upload via server-signed Cloudinary parameters (`POST /api/creators/upload-signature`); `CLOUDINARY_API_SECRET` remains strictly on the backend.
   - Atomic submission (`POST /api/creators/register`) validates all fields with Zod, enforces Cloudflare Turnstile (when configured on Render), checks duplicate active/pending email or phone (`409 DUPLICATE_REGISTRATION`), stores registration as `pending`, and keeps the participant unreachable until administrator approval.

3. **Module 3 — Participant-Specific Voter Voting Page (`/vote/:slug`)**
   - Root `/` redirects to `/admin/login`.
   - Resolves ONLY the URL `:slug` participant (`GET /api/public/influencers/:slug`); provides no participant directory or switcher.
   - Voter authenticates via Google Identity Services (`POST /api/auth/google/verify` or OAuth redirect flow), using Google's immutable `sub` claim as the primary identity stored via keyed HMAC-SHA256 (`VoterIdentity.googleSubHash`).
   - Cloudflare Turnstile verification + coarse probabilistic device-risk cookie/signal telemetry (`am_install_id`, never treated as a physical HWID) + atomic Mongoose transaction across `VoterIdentity`, `Vote`, `Influencer`, and `DeviceRiskRecord`.
   - Strict rule: **One Google account = one successful vote across the entire event**, enforced on the server even under concurrent duplicate requests or after soft-deletion of operational vote records.

---

## Repository Structure

```text
Ayodhya Mahaotsav/
├── client/          # React 19 + Vite + TypeScript + Tailwind SPA (Netlify)
├── server/          # Node.js + Express + TypeScript + Mongoose + ExcelJS API (Render)
├── .env.example     # Combined backend + frontend environment variable reference
├── .gitignore
└── README.md
```

---

## Required Environment Variables & Credentials

Never commit real `.env` files or secrets (`server/.env` and `client/.env` are gitignored). Templates are provided in `server/.env.example`, `client/.env.example`, and `.env.example`.

Generate 64-character hex secrets using:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Backend (`server/.env` — Render)
- **Database:** `MONGODB_URI` (Atlas Replica Set URI required for ACID multi-document transactions), `MONGODB_DB_NAME` (`ayodhya_mahotsav`)
- **CORS / Hosting:** `CLIENT_ORIGIN` (comma-separated Netlify origin(s), no trailing slash), `TRUST_PROXY=1`, `PORT=5000`, `NODE_ENV=production`
- **Optional Signed Netlify Proxy Secret:** `NETLIFY_PROXY_SECRET` (must match Netlify Runtime env for `signed = "NETLIFY_PROXY_SECRET"` in `client/netlify.toml` so Express cryptographically verifies `x-nf-sign` HS256 JWTs before trusting `x-nf-client-connection-ip`; without this, Express uses strictly hop-bounded `req.ip`)
- **India-Only Geo-Restriction & Server-Side Anonymizer Detection (MaxMind GeoLite2):**
  - `MAXMIND_ACCOUNT_ID`, `MAXMIND_LICENSE_KEY` (free MaxMind GeoLite2 license credentials used server-side during build by `npm run geoip:update` / `npm run build:render`)
  - `GEOLITE2_COUNTRY_DB_PATH` (default `./data/GeoLite2-Country.mmdb`; voting strictly fails closed unless a readable Country MMDB is present and resolves public visitor IP to `IN`)
  - Optional local anonymizer feeds: `ANONYMIZER_MMDB_PATH`, `ANONYMIZER_BLOCKLIST_PATH` (reports `anonymizerDecision: "unavailable"` honestly when unconfigured while still enforcing India country verification)
- **Cryptographic Secrets (>= 32 chars each):**
  - `STAFF_JWT_SECRET`, `VOTER_JWT_SECRET`, `COOKIE_SECRET`, `CSRF_SECRET`
  - `VOTER_IDENTITY_HMAC_SECRET`, `ACCESS_CODE_HMAC_SECRET`, `DEVICE_HMAC_SECRET`, `IP_HASH_SALT`
- **Google OAuth 2.0 (Voter Identity):** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`
- **Cloudflare Turnstile:** `TURNSTILE_SECRET_KEY`
- **Cloudinary Signed Uploads:** `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- **Event Schedule (`Asia/Kolkata`):** `EVENT_NAME`, `EVENT_START_ISO`, `EVENT_END_ISO`, `EVENT_TIMEZONE=Asia/Kolkata`, `RETENTION_DAYS_SECURITY_LOGS=90`
- **Optional Durable Archive Storage (Cloudflare R2 / Amazon S3 SigV4):** `ARCHIVE_STORAGE_ENDPOINT`, `ARCHIVE_STORAGE_REGION`, `ARCHIVE_STORAGE_BUCKET`, `ARCHIVE_STORAGE_ACCESS_KEY_ID`, `ARCHIVE_STORAGE_SECRET_ACCESS_KEY`, `ARCHIVE_STORAGE_KEY_PREFIX`
- **Seed Admin CLI (`npm run seed:admin`):** `INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD`, `INITIAL_ADMIN_NAME`

### Frontend (`client/.env` — Netlify)
- `VITE_API_BASE_URL=/api` (routed same-origin exclusively through `client/netlify.toml` `/api/* -> https://ayodhya-mahotsav.onrender.com/api/:splat`, and local `client/vite.config.ts` dev proxy; `_redirects` is intentionally omitted so `netlify.toml` `signed` proxy redirects are never bypassed)
- `VITE_GOOGLE_CLIENT_ID` (matches backend `GOOGLE_CLIENT_ID`)
- `VITE_TURNSTILE_SITE_KEY` (Cloudflare Turnstile public site key)
- `VITE_CLOUDINARY_CLOUD_NAME` (matches backend `CLOUDINARY_CLOUD_NAME`)
- `VITE_EVENT_NAME`, `VITE_EVENT_DATES_PLACEHOLDER`

---

## Local Development, Verification & Deployment

### Backend (`server/`)
```bash
cd server
npm install
npm run verify:atlas   # Verify live MongoDB Atlas connection, indexes & transactions
npm run verify:r2      # Verify Cloudflare R2 upload, SHA-256 round-trip & cleanup
npm run seed:admin     # Seed initial administrator account from env
npm run typecheck
npm test               # Runs Vitest integration & security tests on MongoMemoryReplSet
npm run build
npm run dev            # Development server on http://localhost:5000
```

#### Render Production Deployment Settings (`server/`)
When deploying on Render with `NODE_ENV=production` set in environment variables, `npm install` omits `devDependencies` (`typescript`, `tsx`, and `@types/*`) unless `--include=dev` is passed during build, and GeoLite2 Country DB must be provisioned and verified before `npm start`:
- **Root Directory:** `server`
- **Build Command:** `npm ci --include=dev && npm run build:render` (equivalent to `npm ci --include=dev && npm run build && npm run geoip:update && npm run geoip:verify`)
- **Start Command:** `npm start` (`node dist/server.js` — refuses production startup cleanly if `GeoLite2-Country.mmdb` is missing or unreadable)
- **Health Check Path:** `/api/health`

### Frontend (`client/`)
```bash
cd client
npm install
npm run typecheck
npm test
npm run build          # Produces client/dist for Netlify (with netlify.toml SPA fallback)
npm run dev            # Development server on http://localhost:5173
```

### Known Platform Constraints & Security Boundaries
- **Same-Origin Cookies & Shared Netlify POP IPs:** Frontend requests target same-origin `/api/*`, setting `SameSite=Lax; Secure; HttpOnly` first-party cookies (`am_csrf_secret`, `am_staff_session`, `am_voter_session`, `am_install_id`). Without `NETLIFY_PROXY_SECRET` (`x-nf-sign`) configured on both Netlify Runtime and Render, Render treats each regional Netlify edge POP IP as the direct hop under `TRUST_PROXY=1`; enable signed proxy redirects (`signed = "NETLIFY_PROXY_SECRET"`) before high concurrent regional voting spikes so rate limiters isolate per-visitor IPs without trusting spoofable headers.
- **Durable Archive Storage (`ARCHIVE_STORAGE_*`):** [`archiveStorage.service.ts`](server/src/services/archiveStorage.service.ts) streams checksum-verified batch archives to Cloudflare R2 / Amazon S3 via AWS SigV4 when `ARCHIVE_STORAGE_*` variables are configured (verify round-trip with `npm run verify:r2` and `GET /api/health` -> `archiveStorageMode: "r2-s3"`). Without those credentials, batches fall back to local ephemeral `server/exports_archive/` (which resets on Render instance restarts).
- **Identity & Device Risk Boundaries:** Google `sub` identifies a Google account (not proof of one physical person), and browser installation cookies + coarse browser signals are probabilistic anti-abuse telemetry rather than physical hardware IDs (for instance, separate browsers or cleared Incognito sessions cannot be deterministically linked as one phone).
- **Load Capacity:** Staging `k6` scripts and an isolated local benchmark script live in `load-tests/` (`k6-public-reads.js`, `k6-vote-stress.js`, `run-local-benchmark.mjs`). Single-node Render + low-tier Atlas clusters require CDN edge caching (`Cache-Control`) for `100,000` concurrent readers and multi-instance scaling + Redis rate limiting for `10,000` simultaneous voters.
- **Uptime Monitoring:** Configure UptimeRobot HTTP(s) monitors targeting `/api/health` (`200 ok`), remembering that on Render Free instances cold starts/sleep limits may still apply depending on Render plan rules.

---

## Admin Operating Guide & Disaster Recovery

1. **Admin Login (`/admin/login`):** Sign in with the seeded administrator account (`am_staff_session` HTTP-only cookie + CSRF). Repeated wrong logins lock the account cleanly (`423 ACCOUNT_LOCKED`, audit-logged).
2. **Direct Participant Registrations (`/register`) & Approval (`/admin/influencers`):** Participants enroll directly at `/register` with name, JPG/PNG/WebP photograph (`Cloudinary`), Instagram URL, email, phone, and chosen award category (`Best Influencer Award`, `Best Vlogger Award`, `Best Content Creator Award`). Pending entries stay hidden from public voting until an administrator inspects and approves or rejects them (every edit writes `INFLUENCER_CATEGORY_CHANGED`, `INFLUENCER_APPROVED`, or `INFLUENCER_REJECTED` to `AuditLog`).
3. **Awards & Winners Leaderboard (`/admin/awards`):** Computes live standings directly from active `Vote` documents grouped by `Influencer.awardCategory` in MongoDB, highlights the active approved leader (`Winner` once closed on 6 Jan 2027 23:59:59 IST), and keeps `Unassigned` legacy entries isolated for manual review.
4. **Exports & Data Controls (`/admin/exports`):** Download streaming CSV or multi-sheet `.xlsx` reports (`complete_report`, `leaderboard`, `votes`, `voters`, etc.) with formula-injection protection. `VoterIdentity` enforcement records are permanently locked against deletion (`403 LEDGER_PROTECTED`).
5. **Event Pause / Resume (`/admin/event`):** Pause immediately returns `403 EVENT_PAUSED` across all vote submissions while preserving read-only leaderboards; public `/vote/:slug` responses automatically stop accepting votes at `2027-01-06T23:59:59+05:30`.
6. **Emergency Incident Response & MongoDB Recovery:**
   - Pause voting immediately via `/admin/event` if active abuse is investigated, then inspect `/admin/audit-logs`, `/admin/device-risk`, and `/admin/voters`.
   - Scheduled/manual backups via `mongodump` preserve BSON documents plus `.metadata.json` unique indexes (`googleSubHash_1`, `voterIdentityId_1`, `voteId_1`, `codeHash_1`, `slug_1`). Verify `.bson` integrity using `bsondump`, restore to an isolated staging database first with `mongorestore --uri <staging-uri> --drop --nsInclude="ayodhya_mahotsav.*" <backup-dir>`, and confirm document counts + unique indexes before promoting to production.
