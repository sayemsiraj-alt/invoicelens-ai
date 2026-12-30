# Authentication, Environment Variables & Security Guide

This document describes exactly how authentication, authorization, and runtime configuration work in the current InvoiceLens AI codebase (`server/auth.ts` and `server/routes.ts`).

## 1. Current Default: Open Preview Mode

By default, **authentication is disabled** (`AUTH_REQUIRED="false"` or unset) so the workspace owner can inspect and test all views in the preview environment without entering credentials.

When auth is **not** enforced:
- Every request receives `{ actor: "Workspace Reviewer", role: "admin", authenticated: true }`.
- `GET /api/auth/session` reports `auth_enforced: false`.
- System Settings displays **Role-Based Auth: Open preview mode**.

## 2. Environment Variables Reference

Configure these in `.env` (local) or your hosting platform's secret manager (production). Safe placeholder values live in `.env.example` — never commit real secrets.

| Variable | Default | Purpose | Required When |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | _(unset)_ | Server-side key for Gemini Vision OCR, structured extraction, and semantic embeddings. Never exposed to the browser bundle. | Enabling live AI extraction, OCR, or semantic search |
| `GEMINI_EXTRACTION_MODEL` | `gemini-3.5-flash-lite` | Optional override for extraction/OCR model ID. | Optional |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-2` | Optional override for embedding model ID. | Optional |
| `DATA_DIR` | `./data` | Directory where `docintel.db` (SQLite), `evaluation-report.json`, and uploaded files (`DATA_DIR/uploads`) are stored. Created automatically if missing. | Optional (set to a persistent volume in Docker/cloud) |
| `PORT` | `3000` | HTTP port bound by Express (`0.0.0.0`). | Optional |
| `AUTH_REQUIRED` | `"false"` | Must equal the exact string `"true"` (case-sensitive) **and** be paired with a non-empty `ADMIN_PASSCODE` to enforce login on all protected read and write routes. | Enabling auth |
| `ADMIN_PASSCODE` | `""` | Shared passcode exchanged via `POST /api/auth/login` for a signed bearer token. Compared via SHA-256 + `crypto.timingSafeEqual`. | Enabling auth (`AUTH_REQUIRED="true"`) |
| `SESSION_SECRET` | _(random per boot)_ | HMAC-SHA256 signing secret for bearer tokens. If omitted, an ephemeral 32-byte random secret is generated at startup, so tokens are invalidated on every server restart. | Recommended whenever auth is enabled |

## 3. Partial Environment Variable Behavior (Exact Matrix)

`isAuthEnforced()` in `server/auth.ts` is strictly:

```ts
process.env.AUTH_REQUIRED === 'true' && Boolean(process.env.ADMIN_PASSCODE?.trim())
```

| `AUTH_REQUIRED` | `ADMIN_PASSCODE` | `SESSION_SECRET` | Actual Runtime Behavior |
| --- | --- | --- | --- |
| `"false"` / unset | empty | empty | **Open preview mode**. All requests act as `admin`. |
| `"false"` / unset | set | empty/set | **Open preview mode** (auth is NOT enforced!). `POST /api/auth/login` still validates the passcode and issues tokens, but all routes remain accessible without a token. |
| `"true"` | **empty / whitespace** | empty/set | **Open preview mode** (auth is NOT enforced!). Because no passcode is configured, `isAuthEnforced()` returns `false` so the server does not permanently lock out the owner. |
| `"true"` | set | **empty** | **Auth enforced** on ALL read/download GET routes and mutating routes (`GET /api/health`, `GET /api/auth/session`, and `POST /api/auth/login` remain public). Unauthenticated requests receive `401` JSON. Tokens are signed with a per-boot random secret and **expire on server restart**. |
| `"true"` | set | **set** | **Auth enforced** (recommended production config). Signed tokens persist across restarts until their 12-hour expiration. |

## 4. How Sessions & Tokens Work

1. Client posts `{ "passcode": "...", "name": "Optional Display Name" }` to `POST /api/auth/login`.
2. Server hashes both input and `ADMIN_PASSCODE` with SHA-256 and compares with `crypto.timingSafeEqual`.
3. On match, server signs a stateless token (`base64url(JSON).base64url(HMAC-SHA256)`) containing `{ actor, role: "admin", iat, exp }` with a **12-hour expiry** (`exp = iat + 43,200,000 ms`).
4. Client sends `Authorization: Bearer <token>`. The frontend (`src/api.ts`) stores the token **in memory only** (`inMemoryAuthToken`), never in `localStorage` or cookies (so refreshing the browser clears the session in the SPA), and uses authenticated `fetch` blob URLs for page previews and file downloads.
5. On `AUTH_REQUIRED="true"`, any `401` response (or startup `GET /api/auth/session` showing `authenticated: false`) triggers the inline Workspace Passcode Sign-In screen (`src/App.tsx`), keeping the active route intact and automatically reloading the view once signed in.
6. There is no server-side session revocation list in this build; rotating `SESSION_SECRET` immediately invalidates all issued tokens.

## 5. Roles & Endpoint Access Matrix

`server/auth.ts` defines three roles: `admin`, `analyst`, and `viewer`. Currently `POST /api/auth/login` mints `admin` tokens; unauthenticated callers when `isAuthEnforced() === true` receive `authenticated: false` (`401` on every protected route).

### Public Bootstrap Endpoints

| Endpoint | Behavior (`AUTH_REQUIRED=true`) |
| --- | --- |
| `GET /api/health` | Public (`200`) — reports runtime status & `auth_enforced` flag without document data |
| `GET /api/auth/session` | Public (`200`) — reports `{ auth_enforced, authenticated, actor, role }` |
| `POST /api/auth/login` | Public — exchanges valid `ADMIN_PASSCODE` for a signed Bearer token (`401` on bad passcode) |

### Protected Read & Download Endpoints (`requireRole('admin', 'analyst', 'viewer')`)

Every document, result, search, history, settings, email configuration, evaluation, and export/download GET endpoint enforces authentication (`401` JSON `{ error: "Authentication required..." }` when unauthenticated and `AUTH_REQUIRED=true`):

- `GET /api/dashboard`
- `GET /api/documents`, `GET /api/documents/:id`, `GET /api/documents/:id/pages`, `GET /api/documents/:id/preview`, `GET /api/documents/:id/download`
- `GET /api/jobs`
- `GET /api/validation/issues`
- `GET /api/cross-verify`
- `GET /api/exports/history`, `GET /api/exports/history/:id/download`
- `GET /api/email/imap`
- `GET /api/search`
- `GET /api/history`
- `GET /api/settings`
- `GET /api/evaluation`

### Protected Mutating Routes (`requireRole`)

| Endpoint | Required Roles | Unauthenticated (when auth enforced) |
| --- | --- | --- |
| `POST /api/documents/upload` | `admin`, `analyst` | `401 Unauthorized` |
| `PATCH /api/documents/:id/category` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/documents/:id/approval` | `admin`, `analyst` | `401 Unauthorized` |
| `PATCH /api/documents/:id/payment` | `admin`, `analyst` | `401 Unauthorized` |
| `DELETE /api/documents/:id` | `admin`, `analyst` | `401 Unauthorized` |
| `PATCH /api/documents/:id/extraction` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/documents/:id/reprocess` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/documents/:id/embed` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/validation/issues/:id/resolve` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/cross-verify/pdf-vs-pdf` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/cross-verify/pdf-vs-spreadsheet` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/cross-verify/three-way` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/exports/accounting` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/email/imap/sync` | `admin`, `analyst` | `401 Unauthorized` |
| `POST /api/search/reindex` | `admin`, `analyst` | `401 Unauthorized` |
| `PUT /api/email/imap`, `POST /api/email/imap/test` | `admin` | `401 Unauthorized` |
| `PATCH /api/settings` | `admin` | `401 Unauthorized` |
| `POST /api/email/inbound` | Webhook secret (`x-webhook-secret` / Bearer when configured) | `401 Unauthorized` |

## 6. Step-by-Step: Enabling Auth

### Locally

1. Copy `.env.example` to `.env` if you do not already have one.
2. Generate strong random values locally (do **not** commit `.env`):
   ```bash
   node -e "console.log('SESSION_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
   node -e "console.log('ADMIN_PASSCODE=' + require('crypto').randomBytes(18).toString('base64url'))"
   ```
3. Set in `.env`:
   ```env
   AUTH_REQUIRED="true"
   ADMIN_PASSCODE="<generated-passcode>"
   SESSION_SECRET="<generated-secret>"
   ```
4. Restart the server. Verify `GET /api/health` shows `"auth_enforced": true`, unauthenticated `GET /api/documents` returns HTTP `401`, and loading the UI prompts for the workspace passcode before showing records.

### In Production (Docker / Cloud)

1. Inject `GEMINI_API_KEY`, `AUTH_REQUIRED=true`, `ADMIN_PASSCODE`, `SESSION_SECRET`, and `DATA_DIR` via your platform secret manager (or environment passed to `docker-compose.yml`, which forwards all five variables).
2. Mount a persistent volume at `DATA_DIR` (`/data` in Docker) with restricted filesystem permissions.
3. Terminate TLS (HTTPS) at your load balancer or reverse proxy in front of port `3000`.

## 7. Pre-Deployment Security Checklist

- [ ] Generate and rotate unique `ADMIN_PASSCODE` and `SESSION_SECRET` values (never reuse preview/example strings).
- [ ] Serve exclusively over **HTTPS** so bearer tokens cannot be intercepted in transit.
- [ ] Keep `GEMINI_API_KEY` strictly server-side; confirm it never appears in client bundles (`dist/assets/*`).
- [ ] Restrict OS permissions on `DATA_DIR` and `DATA_DIR/uploads` (uploads are already confined via `path.basename` and `path.sep` checks in `server/fileSecurity.ts`).
- [ ] Add rate limiting on `POST /api/auth/login` and `POST /api/documents/upload` at the API gateway/reverse proxy.
- [ ] Consider migrating from the single-passcode shared-admin flow to individual user accounts (SSO/OIDC) and PostgreSQL/`pgvector` for multi-tenant teams.
