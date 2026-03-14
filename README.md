# Rivet — SaaS Starter Kit

Reusable backend foundation: **email/password auth (JWT)**, **REST API**, **per-user file uploads**, **tests**, and **Docker deployment + CI**.

Stack: Node 22.13+ · TypeScript · Express · SQLite (`node:sqlite`, no native deps) · zod · multer · jose · Vitest.

## Quick start
```sh
npm install
npm run dev          # http://localhost:3000 (dev uses a built-in dev JWT secret)
npm test
```
Copy `.env.example` to `.env` values into your environment to configure. `JWT_SECRET` (32+ chars) is **required in production**.

## API
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health` | – | liveness |
| POST | `/api/auth/register` | – | `{email, password(8+)}` → `{token, user}` |
| POST | `/api/auth/login` | – | → `{token, user}` |
| GET | `/api/auth/me` | Bearer | |
| POST | `/api/files` | Bearer | multipart field `file`, size-limited |
| GET | `/api/files` | Bearer | own files only |
| GET | `/api/files/:id/download` | Bearer | |
| DELETE | `/api/files/:id` | Bearer | |

## Layout
`src/app.ts` app factory (testable) · `src/routes/*` feature routers · `src/middleware/auth.ts` · `src/db.ts` schema · `test/` supertest suites.
Add a feature: create `src/routes/foo.ts`, mount it in `createApp`, add a table in `db.ts`, add tests.

## Deploy
```sh
export JWT_SECRET=$(openssl rand -hex 32)
docker compose up -d --build
```
Data (SQLite + uploads) lives in the `app-data` volume. CI (`.github/workflows/ci.yml`) runs typecheck, tests, build, and a Docker build.
Any container host (Fly, Railway, Render, ECS) works: mount a persistent volume at `/data` and set `JWT_SECRET`.

## Production notes
SQLite and local-disk uploads suit a single instance. To scale out, swap `db.ts` for Postgres and the multer storage for S3. Add rate limiting on `/api/auth/*` and a refresh-token/email-verification flow as your product needs.

## Reusable API platform
Users sign up in the dashboard at `/`, create API keys, and call the public API at `/v1/*` with `x-api-key: rk_...`.
- Keys are stored as SHA-256 hashes; the plaintext is shown once at creation. Revoke anytime.
- Each key is rate limited (`API_RATE_LIMIT_PER_MIN`, default 60) with `X-RateLimit-*` headers, and every call is metered into the dashboard's usage chart.
- Endpoints: `GET /v1/whoami`, `POST /v1/text/slugify`, `POST /v1/text/stats`. Add your own in `src/routes/v1.ts` — they inherit auth, limits and metering.
- Key management (JWT): `POST/GET /api/keys`, `DELETE /api/keys/:id`, `GET /api/keys/usage/summary`.

## Rivet platform (v2)
Marketing site (`/`, `/explore.html`, `/pricing.html`, `/about.html`, `/contact.html`, `/docs.html`) and the app at `/app/` (hash-routed, no build step).

**App:** signup/login, email verification, TOTP + email-OTP 2FA with recovery codes, Google/GitHub OAuth (set the client env vars), password reset, revocable sessions, onboarding wizard, dashboard, workspaces/projects with downloadable generated scaffold, add-on products, analytics, live notifications (SSE), inbox/support, billing, security settings, deactivate/delete.

**Dev inbox:** outside production, emails (verification links, OTP codes) are logged and viewable at `/app/#/devmail`. Production must implement `send` in `src/lib/mailer.ts`.

**Known simulations / limits (be aware before shipping):**
- Billing uses a simulated provider: no money moves; cards are tokenised in the browser and only brand/last4/expiry reach the server. Replace the marked spots in `src/routes/billing.ts` (or the `stripe` add-on) with real Stripe calls and webhooks. Renewals are applied lazily on access, not by a scheduler.
- "Generate" downloads configuration scaffolding (config, env, Docker, CI, README), not application source.
- Deployments are *recorded* (dashboard or `POST /v1/projects/:id/deployments` with an API key from CI); Rivet does not host or deploy.
- Live chat saves to the inbox with an automatic reply; no agent console exists. There are no multi-user teams yet (`teams` add-on is a catalog entry).
- Rate limits and login lockouts are in-memory (single instance). Session JWTs live in `localStorage`; consider httpOnly cookies + CSRF for stricter setups.
