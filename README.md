# Ayodhya Mahotsav — Private Admin Dashboard & Voting Operations Backend

Private administration and operations platform for **Ayodhya Mahotsav** (18 December 2026 – 6 January 2027, `Asia/Kolkata`).

> **Scope & Architecture**
> - **Frontend (`client/`) — Private Admin & Mediator Dashboard Only:** No public homepage, public influencer directory, public creator registration site, or public social pages exist in this SPA. Unauthenticated traffic redirects strictly to `/admin/login`.
> - **Backend (`server/`) — Operations & Voting API:** Preserves all Stage 1–3 administrative, mediator, access-code, moderation, event-schedule, device-risk, audit-log, and voting APIs (`POST /api/votes`, `GET /api/public/influencers/:slug`, `GET /api/auth/google*`, `POST /api/creators/register`) so voting submissions can be accepted via a separate minimal voting interface or API integration.
> - **Google OAuth `sub` Enforcement:** Primary voter identity uses Google OAuth's immutable `sub` claim stored as a keyed HMAC-SHA256 hash (`VoterIdentity.googleSubHash`) with unique database indexes on both `VoterIdentity` and `Vote` plus MongoDB ACID transactions.
> - **Device-Risk Limitations:** First-party browser installation cookies (`am_install_id`) and coarse browser signals (`signalHash`) are probabilistic risk telemetry—not physical hardware IDs (HWID). Legitimate voters are never blocked solely on browser similarity.

---

## Repository Structure

```text
Ayodhya Mahaotsav/
├── client/          # Private React + Vite + TypeScript + Tailwind Admin/Mediator SPA (Netlify)
├── server/          # Node.js + Express + TypeScript + Mongoose + Zod + Helmet API (Render)
├── .env.example     # Combined environment template (never commit real .env files)
├── .gitignore
└── README.md
```

---

## Completed Milestones

- [x] **STAGE 1** — Project foundation, independent `client/` & `server/` structure, environment configuration, MongoDB handler, `/api/health`
- [x] **STAGE 2** — Secure backend & database foundation (10 Mongoose models + indexes, Google OAuth `sub` one-vote ledger + ACID transactions, device-risk scoring, CSPRNG hashed access codes, `Asia/Kolkata` server schedule, Helmet/CORS/CSRF/RBAC/NoSQL guards)
- [x] **STAGE 2.5** — Live MongoDB Atlas replica-set connection, transaction, and unique-index verification
- [x] **STAGE 3** — Private Admin & Mediator Dashboard UI (login, overview, mediator management, access code issuance/revocation, influencer moderation/editing, event pause/resume, audit logs, device-risk monitoring)
- [x] **SCOPE CORRECTION** — Removed public website UI; locked `client/` SPA strictly to private Admin/Mediator routes while preserving all voting and registration backend APIs
- [ ] **NEXT** — Voter identity monitoring views, streaming CSV/XLSX Export Center & batch archival, security & k6 load testing, production deployment

---

## Local Development Setup

### Prerequisites
- Node.js `>= 20`
- npm `>= 10`
- MongoDB Atlas Replica Set cluster (required for ACID multi-document transactions)

### 1. Configure Environment Variables

Copy `server/.env.example` to `server/.env` and `client/.env.example` to `client/.env`, then configure your MongoDB Atlas URI, cryptographic secrets, and Google OAuth / Turnstile keys.

Generate 64-hex-character secrets via:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 2. Seed Initial Admin & Verify Atlas Connection
```bash
cd server
npm run verify:atlas
npm run seed:admin
```

### 3. Run Locally & Verify Tests

Backend (`http://localhost:5000`):
```bash
cd server
npm install
npm run typecheck
npm test
npm run build
npm run dev
```

Frontend Admin Dashboard (`http://localhost:5173/admin/login`):
```bash
cd client
npm install
npm run typecheck
npm test
npm run build
npm run dev
```
