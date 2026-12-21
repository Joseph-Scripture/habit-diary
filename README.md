# Habit Diary

Habit Diary is a yearly-goal, habit and daily-journal app for a French/English
audience (default timezone `Africa/Douala`, diary day rolls over at 03:00 local
time).

This repository contains:

- the **Node.js + Express HTTP API** (plain JavaScript, ESM): routing, health
  check, email+password authentication with strong password rules, profile and
  preference management, habits with per-habit monthly plans, request validation
  with `express-validator`, rate limiting, security headers, CSRF protection,
  structured logging, a central error boundary and interactive Swagger UI docs
  generated from the route annotations;
- the **PostgreSQL data layer** (Prisma 7 schema and hand-written migrations,
  including constraints and triggers that Prisma cannot express);
- the **software specification** ([`docs/Habit_Diary_Software_Specification.pdf`](docs/Habit_Diary_Software_Specification.pdf)).

So far authentication, profile/preferences, habits (creation with first
schedule and per-habit monthly plan, active listing, detail, monthly progress,
archive/unarchive and deletion) and the health check are implemented. The
`/v1` route group is mounted and ready for goals, milestones, check-ins, journal
and AI routes.

## Stack

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 20+ (developed on Node 24), ESM, plain JavaScript |
| HTTP | Express 4 |
| Validation | `express-validator` 7 (sanitizers run in place: trim, lowercase) |
| Rate limiting | `express-rate-limit` 8 |
| Database | PostgreSQL 16+, Prisma Client 7 (`@prisma/client`, `@prisma/adapter-pg`, `pg`) |
| Passwords | `bcryptjs` (cost 12) |
| Email | `nodemailer` 10 |
| Config | `dotenv` + fail-fast validation in `src/config/env.js` |
| API docs | OpenAPI 3.0 via `swagger-jsdoc` annotations, served by `swagger-ui-express` |
| Logging | Zero-dependency JSON logger with redaction in `src/config/logger.js` |
| Tests | Node.js built-in test runner (`node --test`) against a real ephemeral HTTP server and an in-memory repository |

## Setup

```bash
npm install                    # also runs `prisma generate` via postinstall
cp .env.example .env           # fill in DATABASE_URL
npm run db:deploy              # apply prisma/migrations to the database
npm run dev                    # http://localhost:3000/healthz
```

`GET /healthz` checks database connectivity: it returns
`200 {"status":"ok","database":"up"}`, or `503` with a `Retry-After` header and
the standard error envelope if PostgreSQL is unreachable.

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start the API with `node --watch` |
| `npm start` | Start the API |
| `npm test` | Run unit + HTTP tests (`node --test tests/*.test.js`); needs no database or SMTP |
| `npm run test:schema` | Optional: migrate a throwaway PostgreSQL DB, check drift against `schema.prisma`, run 88 invariant checks |
| `npm run db:generate` | `prisma generate` |
| `npm run db:migrate` | `prisma migrate dev` |
| `npm run db:deploy` | `prisma migrate deploy` |
| `npm run db:reset` | `prisma migrate reset` |
| `npm run db:drift` | Verify the migrated DB matches `prisma/schema.prisma` |
| `npm run db:cleanup` | One-off purge of expired sessions and password resets |

## Environment variables

`.env.example` documents every variable. Only `DATABASE_URL` is required in
development; production additionally requires `CORS_ORIGINS` and `SMTP_HOST`.
Invalid or missing configuration fails fast at startup with a readable list of
issues (values are never printed). `.env` is git-ignored.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | — (required) | PostgreSQL connection string (`postgres://` or `postgresql://`); used by the CLI and as runtime fallback |
| `DATABASE_URL_POOLED` | `DATABASE_URL` | Pooled runtime connection string |
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `HOST` | `0.0.0.0` | Bind address |
| `PORT` | `3000` | HTTP port |
| `DOCS_ENABLED` | `true` | Serve Swagger UI at `/docs` and OpenAPI JSON at `/docs.json`; set `false` to hide docs (e.g. in production) |
| `TRUST_PROXY` | `0` | Number of trusted reverse-proxy hops. Leave `0` when directly exposed; a higher value lets clients spoof `X-Forwarded-For` (which rate limiting keys on) |
| `CORS_ORIGINS` | `http://localhost:5173` (required in production) | Comma-separated browser origins allowed with credentials |
| `APP_URL` | `http://localhost:5173` | Base URL of the **web client** used to build password reset links in emails |
| `SESSION_LIFETIME_SECONDS` | `2592000` (30 days) | Session lifetime, min 60 |
| `PASSWORD_RESET_TTL_SECONDS` | `3600` (1 hour) | Reset token lifetime, min 60 |
| `CLEANUP_INTERVAL_SECONDS` | `86400` (24 hours) | How often the server purges expired auth rows, min 60 |
| `SMTP_HOST` | unset | SMTP server; if unset in development the app uses an Ethereal test inbox. Required in production |
| `SMTP_PORT` | `587` | SMTP port (465 implies implicit TLS) |
| `SMTP_USER` / `SMTP_PASS` | unset | SMTP credentials; `SMTP_PASS` is required if `SMTP_USER` is set |
| `EMAIL_FROM` | `Habit Diary <noreply@habitdiary.app>` | Sender address |
| `TEST_DATABASE_URL` | unset | Used by `scripts/test-schema.sh` |

## Project structure

```text
src/
├── app.js                      # createApp(): middleware, routes, composition root (no listen)
├── server.js                   # entry point: env, DB, listen, cleanup timer, graceful shutdown
├── config/
│   ├── env.js                  # fail-fast environment validation
│   └── logger.js               # structured JSON logger + redaction
├── controllers/                # HTTP adapters: read request, call service, send reply
│   ├── auth.controller.js
│   ├── habit.controller.js
│   ├── health.controller.js
│   └── profile.controller.js
├── db/prisma.js                # PrismaClient singleton using the pg driver adapter
├── docs/
│   └── swagger.js              # OpenAPI components + Swagger UI mounting (/docs, /docs.json)
├── lib/
│   ├── app-error.js            # typed operational errors
│   ├── crypto.js               # random token + SHA-256 hashing
│   ├── date-only.js            # YYYY-MM-DD validation/conversion + month arithmetic
│   ├── diary-day.js            # appDay(instant, timezone): 03:00 rollover rule
│   ├── http-errors.js          # body-parser errors -> AppError (400/413/415)
│   ├── mailer.js               # SMTP / Ethereal transport + password reset template
│   ├── password-policy.js      # 8-72 chars, lower/upper/digit/special rules
│   ├── prisma-errors.js        # Prisma / PostgreSQL errors -> AppError
│   └── session-cookie.js       # cookie name/options helpers (__Host- in production)
├── middlewares/
│   ├── authenticate.js         # session cookie -> req.user
│   ├── error-handler.js        # stable error envelope
│   ├── rate-limit.js           # express-rate-limit instances
│   ├── require-same-origin.js  # CSRF origin check on unsafe methods
│   └── validate.js             # express-validator chains + 422 formatter
├── repositories/               # all Prisma queries
│   ├── auth.repository.js
│   ├── habit.repository.js
│   └── health.repository.js
├── routes/
│   ├── v1/index.js
│   ├── v1/auth.routes.js
│   ├── v1/habits.routes.js     # habits + monthly plans (/v1/habits)
│   └── v1/me.routes.js         # profile & preferences (/v1/me)
└── services/                   # business rules and orchestration
    ├── auth.service.js
    ├── habit.service.js
    ├── health.service.js
    └── profile.service.js

scripts/
├── cleanup-expired.js          # one-off expired auth-row purge
└── test-schema.sh              # DB invariant suite (requires local PostgreSQL)

tests/
├── helpers/fake-auth-repo.js   # in-memory repository, fake mailer, stub DB
├── helpers/fake-habit-repo.js  # in-memory goals/habits/schedules/monthly plans
├── auth.repository.test.js     # repository query/method tests
├── auth.service.test.js        # auth service tests
├── diary-day.test.js           # 03:00 rollover boundary + DST tests
├── habit.service.test.js       # habit + monthly plan validation/service tests
├── http.test.js                # HTTP behaviour over real fetch()
└── profile.service.test.js     # profile validation/update tests
```

Request flow: `route -> controller -> service -> repository -> Prisma -> PostgreSQL`.
Controllers never query Prisma; services never touch Express request/response
objects except through plain arguments; repositories hold every Prisma query.

`createApp({ db, env, corsOrigins, mailer, authRepository, habitRepository })`
returns an Express app without listening. Tests inject in-memory repositories
and a fake mailer; `server.js` is the only place that calls `listen()`.

## API documentation (Swagger UI)

With the server running, open **http://localhost:3000/docs** for the interactive
Swagger UI. The raw OpenAPI 3.0.3 document is served at **`GET /docs.json`**.

- The spec is assembled by `swagger-jsdoc` from `@openapi` annotations in
  `src/app.js` (health) and `src/routes/v1/*.js` (auth, profile, habits), merged
  with reusable components in `src/docs/swagger.js`.
- Every mounted endpoint is listed with a descriptive summary, operation id, tag
  and documented responses/errors: **Health** (`GET /healthz`), **Auth**
  (`POST /v1/auth/register`, `POST /v1/auth/login`,
  `POST /v1/auth/forgot-password`, `POST /v1/auth/reset-password`,
  `POST /v1/auth/logout`, `POST /v1/auth/logout-all`, `GET /v1/auth/me`,
  `DELETE /v1/auth/account`), **Profile** (`GET /v1/me`, `PATCH /v1/me`) and
  **Habits** (`GET /v1/habits`, `POST /v1/habits`, `GET /v1/habits/{id}`,
  `PATCH /v1/habits/{id}`, `DELETE /v1/habits/{id}`,
  `PATCH /v1/habits/{habitId}/months/{monthId}`).
- Cookie auth is declared as the `sessionCookie` API-key scheme (`in: cookie`).
  In a browser, sign in through **Sign in and start a session** with *Try it
  out*; the browser stores the `HttpOnly` cookie and sends it automatically on
  the other endpoints.
- Swagger UI routes (`/docs`, `/docs/*`) get a relaxed CSP that allows the UI's
  inline bootstrap script/styles; all other routes keep the strict
  `default-src 'none'` policy.
- Set `DOCS_ENABLED=false` to disable `/docs` and `/docs.json` (both then
  return `404`). Docs are on by default in every environment.
- **Adding future routes:** annotate the route with an `@openapi` block in
  `src/routes/v1/*.js` (or `src/app.js` for top-level routes) — new files under
  `src/routes/v1/` are picked up automatically.

## HTTP conventions

- JSON request/response; UTF-8. Only `Content-Type: application/json` is
  accepted for requests with a body (otherwise `415 unsupported_media_type`).
  Malformed JSON → `400 invalid_json`; body over 1 MB → `413 payload_too_large`.
- Error envelope: `{ "error": { "code", "message", "details"? } }`.
  `422 validation_error` carries `details.fieldErrors`.
- `x-request-id` is accepted (validated, max 128 chars) or generated, echoed on
  the response and correlated in logs.
- Security headers on every response: `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, CSP
  `default-src 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`, and
  `Strict-Transport-Security` in production. `X-Powered-By` is disabled.
  Swagger UI paths (`/docs`, `/docs/*`) use a relaxed CSP that permits the UI's
  own inline script and styles.
- CORS: allow-listed origins get `Access-Control-Allow-Origin` (reflected),
  `Access-Control-Allow-Credentials: true` and `x-request-id` exposed.
  `Vary: Origin` is always sent; preflight responses also vary on
  `Access-Control-Request-Method` and `Access-Control-Request-Headers`.
- CSRF: state-changing requests (`POST`/`PUT`/`PATCH`/`DELETE`) are rejected with
  `403 csrf_failed` when `Origin` (or `Referer`) is neither this server nor an
  allowed CORS origin, or when `Sec-Fetch-Site` reports a cross-site request.
  Requests from non-browser clients (no origin headers) pass.
- Rate limiting (`express-rate-limit`) returns `429 rate_limited` with
  `Retry-After`:

  | Scope | Limit |
  | --- | --- |
  | `/v1` per IP | 300 / 15 min |
  | `/v1/auth` per IP (aggregate) | 30 / 15 min |
  | Login, per IP + email (failed attempts only) | 10 / 15 min |
  | Register per IP | 10 / hour |
  | Forgot password per IP | 5 / 15 min |
  | Reset password per IP | 10 / 15 min |
  | `/healthz` per IP | 120 / min |

## Auth API (`/v1/auth`)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/register` | — | `email`, `password` (strong, 8–72 chars), optional `name` (≤ 100). Creates an **active** account immediately (no email verification) and returns `201` with the public user; an existing email returns `409 email_taken`. |
| POST | `/login` | — | `email`, `password`; sets the session cookie. |
| POST | `/forgot-password` | — | `email`; always a generic `200`. |
| POST | `/reset-password` | — | `token`, `password`; consumes the token atomically, updates the password and revokes all sessions. |
| POST | `/logout` | cookie | Deletes the current session and clears the cookie. |
| POST | `/logout-all` | cookie | Deletes all sessions for the user. |
| GET | `/me` | cookie | Returns the public user fields only. |
| DELETE | `/account` | cookie + JSON body | Body `{ "password": "…" }` confirms and irreversibly deletes the account (database cascades remove all user data), then clears the cookie. |

Validation (via `express-validator`): emails are trimmed, lowercased and capped
at 254 characters (matching the case-sensitive unique index on `users.email`);
unknown body fields are ignored; token fields must be strings.

Password rules (enforced on registration and password reset, by
`src/lib/password-policy.js` and the validator chains): 8–72 characters, with at
least one lowercase letter, one uppercase letter, one digit and one special
character (anything other than a letter, digit or whitespace). Violations
return `422 validation_error` with `details.fieldErrors.password`. Login and
account deletion only cap the submitted password at 72 characters (bcrypt's
input limit).

Session handling:

- 32 random bytes (256 bits) hex-encoded; only the SHA-256 hash is stored in
  `sessions.token_hash`.
- Cookie `session_token` (development) or `__Host-session_token` (production):
  `HttpOnly`, `SameSite=Lax`, `Path=/`, expiry matching the session, and
  `Secure` in production.
- A new token is issued on every login; expired sessions never authenticate
  even before they are purged.

### Email links and the frontend

There is no email verification step: a new account can sign in immediately and
registration never sends an email. The only auth email is the password reset
link, which points at the web client, not the API:

- password reset: `{APP_URL}/reset-password?token=…`

The frontend page reads `token` from the query string and calls
`POST /v1/auth/reset-password` with `{ "token", "password" }`, which avoids
consuming tokens with GET prefetchers/scanners.

## Profile API (`/v1/me`)

Both routes require a valid session cookie.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/me` | Returns `{ "user": { id, email, name, timezone, locale, createdAt } }`. Public fields only. |
| PATCH | `/me` | Partially updates `name`, `timezone` and/or `locale`; returns the updated user. At least one of those fields is required. |

Profile/preference rules:

- **Email is read-only**; attempts to send `email` (and any other unknown fields)
  are ignored and the stored email is never changed.
- **`name`**: trimmed, max 100 characters; an empty/whitespace string or `null`
  clears it to `null`. Omitting it leaves it unchanged.
- **`timezone`**: trimmed IANA name, max 100 characters, validated against
  PostgreSQL's `pg_timezone_names` (the same source as the database trigger). An
  unknown timezone returns `422 validation_error` with
  `details.fieldErrors.timezone`, never a raw database error. Changing timezone
  affects future diary-day calculations only; stored dates are never rewritten.
- **`locale`**: must be `en` or `fr`; trimmed and lowercased (so `FR` becomes
  `fr`).
- **Defaults**: new accounts start with `timezone = Africa/Douala` and
  `locale = en`.
- Sending `{}` or only unknown fields returns `422 validation_error` with
  `details.fieldErrors.request`.

Diary-day helper: `src/lib/diary-day.js` exports
`appDay(instant = new Date(), timeZone = "Africa/Douala")`, returning `YYYY-MM-DD`
with the same 03:00 local rollover as PostgreSQL's `app_day(tz)`. It handles
DST offsets (verified for `Africa/Douala`, `Europe/Paris`, `America/New_York`
and `Etc/UTC`) and throws `RangeError` for an invalid timezone/instant.

`GET /v1/auth/me` remains available as the auth-scoped read of the same public
fields.

## Habits API (`/v1/habits`)

All routes require a valid session cookie. Every query is scoped to the
signed-in user; another account's habit, monthly entry or goal returns `404`.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/habits` | Active habits (not archived and not under an archived goal), oldest first. Paused habits are still active and included. Returns `{ "habits": [...] }`; an empty array is the client's signal to show the onboarding/empty state. `?includeArchived=true` also returns archived habits and habits under archived goals. |
| POST | `/habits` | Creates a habit, its first schedule and its monthly plan atomically. Returns `201` with `{ "habit": {...} }`. |
| GET | `/habits/:id` | Habit detail with goal, linked milestone (including `description`), full schedule-version history and monthly plan entries. |
| PATCH | `/habits/:id` | Updates `title` and/or `archived` (at least one required). Archiving hides the habit from the active list; unarchiving clears it. |
| DELETE | `/habits/:id` | Permanently deletes the habit; schedules, monthly entries and check-ins cascade. Returns `{ "message": "Habit deleted." }`. |
| PATCH | `/habits/:habitId/months/:monthId` | Updates one monthly entry's `description` and/or toggles `completed` (at least one required). `completed: true` sets `completedAt` if empty, preserving an existing timestamp; `false` clears it. |

### Creating a habit with a monthly plan

```json
{
  "title": "Morning run",
  "schedule": {
    "effectiveFrom": "2026-12-21",
    "timesPerWeek": 3,
    "unit": "km",
    "targetAmount": 5,
    "skipsPerMonth": 2
  },
  "months": [
    { "description": "Build the routine" },
    { "description": "Run 5 km three times a week" },
    { "description": "Complete a 10 km run" }
  ]
}
```

- **`months`** is required, 1–12 entries (the user's chosen plan length). Each
  entry needs a non-blank `description` (trimmed, max 2,000 chars). The server
  assigns consecutive calendar months starting at the user's current diary
  month (03:00 local rollover); a 1st-of-month `date` is stored in
  `habit_months`. Entries are completed individually later.
- **`goalId`** is optional. The database still requires every habit to belong
  to a goal, so when omitted the API reuses/creates a hidden default goal for
  the current diary year (`My 2026 habits`, `goals.is_default = true`). If
  supplied, the goal must belong to the user and not be archived. `milestoneId`
  requires `goalId` and must belong to that same goal; goal milestones now have
  an optional `description`.
- **`schedule`** is optional and defaults to starting on the user's current
  diary day, `timesPerWeek = 7`, `skipsPerMonth = 2`, `paused = false`, yes/no
  habit. `effectiveFrom` is date-only `YYYY-MM-DD` and cannot be in the future.
  Provide both `unit` (≤ 40 chars) and positive `targetAmount` (≤ 2 decimals)
  for a measurable habit, or neither for a yes/no habit.
- **Active-habit check:** on login/signup the client calls `GET /v1/habits`;
  when `habits` is non-empty it displays them, and the separate create-habit
  page (reached from the header) submits `POST /v1/habits`.
- **Monthly entry shape:** `{ id, month: "YYYY-MM-DD", description, completedAt,
  createdAt, updatedAt }`. Habit responses also include `goal`, `milestone`,
  `currentSchedule` and `months` (plus `schedules` in detail responses).
- **AI toggle (later):** the same monthly-entry shape can be produced as
  proposals by an AI endpoint; nothing is saved until the client submits the
  normal create/update endpoints.

## Maintenance

Expired sessions and password resets (and used reset tokens) are purged
automatically every `CLEANUP_INTERVAL_SECONDS` by a timer in `src/server.js`
(started once immediately, unref'd so it does not hold the process open), or on
demand with `npm run db:cleanup` for external schedulers.
The server also logs and shuts down cleanly on `SIGINT`/`SIGTERM` (with a 10 s
forced-exit fallback) and on unhandled rejections/exceptions.

## Database rules

- **Migrations only — never `prisma db push`.** CHECK constraints, native enum
  types, triggers, deferred constraint triggers and `app_day()` live in
  `prisma/migrations/*/migration.sql` and would be dropped by `db push`.
- **The app owns its timezone.** Every "today"/"year" decision goes through
  `app_day(user.timezone)` in SQL or the matching `appDay()` helper in
  `src/lib/diary-day.js` (03:00 local rollover).
- **Atomic habit creation.** Inserting a `habits` row and its first
  `habit_schedules` row must happen in one transaction; deferred triggers
  reject a habit without a schedule and reject deleting a habit's last schedule.

Rules enforced by the database (see the migration for exact definitions):

| Rule | Where |
| --- | --- |
| `locale` ∈ `en`, `fr`; `check_ins.status` ∈ `done`, `skipped` | native enum types |
| `users.timezone` is a valid IANA name | `users_validate_timezone` trigger |
| `users.email` non-blank and unique; duplicate returns `409` | CHECK + unique index `users_email_key` |
| Password reset token hashes are unique and expire after creation | CHECK + unique constraints |
| Session token is 64 lowercase hex chars, `expires_at > created_at` | `sessions` CHECK constraints |
| Goal year ∈ 2026–2100; titles, journal bodies, AI kinds not blank | CHECK constraints |
| Per-habit monthly plan: unique `(habit_id, month)`, `month` is the first of a month, description non-blank and ≤ 2,000 chars | `habit_months` CHECKs + unique key |
| `milestones.description` optional text; `goals.is_default` marks the hidden per-year default goal | migration `3_habit_months_and_milestone_description` |
| Habit/task milestone must belong to the same goal | composite FK `(milestone_id, goal_id)` |
| Deleting a milestone unlinks habits/tasks | `milestones_unlink_children` trigger |
| Deleting a goal/user/habit cascades (goals, milestones, habits, schedules, habit months, check-ins, tasks, journal, AI requests, sessions, password resets) | FK `ON DELETE CASCADE` |
| Habit starts at `MIN(habit_schedules.effective_from)` and always has ≥ 1 schedule | deferred triggers |
| Measurable vs yes/no schedule rules; `unit` immutable per habit | CHECK constraints + `habit_schedules_validate` trigger |
| Check-in day within habit start and the user's current diary day; amount rules; skip budget per calendar month | `check_ins_validate` + deferred `check_ins_enforce_skip_budget` triggers |
| Journal entries cannot be future-dated | `journal_entries_validate_day` trigger |
| `updated_at` maintained even for raw SQL updates | `touch_updated_at` triggers |

Rules that remain application responsibilities: authorization/ownership
checks on every query (foreign resources return `404`), archiving hides records
from active lists and blocks new check-ins, new schedule versions cannot start
in the past, AI caps/retention, and validation of user input lengths.

## Tests

- `npm test` starts real HTTP servers on ephemeral loopback ports (via
  `app.listen(0)` and `fetch`) plus service-level unit tests, backed by an
  in-memory `FakeAuthRepo`, fake mailer and stub database. Covers immediate
  activation on registration (no email sent, no verification routes),
  password-strength rules (`422 fieldErrors`), duplicate email (`409
  email_taken`, case-insensitive, including the unique-constraint race),
  login/logout, single-use atomic password reset with session revocation,
  account deletion, profile/preferences read and `PATCH /v1/me` (including
  timezone validation against `pg_timezone_names`, read-only email, name
  clearing and per-account isolation), habits (active listing after login,
  atomic creation with default/explicit goal, first schedule and 1–12 monthly
  descriptions, 03:00 diary-month rollover, monthly completion/editing,
  archive/unarchive, deletion, CSRF and cross-account isolation), `appDay()`
  03:00/DST boundary tests, `express-validator` sanitization, malformed JSON /
  oversized body / wrong content type mapping, CSRF and CORS behaviour,
  production `__Host-` cookie + HSTS, and login rate limiting. No `.env`,
  database or SMTP is needed. It also asserts that every mounted route appears
  in `/docs.json` with a summary, description, operation id, tag and responses,
  that `/docs` serves Swagger UI with its bundle reachable, and that
  `DOCS_ENABLED=false` disables both docs routes.
- `npm run test:schema` (or `bash scripts/test-schema.sh`) creates a throwaway
  database on the local PostgreSQL socket, runs `prisma migrate deploy`, asserts
  `prisma migrate diff` reports no drift, then executes the database invariant
  checks (88 checks, including the email/password and reset tables added in
  `1_email_auth`, the removal of email-verification structures in
  `2_drop_email_verification`, and milestone descriptions, default-goal marker
  and per-habit monthly plans in `3_habit_months_and_milestone_description`).
  Set `TEST_DATABASE_URL` to use an existing
  disposable database. Requires `psql`, `createdb`, `dropdb`. This is separate
  from `npm test` because it needs PostgreSQL.

## Deviations from the specification

- **Email + password instead of Google Sign-In (FR-AUTH-01/02):** migration
  `1_email_auth` removes `google_sub` and adds `password_hash`,
  `email_verified_at`, `email_verifications` and `password_resets`. Email is now
  the unique login key and `POST /v1/auth/login` replaces the Google callback;
  accounts are deleted via `DELETE /v1/auth/account` (FR-AUTH-09).
  `2_drop_email_verification` then removes `email_verified_at` and
  `email_verifications`: there is no email verification step and accounts are
  active as soon as they register. Passwords must satisfy the
  `src/lib/password-policy.js` strength rules (8–72 characters with lowercase,
  uppercase, digit and special character).
- **`JWT_SECRET` is gone:** sessions are opaque random tokens, so no JWT secret
  is needed. `.env.example` and `loadEnv()` no longer require it.
- **Per-habit monthly plans (migration `3_habit_months_and_milestone_description`):**
  each habit may have 1–12 monthly summary entries (`habit_months`) with a
  required `description` and completion timestamp, and goal milestones gain an
  optional `description`. The API creates a hidden per-year default goal
  (`goals.is_default`) when a habit is created without a `goalId`, while still
  allowing explicit goals and milestones. The spec's goal-level milestones
  remain available for later goal endpoints.
- **Error codes added** for the new auth flows: `invalid_json`,
  `payload_too_large`, `unsupported_media_type`, `csrf_failed`,
  `rate_limited`, `invalid_token`, `invalid_credentials`, `email_taken`,
  `unauthenticated`.
