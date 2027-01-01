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
  including constraints, triggers and strict row-level security policies that
  Prisma cannot express);
- the **software specification** ([`docs/Habit_Diary_Software_Specification.pdf`](docs/Habit_Diary_Software_Specification.pdf)).

So far authentication with session/device management, profile/preferences,
full-account export (JSON or CSV ZIP), email reminders with optional Web Push, goals,
milestones, tasks, habits (creation with first schedule and per-habit monthly
plan, active listing, detail, monthly progress, archive/unarchive and
deletion), schedule versions, check-ins, derived habit progress/streaks and a
month calendar, habit analytics/insights (trends, heatmap, streaks and goal
progress), the Today view (expected habits, due/overdue open tasks, today's
journal entry and milestone/habit progress highlights), daily journal entries
(one per diary day with month browse), retention cleanup for expired auth rows
and AI request metadata, and the health check are implemented, together with
the optional AI planning assistant (proposal-only suggestions from a
configurable OpenAI-compatible provider, per-user limits, global spend guard
and call metadata logging).

## Stack

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 20+ (developed on Node 24), ESM, plain JavaScript |
| HTTP | Express 4 |
| Validation | `express-validator` 7 (sanitizers run in place: trim, lowercase) |
| Rate limiting | `express-rate-limit` 8 |
| Database | PostgreSQL 16+, Prisma Client 7 (`@prisma/client`, `@prisma/adapter-pg`, `pg`) |
| Passwords | `bcryptjs` (cost 12) |
| Email | `Sendliberty` transactional API (SMTP fallback via `nodemailer` 10) |
| Config | `dotenv` + fail-fast validation in `src/config/env.js` |
| API docs | OpenAPI 3.0 via `swagger-jsdoc` annotations, served by `swagger-ui-express` |
| Logging | Zero-dependency JSON logger with redaction in `src/config/logger.js` |
| Tests | Node.js built-in test runner (`node --test`) against a real ephemeral HTTP server and an in-memory repository |

## Setup

Row-level security (RLS) requires two PostgreSQL connections: a privileged
**owner/migration** role for schema changes and a restricted **runtime** role
(non-owner, `NOBYPASSRLS`) for the API.

```bash
npm install                    # also runs `prisma generate` via postinstall
cp .env.example .env           # DATABASE_URL = owner/migration connection

# 1. Create the restricted runtime role once (as a PostgreSQL admin/owner):
#    CREATE ROLE habit_diary_app LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

# 2. Point the runtime connection at that role (use the pooler URL in production):
#    DATABASE_URL_POOLED="postgresql://habit_diary_app:PASSWORD@host:5432/habit_diary?sslmode=require"

npm run db:deploy              # apply prisma/migrations using DATABASE_URL (owner)
psql "$DATABASE_URL" -v app_role=habit_diary_app -f scripts/setup-rls-role.sql
npm run dev                    # http://localhost:3000/healthz
```

`scripts/setup-rls-role.sql` is idempotent and grants the runtime role access
to the application tables, sequences and narrow privileged functions (and sets
default privileges for future tables created by the migration owner). Re-run it
after any migration that adds tables or when provisioning a role under another
name. If `DATABASE_URL_POOLED` is omitted the runtime falls back to
`DATABASE_URL`; strict RLS enforcement requires it to be configured with the
restricted role.

`GET /healthz` checks database connectivity: it returns
`200 {"status":"ok","database":"up"}`, or `503` with a `Retry-After` header and
the standard error envelope if PostgreSQL is unreachable.

## Deploying on Render (free services)

This repository includes a `render.yaml` Blueprint for a free Render **web
service** (`habit-diary-api`) running the API. The React frontend lives in its
own repository and has a matching `render.yaml` for a free Render **static
site** that proxies `/v1/*` to this API, keeping session cookies first-party.

1. Push both repositories to GitHub and import each `render.yaml` as a Render
   Blueprint (or create the services manually with the same build/start
   commands).
2. For the backend, set these required production variables in Render:

   | Variable | Value |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `TRUST_PROXY` | `1` (Render's edge proxy sends `X-Forwarded-For`) |
   | `DOCS_ENABLED` | `false` |
   | `DATABASE_URL` | Owner/direct PostgreSQL URL (Prisma migrations run in the build) |
   | `DATABASE_URL_POOLED` | Restricted non-owner `NOBYPASSRLS` role, ideally the Neon pooler URL |
   | `CORS_ORIGINS` | Exact frontend origin, e.g. `https://habit-diary-web.onrender.com` |
   | `APP_URL` | Same frontend origin (used in email links) |
   | `SL_API_KEY`, `SL_FROM` | Sendliberty API key and verified sender (e.g. `Habit Diary <sender@gmail.com>`) so transactional emails are delivered |
   | `PUSH_ENABLED`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | `true` + a fresh production VAPID pair from `npx web-push generate-vapid-keys` |
   | `AI_ENABLED`, `AI_API_KEY`, `AI_PROVIDER`, `AI_MODEL` | Optional AI assistant settings (for example Groq) |

   Keep `CORS_ORIGINS` and `APP_URL` exact (scheme + host, no trailing slash).
   Even though the frontend proxies `/v1/*` same-origin in the browser, the API
   still receives the frontend `Origin` header on writes and validates it
   against `CORS_ORIGINS` for CSRF protection.
3. Prefer the existing Neon database over a free Render Postgres instance
   (Render's free Postgres has a limited lifetime). The backend build runs
   `npm run db:deploy` to apply pending migrations. If you create a new database
   or restricted runtime role, also run:

   ```bash
   psql "$DATABASE_URL" -v app_role=habit_diary_app -f scripts/setup-rls-role.sql
   ```

   Re-run that after any migration that adds tables. Confirm `GET /healthz` on
   the backend URL returns `{"status":"ok","database":"up"}`.
4. Deploy the frontend static site with its `render.yaml`: build
   `npm ci --include=dev && npm run build`, publish `./dist`, and set
   `VITE_API_BASE_URL=/` at build time. Its rewrite rule must point `/v1/*` to
   the real backend URL (replace `https://habit-diary-api.onrender.com` if
   Render assigned a different hostname). The static site serves `/sw.js`
   directly with `Cache-Control: no-cache` and falls back to `/index.html` for
   client-side routes.
5. Verify from the frontend origin: sign in (the `__Host-session_token` cookie
   should be set on the frontend host), check `GET /v1/notifications` returns
   the expected `pushEnabled`/public key, and enable reminder preferences
   (email reminders are delivered through the configured mail transport;
   browser notifications additionally require push to be enabled).

**Important free-plan limitation:** a Render free web service spins down after
about 15 minutes without inbound traffic, which also stops the in-process
reminder dispatcher, email reminder delivery and retention timer. To receive
scheduled reminders reliably, keep the backend awake with an external uptime monitor
pinging `https://<backend>.onrender.com/healthz` every 10 minutes (one free
service fits within Render's 750 free instance hours per month), or use an
always-on paid instance. The first request after a spin-down can take about a
minute. Also remember that changing VAPID keys invalidates existing browser
subscriptions.

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start the API with `node --watch` |
| `npm start` | Start the API |
| `npm test` | Run unit + HTTP tests (`node --test tests/*.test.js`); needs no database or SMTP |
| `npm run test:schema` | Optional: migrate a throwaway PostgreSQL DB, check drift against `schema.prisma`, run invariant, RLS and admin-metrics checks |
| `npm run db:generate` | `prisma generate` |
| `npm run db:migrate` | `prisma migrate dev` |
| `npm run db:deploy` | `prisma migrate deploy` |
| `npm run db:reset` | `prisma migrate reset` |
| `npm run db:drift` | Verify the migrated DB matches `prisma/schema.prisma` |
| `npm run db:cleanup` | One-off purge of expired sessions/password resets, old AI request metadata and old request metrics |
| `npm run admin:grant -- <email>` | Promote an existing account to the `admin` role using the privileged `DATABASE_URL` (out-of-band; no public endpoint) |
| `npm run admin:revoke -- <email>` | Return an existing account to the `user` role |

## Environment variables

`.env.example` documents every variable. Only `DATABASE_URL` is required in
development; production additionally requires `CORS_ORIGINS` and either
`SL_API_KEY` + `SL_FROM` or `SMTP_HOST`.
Invalid or missing configuration fails fast at startup with a readable list of
issues (values are never printed). `.env` is git-ignored.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | — (required) | Privileged migration/owner connection string (`postgres://` or `postgresql://`), used by the Prisma CLI and as runtime fallback. It owns the tables and bypasses RLS, so never use it for the running API |
| `DATABASE_URL_POOLED` | `DATABASE_URL` | Runtime connection string for the restricted non-owner `NOBYPASSRLS` role (and pooler in production); used by the API and `db:cleanup`. Strict RLS requires setting this to the restricted role |
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `HOST` | `0.0.0.0` | Bind address |
| `PORT` | `3000` | HTTP port |
| `DOCS_ENABLED` | `true` | Serve Swagger UI at `/docs` and OpenAPI JSON at `/docs.json`; set `false` to hide docs (e.g. in production) |
| `TRUST_PROXY` | `0` | Number of trusted reverse-proxy hops. Leave `0` when directly exposed; a higher value lets clients spoof `X-Forwarded-For` (which rate limiting keys on) |
| `CORS_ORIGINS` | `http://localhost:5173` (required in production) | Comma-separated browser origins allowed with credentials |
| `APP_URL` | `http://localhost:5173` | Base URL of the **web client** used to build links in emails |
| `SESSION_LIFETIME_SECONDS` | `2592000` (30 days) | Session lifetime, min 60 |
| `PASSWORD_RESET_TTL_SECONDS` | `3600` (1 hour) | Reset token lifetime, min 60 |
| `CLEANUP_INTERVAL_SECONDS` | `86400` (24 hours) | How often the server purges expired auth rows and old AI request metadata, min 60 |
| `AI_REQUEST_RETENTION_DAYS` | `180` | Retention window for `ai_requests` metadata; rows older than this many days are purged, min 35 |
| `AI_REQUEST_PURGE_BATCH_SIZE` | `1000` | Maximum `ai_requests` rows selected/deleted per batch (1–10000) |
| `REQUEST_METRICS_RETENTION_DAYS` | `30` | Retention window for aggregated admin traffic metrics (1–365); only request counts per 10-second bucket are stored |
| `REQUEST_METRICS_FLUSH_SECONDS` | `5` | How often buffered request counters are flushed to PostgreSQL (1–60 s) |
| `AI_ENABLED` | `false` | Kill switch for the AI routes (`/v1/ai/*` return `503 ai_disabled` while false) |
| `AI_PROVIDER` | `groq` | `groq`, `openai-compatible` or `ollama` (selects the default base URL; `ollama` needs no key) |
| `AI_BASE_URL` | `https://api.groq.com/openai/v1` | OpenAI-compatible endpoint base URL; requests go to `{base}/chat/completions` |
| `AI_API_KEY` | unset | Provider key; sent as `Authorization: Bearer …` and required when enabled (except `ollama`). Never logged |
| `AI_MODEL` | `openai/gpt-oss-20b` | Model name sent to the provider and stored in `ai_requests.model` |
| `AI_TIMEOUT_MS` | `30000` | Whole-call timeout (1000–120000), including the single retry |
| `AI_USER_LIMIT_PER_MINUTE` | `5` | Per-user requests per rolling 60 s counted from `ai_requests`; over-limit → `429 ai_rate_limited` with `Retry-After` |
| `AI_USER_LIMIT_PER_DAY` | `20` | Per-user requests per rolling 24 h; over-limit → `429 ai_rate_limited` with `Retry-After` |
| `AI_HTTP_GLOBAL_LIMIT_PER_MINUTE` | `60` | In-memory global AI HTTP burst ceiling per minute; over-limit → `429 ai_rate_limited` with `Retry-After` |
| `AI_HTTP_GLOBAL_LIMIT_PER_DAY` | `300` | In-memory global AI HTTP ceiling per 24 h |
| `AI_HTTP_IP_LIMIT_PER_MINUTE` | `20` | In-memory per-IP AI HTTP ceiling per minute (applied before auth) |
| `AI_HTTP_IP_LIMIT_PER_DAY` | `100` | In-memory per-IP AI HTTP ceiling per 24 h |
| `AI_HTTP_USER_LIMIT_PER_MINUTE` | `12` | In-memory per-account AI HTTP ceiling per minute (after auth + validation) |
| `AI_HTTP_USER_LIMIT_PER_DAY` | `30` | In-memory per-account AI HTTP ceiling per 24 h |
| `EMAIL_HTTP_GLOBAL_LIMIT_PER_MINUTE` | `20` | In-memory global ceiling per minute across all email-triggering endpoints (below Sendliberty's 30/min limit) |
| `EMAIL_HTTP_GLOBAL_LIMIT_PER_DAY` | `150` | In-memory global ceiling per 24 h across all email-triggering endpoints |
| `EMAIL_HTTP_GLOBAL_LIMIT_PER_MONTH` | `3000` | In-memory global ceiling per 30 days; under Sendliberty's 3500/month Free quota |
| `EMAIL_HTTP_IP_LIMIT_PER_HOUR` | `25` | Combined per-IP ceiling per hour across register, login and forgot-password |
| `AI_DAILY_BUDGET_USD` | `1` | Global daily spend hard cap (UTC day) from `ai_requests.cost_usd`; at the cap calls return `503 ai_unavailable` |
| `AI_MONTHLY_BUDGET_USD` | `10` | Global monthly spend hard cap (UTC month) |
| `AI_PRICE_INPUT_PER_MILLION` | `0` | USD per million input tokens used to compute `cost_usd` (free tiers are 0; set real prices on a paid tier) |
| `AI_PRICE_OUTPUT_PER_MILLION` | `0` | USD per million output tokens |
| `AI_MAX_INPUT_CHARS` | `4000` | Prompt truncation limit for the serialized context sent to the provider |
| `AI_MAX_OUTPUT_TOKENS` | `1024` | Maximum tokens requested from the provider per call |
| `PUSH_ENABLED` | `false` | Enables Web Push delivery and subscription registration; when false, `POST /v1/notifications/subscriptions` returns `503 push_disabled`, but reminder emails still dispatch |
| `VAPID_PUBLIC_KEY` | unset | VAPID public key returned to browsers by `GET /v1/notifications`; required when `PUSH_ENABLED=true` |
| `VAPID_PRIVATE_KEY` | unset | VAPID private key used to sign pushes; required when enabled, never logged or returned |
| `VAPID_SUBJECT` | unset | VAPID contact (`mailto:…` or `http(s)://…`); required when enabled |
| `PUSH_DISPATCH_INTERVAL_SECONDS` | `60` | How often the server scans for due email and Web Push reminders (10–3600) |
| `PUSH_DISPATCH_WINDOW_SECONDS` | `90` | Delivery window after each scheduled local reminder time for email and Web Push (30–900) |
| `SL_API_KEY` | unset | Sendliberty API key (`Authorization: Bearer …`); server-side only, never expose in frontend code |
| `SL_FROM` | unset | Sendliberty sender, e.g. `Habit Diary <sender@gmail.com>`; must be set with `SL_API_KEY` and match a connected Gmail/Workspace account |
| `SMTP_HOST` | unset | Optional SMTP fallback when Sendliberty is not configured; if unset in development the app uses an Ethereal test inbox. Production needs Sendliberty or `SMTP_HOST` |
| `SMTP_PORT` | `587` | SMTP port (465 implies implicit TLS) |
| `SMTP_USER` / `SMTP_PASS` | unset | SMTP credentials; `SMTP_PASS` is required if `SMTP_USER` is set |
| `EMAIL_FROM` | `Habit Diary <noreply@habitdiary.app>` | Sender address for the SMTP fallback |
| `TEST_DATABASE_URL` | unset | Used by `scripts/test-schema.sh` to target an existing disposable database |
| `TEST_APP_ROLE` | unset | Required with `TEST_DATABASE_URL`: an existing non-owner `NOBYPASSRLS` role used for the RLS checks |

## Project structure

```text
src/
├── app.js                      # createApp(): middleware, routes, composition root (no listen)
├── server.js                   # entry point: env, DB, listen, cleanup + reminder dispatch timers, graceful shutdown
├── config/
│   ├── env.js                  # fail-fast environment validation
│   └── logger.js               # structured JSON logger + redaction
├── controllers/                # HTTP adapters: read request, call service, send reply
│   ├── ai.controller.js
│   ├── analytics.controller.js
│   ├── auth.controller.js
│   ├── export.controller.js
│   ├── goal.controller.js
│   ├── habit.controller.js
│   ├── health.controller.js
│   ├── journal.controller.js
│   ├── milestone.controller.js
│   ├── notification.controller.js
│   ├── profile.controller.js
│   ├── session.controller.js
│   ├── task.controller.js
│   └── today.controller.js
├── db/
│   ├── prisma.js               # PrismaClient singleton using the pg driver adapter
│   └── tenant-context.js       # AsyncLocalStorage tenant tx, set_config(), service proxy
├── docs/
│   └── swagger.js              # OpenAPI components + Swagger UI mounting (/docs, /docs.json)
├── lib/
│   ├── ai/
│   │   ├── provider.js         # OpenAI-compatible adapter: structured output, timeout, one retry
│   │   └── schemas.js          # per-kind prompts, JSON schemas and output sanitizers
│   ├── app-error.js            # typed operational errors
│   ├── crypto.js               # random token + SHA-256 hashing
│   ├── date-only.js            # YYYY-MM-DD validation/conversion + month arithmetic
│   ├── diary-day.js            # appDay(instant, timezone): 03:00 rollover rule
│   ├── habit-progress.js       # pure progress, streak and calendar derivation
│   ├── http-errors.js          # body-parser errors -> AppError (400/413/415)
│   ├── input-rules.js          # shared title/description/year/date/bool normalizers
│   ├── mailer.js               # Sendliberty-first sender + SMTP fallback + responsive email templates
│   ├── sendliberty.js          # Sendliberty POST /api/send client + error handling
│   ├── pagination.js           # opaque offset cursors + { items, nextCursor }
│   ├── password-policy.js      # 8-72 chars, lower/upper/digit/special rules
│   ├── push.js                 # web-push (VAPID) sender wrapper, disabled unless PUSH_ENABLED
│   ├── prisma-errors.js        # Prisma / PostgreSQL errors -> AppError
│   └── session-cookie.js       # cookie name/options helpers (__Host- in production)
├── middlewares/
│   ├── authenticate.js         # session cookie -> req.user
│   ├── error-handler.js        # stable error envelope
│   ├── rate-limit.js           # express-rate-limit instances
│   ├── require-same-origin.js  # CSRF origin check on unsafe methods
│   └── validate.js             # express-validator chains + 422 formatter
├── repositories/               # all Prisma queries
│   ├── ai-request.repository.js # AI call logging, quota windows, spend sum + retention purge
│   ├── analytics.repository.js # insight facts (goals, habits, check-ins, journal)
│   ├── auth.repository.js
│   ├── export.repository.js    # full account snapshot for export
│   ├── goal.repository.js      # goals, milestones, tasks and Today queries
│   ├── habit.repository.js     # habits, schedules, check-ins, monthly plans, Today
│   ├── journal.repository.js   # daily journal entries
│   ├── notification.repository.js # reminder preferences, push subscriptions and email/push delivery dedupe
│   └── health.repository.js
├── routes/
│   ├── v1/index.js
│   ├── v1/ai.routes.js          # AI planning suggestions (/v1/ai)
│   ├── v1/auth.routes.js
│   ├── v1/checkIns.routes.js   # check-ins by habit and day (/v1/check-ins)
│   ├── v1/export.routes.js     # account data export (/v1/me/export)
│   ├── v1/goals.routes.js      # goals, milestones and tasks under a goal (/v1/goals)
│   ├── v1/habits.routes.js     # habits, schedules, check-ins, plans (/v1/habits)
│   ├── v1/insights.routes.js   # habit analytics (/v1/insights)
│   ├── v1/journal.routes.js    # daily journal entries (/v1/journal)
│   ├── v1/me.routes.js         # profile & preferences (/v1/me)
│   ├── v1/milestones.routes.js # milestone read/update/delete (/v1/milestones)
│   ├── v1/notifications.routes.js # reminder preferences and push subscriptions (/v1/notifications)
│   ├── v1/sessions.routes.js   # active sessions and device revoke (/v1/me/sessions)
│   ├── v1/tasks.routes.js      # task read/update/delete (/v1/tasks)
│   └── v1/today.routes.js      # daily view (/v1/today)
└── services/                   # business rules and orchestration
    ├── ai.service.js            # AI orchestration: limits, budget guard, logging, sanitization
    ├── analytics.service.js     # insight aggregation: trends, heatmap, streaks, goals
    ├── auth.service.js
    ├── export.service.js        # account snapshot + JSON/ZIP rendering
    ├── goal.service.js
    ├── habit.service.js
    ├── health.service.js
    ├── journal.service.js
    ├── milestone.service.js
    ├── notification.service.js  # reminder prefs, subscriptions, periodic dispatch
    ├── profile.service.js
    ├── retention.service.js      # expired auth + AI metadata retention run
    ├── task.service.js
    └── today.service.js

scripts/
├── cleanup-expired.js          # one-off expired auth + AI metadata retention purge
├── setup-rls-role.sql          # grants the restricted runtime role its table/function access
└── test-schema.sh              # DB invariant + restricted-role RLS suite (requires local PostgreSQL)

tests/
├── helpers/fake-ai-request-repo.js # in-memory ai_requests (logging, windows, spend, retention)
├── helpers/fake-ai-provider.js # scripted AI provider double for service/HTTP tests
├── helpers/fake-auth-repo.js   # in-memory repository, fake mailer, stub DB
├── helpers/fake-feature-repos.js # in-memory analytics/export/notification repositories + push sender
├── helpers/fake-habit-repo.js  # in-memory goals/milestones/tasks/habits/schedules/check-ins/plans
├── helpers/fake-journal-repo.js # in-memory journal entries
├── ai.provider.test.js        # adapter request shape, retry, timeout and error mapping
├── ai.service.test.js         # proposals, sanitization, limits, budget, logging, ownership
├── analytics.service.test.js  # summaries, buckets, heatmap, streaks, goals and insights API
├── auth.repository.test.js     # repository query/method tests
├── auth.service.test.js        # auth service tests
├── daily-tracking.service.test.js # schedule versions, check-ins, skip budget, Today
├── diary-day.test.js           # 03:00 rollover boundary + DST tests
├── export.service.test.js      # CSV escaping, JSON/ZIP snapshots and export API
├── goal-planning.service.test.js  # goals, milestones, tasks rules and ordering
├── habit-progress.service.test.js # progress/calendar service ownership + validation
├── habit-progress.test.js      # daily/weekly streaks, pauses, archives, calendars
├── habit.service.test.js       # habit + monthly plan validation/service tests
├── http.test.js                # HTTP behaviour over real fetch()
├── journal.service.test.js     # journal entries + Today tasks/journal/highlights
├── notification.service.test.js # preferences, subscriptions, dispatch dedupe/removal and API
├── profile.service.test.js     # profile validation/update tests
├── retention.service.test.js   # bounded AI metadata purge, cutoff and batching
├── session-management.test.js  # session listing/revoke, touch throttling and API
└── tenant-context.test.js      # tenant transaction context, nested tx + service proxy
```

Request flow: `route -> controller -> service -> repository -> Prisma -> PostgreSQL`.
Controllers never query Prisma; services never touch Express request/response
objects except through plain arguments; repositories hold every Prisma query.
User-scoped services are wrapped so each call runs inside a transaction with
`app.current_user_id` set for RLS; repositories use the AsyncLocalStorage-aware
DB proxy so existing query methods automatically share that transaction.

`createApp({ db, env, corsOrigins, mailer, ...repositories, ...services })`
returns an Express app without listening. Tests inject in-memory repositories,
fake services (AI, export, analytics, notifications, push sender) and a fake
mailer; `server.js` is the only place that calls `listen()` and starts the
retention and reminder-dispatch timers.

## API documentation (Swagger UI)

With the server running, open **http://localhost:3000/docs** for the interactive
Swagger UI. The raw OpenAPI 3.0.3 document is served at **`GET /docs.json`**.

- The spec is assembled by `swagger-jsdoc` from `@openapi` annotations in
  `src/app.js` (health) and `src/routes/v1/*.js` (auth, profile, sessions,
  export, habits, today, journal, goals, milestones, tasks, AI, insights,
  notifications), merged with reusable components in `src/docs/swagger.js`.
- Every mounted endpoint is listed with a descriptive summary, operation id, tag
  and documented responses/errors: **Health** (`GET /healthz`), **Auth**
  (`POST /v1/auth/register`, `POST /v1/auth/login`,
  `POST /v1/auth/forgot-password`, `POST /v1/auth/reset-password`,
  `POST /v1/auth/logout`, `POST /v1/auth/logout-all`, `GET /v1/auth/me`,
  `DELETE /v1/auth/account`), **Profile** (`GET /v1/me`, `PATCH /v1/me`,
  `GET /v1/me/sessions`, `DELETE /v1/me/sessions/{id}`,
  `GET /v1/me/export`), **Habits** (`/v1/habits` CRUD, monthly entries,
  schedule versions, progress, calendar, check-ins and
  `/v1/check-ins/{habitId}/{day}`), **Today** (`GET /v1/today`),
  **Journal** (`GET/PUT /v1/journal` and `GET/PUT/DELETE /v1/journal/{day}`),
  **Goals** (`/v1/goals` CRUD), **Milestones** (`/v1/goals/{goalId}/milestones`
  and `/v1/milestones/{id}`), **Tasks** (`/v1/goals/{goalId}/tasks` and
  `/v1/tasks/{id}`), **AI** (`POST /v1/ai/suggestions`), **Insights**
  (`GET /v1/insights`) and **Notifications** (`/v1/notifications`,
  `/v1/notifications/preferences`, `/v1/notifications/subscriptions`).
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
  Malformed JSON → `400 invalid_json`; body over 1 MB (over 16 KB for
  `/v1/ai/*`) → `413 payload_too_large`.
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
- Rate limiting uses the standard `express-rate-limit` middleware (npm
  package; note that the unrelated `rate-limit` npm package is a legacy
  function queue, not HTTP request limiting middleware). Every endpoint is
  covered; limits return `429 rate_limited` with a JSON error envelope,
  `Retry-After`, and `RateLimit-*` headers. AI routes return
  `429 ai_rate_limited` with `details.window` (`"minute"`/`"day"`).

  | Scope | Limit |
  | --- | --- |
  | Global fallback per IP (all routes, docs, health, unknown paths) | 600 / 15 min |
  | Swagger docs (`/docs`, `/docs.json`) per IP | 60 / min |
  | `/v1` per IP (all endpoints) | 300 / 15 min |
  | Authenticated account per user (all reads/writes) | 300 / 15 min |
  | Authenticated writes per user (`POST`/`PUT`/`PATCH`/`DELETE`) | 120 / 15 min |
  | `/v1/auth` per IP (aggregate) | 30 / 15 min |
  | Login, per IP + email (failed attempts only) | 10 / 15 min |
  | Register per IP | 10 / hour |
  | Forgot password per IP | 5 / 15 min |
  | Forgot-password email per recipient address | 3 / 15 min |
  | Sign-in notification email per account address | 5 / 15 min |
  | Combined email triggers per IP (register, login, forgot) | 25 / hour |
  | Global email triggers across all endpoints | 20 / min, 150 / 24 h, 3000 / 30 days |
  | Reset password per IP | 10 / 15 min |
  | Account deletion per user | 5 / hour |
  | Account export per user | 10 / hour |
  | Notification preferences / unsubscribe per user | 60 / 15 min |
  | Push subscription create per user | 30 / hour |
  | `/healthz` per IP | 120 / min |
  | AI per IP (before auth) | 20 / min, 100 / 24 h |
  | AI per user (after auth + validation) | 12 / min, 30 / 24 h |
  | AI global (all users) | 60 / min, 300 / 24 h |
  | AI persisted per-user quota / spend caps | see AI section below |

  Edge limiters run before body parsing wherever possible, and AI routes use
  a 16 KB JSON body cap. The AI HTTP limiters complement—not replace—the
  persisted `ai_requests` quotas, one-in-flight guard, spend caps, timeout,
  retry and schema validation in `AiService`.

  Email-trigger limiters only count successful responses (the ones that attempt
  a send) and are layered on **all three** email-producing endpoints:
  `POST /v1/auth/register` (welcome), `POST /v1/auth/login` (sign-in alert) and
  `POST /v1/auth/forgot-password` (reset). Per-recipient keys are normalized
  email addresses, so rotating IPs cannot flood one inbox, while global
  minute/day/month caps keep a distributed attacker from exhausting the
  Sendliberty quota. When exceeded they return `429 rate_limited` with
  `Retry-After`.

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

There is no email verification step: a new account can sign in immediately.
Transactional emails are sent through Sendliberty (with both responsive HTML and
plain-text bodies) when `SL_API_KEY` and `SL_FROM` are configured:

- sign-up: a welcome email with a link to `{APP_URL}`
- sign-in: a security notification with the UTC time, device/user agent and a
  link to `{APP_URL}/forgot-password`
- forgot password: a reset email with a prominent button **and** the full URL
  displayed as a fallback link, pointing at
  `{APP_URL}/reset-password?token=…`

Email delivery failures are logged without blocking registration, sign-in or
the generic forgot-password response. Workers/render deployments must restart
after changing email environment variables so the new values are loaded.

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

### Sessions and devices (`/v1/me/sessions`)

All routes require a valid session cookie and only see the signed-in user's
sessions. Session ids are random UUIDs (`sessions.id`), never the session token
hash.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/me/sessions` | Lists non-expired sessions ordered by most recent activity: `{ "sessions": [{ "id", "createdAt", "lastUsedAt", "expiresAt", "userAgent", "current" }] }`. `current` marks the requesting session. |
| DELETE | `/me/sessions/:id` | Revokes one owned session and returns `{ "message": "Session revoked.", "current" }`. Revoking the current session also clears the cookie; `404` for another account's or an unknown id, `422` for a non-UUID id. |

`last_used_at` is refreshed opportunistically by the `SECURITY DEFINER`
`auth_touch_session` function at most once every five minutes per session, so
authenticated requests do not write on every call. Migration `7_session_metadata`
adds the `id`, `last_used_at` and `user_agent` session columns; user agents are
trimmed to 512 characters. Push subscriptions created by a session are deleted
when that session is revoked (`ON DELETE CASCADE`).

### Account export (`/v1/me/export`)

`GET /v1/me/export?format=json|csv` (default `json`) downloads all account
content for the signed-in user as an attachment with `Cache-Control: no-store`:

- `format=json`: one JSON document with `formatVersion: 1`, `user` (public
  profile fields), `goals` (including nested `milestones`, `tasks` and `habits`
  with `schedules`, `months` and `checkIns`), `journalEntries` and
  `notificationPreferences` (or `null`).
- `format=csv`: a ZIP archive containing one CSV per dataset: `profile.csv`,
  `goals.csv`, `milestones.csv`, `tasks.csv`, `habits.csv`,
  `habit_schedules.csv`, `habit_months.csv`, `check_ins.csv`,
  `journal_entries.csv` and `notification_preferences.csv` (RFC 4180 escaping,
  empty values blank).
- Secrets are never exported: no password hashes, session tokens, push
  endpoints/keys or AI request metadata. `?format=xml` returns `422
  validation_error`.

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
| GET | `/habits/:id/schedules` | Lists the habit's schedule versions, newest `effectiveFrom` first, as `{ "schedules": [...] }`. |
| POST | `/habits/:id/schedules` | Appends a schedule version effective on/after the current diary day and returns `201 { "schedule": {...} }`. |
| GET | `/habits/:id/schedules/effective` | Returns `{ "day", "schedule" }` for the version applicable on `?day=` (default: current diary day); `schedule` is `null` before the habit start date. |
| PATCH | `/habits/:id/schedules/:effectiveFrom` | Corrects the schedule version effective today in place (today only). |
| GET | `/habits/:id/progress` | Computed progress and streak as of the user's current diary day; optional `?month=YYYY-MM` selects the summarized month (default current diary month). |
| GET | `/habits/:id/calendar` | Calendar for `?month=YYYY-MM` (default current diary month) with every day's state and check-in. |
| GET | `/habits/:id/check-ins` | Lists check-ins in `?from=&to=` (default: current diary month, max 366 days), oldest first, with `skipBudget` for the month of `from`. |
| PUT | `/habits/:id/check-ins` | Idempotently records/updates a check-in; `day` defaults to the current diary day. Returns `{ "checkIn": {...} }`. |
| GET | `/check-ins/:habitId/:day` | Returns one check-in as `{ "checkIn": {...} }` or `404`. |
| PUT | `/check-ins/:habitId/:day` | Idempotently records/updates the check-in for the path day (authoritative); returns `{ "checkIn": {...} }`. |
| DELETE | `/check-ins/:habitId/:day` | Clears a recorded check-in and returns `{ "message": "Check-in deleted." }`. |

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

## Daily tracking API (schedules, check-ins, Today)

All routes require a valid session cookie and are scoped to the signed-in user
(foreign habits return `404 not_found`).

### Schedule versions

- **Append-only history.** A habit's schedule is a list of versions keyed by
  `effectiveFrom` (`YYYY-MM-DD`). `POST /v1/habits/:id/schedules` appends a
  version whose `effectiveFrom` defaults to the current diary day and must be
  on or after it; past dates return `422 schedule_effective_in_past` and an
  existing date returns `409 schedule_exists`. Duplicate/historical versions
  cannot be overwritten.
- **Immutable unit.** Measurable vs yes/no (`unit` / `targetAmount`) is fixed for
  the lifetime of the habit; changing it in any version returns
  `422 unit_immutable`. Other omitted fields default from the newest existing
  version; validation follows the creation rules (`timesPerWeek` 1–7,
  `skipsPerMonth` 0–31, boolean `paused`, positive `targetAmount` with ≤ 2
  decimals paired with a ≤ 40-char `unit`).
- **Today's version** may be corrected in place with
  `PATCH /v1/habits/:id/schedules/:effectiveFrom` only when `effectiveFrom`
  equals the current diary day. Past versions are read-only
  (`422 schedule_effective_in_past`); future versions return
  `422 schedule_not_editable` and must be edited as new versions after they take
  effect. At least one of `timesPerWeek`, `unit`, `targetAmount`,
  `skipsPerMonth` or `paused` is required (`422 fieldErrors.request`).
- Schedule responses serialize as `{ effectiveFrom, timesPerWeek, unit,
  targetAmount, skipsPerMonth, paused, createdAt }`; `currentSchedule` on habit
  and Today responses is the version effective on the current diary day (future
  versions are never used as the current schedule).
- Archived habits and habits under archived goals reject new schedule versions
  with `409 habit_archived` / `goal_archived`.

### Check-ins

- **Idempotent upsert** keyed by `(habit, day)`: `PUT /v1/habits/:id/check-ins`
  defaults `day` to the current diary day; `PUT /v1/check-ins/:habitId/:day`
  uses the path day. Both return `{ "checkIn": { habitId, day, status, amount,
  createdAt, updatedAt } }`; repeated writes update the same row and preserve
  `created_at`. Earlier days may be backfilled; days before the habit start
  date return `422 checkin_before_start` and days after the current diary day
  return `422 checkin_in_future`.
- **Status and amount rules.** `status` is `done` or `skipped`. For a measurable
  habit, `done` requires a positive `amount` with at most 2 decimals
  (`422 amount_required` / `invalid_amount`); `skipped` requires no amount
  (`422 amount_not_allowed`). Yes/no habits never accept an amount
  (`422 amount_not_allowed`).
- **Skip budget.** Skipped days count against the calendar month's
  `skipsPerMonth` limit. Updating the same skipped day does not double-count;
  changing a skipped day to `done` frees one skip and a new month resets the
  budget. Exhausted skips return `409 skip_budget_exhausted` with
  `details: { limit, used, remaining, month }` whether caught in the service or
  mapped from the database trigger.
- **Archived and paused days.** Archived habits or habits under archived goals
  reject **new** check-ins with `409 habit_archived` / `goal_archived`, while
  existing check-ins remain editable. During a `paused` schedule version
  check-ins remain optional and are still accepted.
- `GET /v1/habits/:id/check-ins` returns `{ from, to, checkIns, skipBudget }`
  where `skipBudget` is `{ month, limit, used, remaining }` for the month of
  `from` (limit is `null` if no schedule covers that month). Ranges over 366
  days or with `from > to` return `422 validation_error`.

### Progress, streaks and calendar

Progress and calendar states are derived on read from check-ins and the
schedule version in force on each day; no progress table is stored. Both routes
require a session cookie, scope to the signed-in user (`404 not_found` for
foreign habits) and validate `month` as `YYYY-MM` (`422 fieldErrors.month`);
`month` defaults to the current diary month and `asOf` is the user's current
diary day (03:00 local rollover).

`GET /v1/habits/:id/progress` returns:

```json
{
  "asOf": "2026-12-21",
  "streak": { "current": 4, "mode": "daily", "timesPerWeek": 7, "unit": "days" },
  "month": { "month": "2026-12", "expected": 10, "done": 4, "skipped": 1, "missed": 4, "pending": 1, "covered": 5 },
  "total": { "since": "2026-12-01", "expected": 10, "done": 4, "skipped": 1, "missed": 4, "pending": 1, "covered": 5 }
}
```

- **Expected days** are schedule days from the habit start date to the current
  diary day that are not archived, not paused and not future. `skipped` counts
  toward `covered` (with `done`) and remains an expected day. Today without a
  check-in is `pending`, not missed; past expected days without a check-in are
  `missed`. Days after archiving (the earliest `archivedAt` on the habit or its
  goal, converted to the user's diary day) are excluded from expectations, while
  earlier history is preserved.
- **Daily target (`timesPerWeek = 7`)**: a day is satisfied by `done` or
  `skipped`; the streak counts consecutive satisfied days, and a missed expected
  day resets it. `streak.mode` is `daily` and `unit` is `days`.
- **Weekly target (`timesPerWeek < 7`)**: ISO Monday–Sunday weeks. Skipped,
  paused and archived days are removed from that week's expectations; a week is
  satisfied when at least `timesPerWeek` days are done, or all expected days
  when fewer than `timesPerWeek` remain. An unsatisfied completed week resets
  the streak; the in-progress week is neutral until satisfied, then counts.
  `streak.mode` is `weekly` and `unit` is `weeks`. The target and streak mode
  follow the schedule version in force for the evaluated week ending day / today.
- `month` summarizes only the requested month; `total` summarizes all expected
  days since the habit started.

`GET /v1/habits/:id/calendar?month=YYYY-MM` returns
`{ asOf, month, days: [...] }` with every calendar day of the month in order.
Each day has `{ day, state, expected, paused, checkIn }`:

- `state` is `done`, `skipped`, `missed` (expected past day without a check-in),
  `pending` (expected today without a check-in yet), `paused`, `future`,
  `before_start` (before the first schedule version) or `archived` (at/after the
  archive boundary on non-future days).
- Schedule versions apply per day; optional check-ins recorded on paused or
  archived days are still returned in `checkIn` with `expected: false`.

### Today

`GET /v1/today` returns the aggregate read model for the current diary day
(03:00 local rollover in the user's timezone):

```json
{
  "diaryDay": "2026-12-21",
  "timezone": "Africa/Douala",
  "habits": [
    {
      "id": 1,
      "title": "Morning run",
      "goalId": 1,
      "currentSchedule": { "effectiveFrom": "2026-12-01", "timesPerWeek": 3, "unit": "km", "targetAmount": 5, "skipsPerMonth": 2, "paused": false },
      "todayCheckIn": null,
      "expected": true,
      "skipBudget": { "month": "2026-12", "limit": 2, "used": 0, "remaining": 2 }
    }
  ]
}
```

Active non-archived habits under active goals whose applicable schedule version
is not paused are returned, oldest first, with the current schedule, today's
check-in (or `null`) and the month's skip budget. Archived habits, habits under
archived goals and paused habits are excluded.

The response also includes:

- `tasks`: open tasks due today or overdue under active goals, earliest due date
  first, each with `goalTitle` and `milestoneTitle` (or `null`). Upcoming,
  undated, completed and archived-goal tasks are excluded.
- `journalEntry`: today's journal entry (`{ day, body, createdAt, updatedAt }`)
  or `null` when none exists.
- `highlights`: `habits` with today's `{ expected, done, skipped }` counts, and
  `milestones` with `{ total, completed }` counts across active goals plus up to
  5 incomplete milestones each in `overdue` (`dueDate < diaryDay`), `dueToday`
  and `upcoming` (`dueDate > diaryDay`), earliest due date first. Milestone
  highlights carry `id`, `goalId`, `goalTitle`, `title`, `description` and
  `dueDate`.

## Journal API (`/v1/journal`)

All routes require a valid session cookie and are scoped to the signed-in user.
There is at most one entry per diary day; `day` defaults to the user's current
diary day (03:00 local rollover) when omitted from `PUT /v1/journal`.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/journal` | Month browse: `?month=YYYY-MM` (default: current diary month) returns `{ "month", "entries": [{ "day", "updatedAt" }] }` for days with entries, oldest first. Bodies are omitted. |
| PUT | `/journal` | Upserts an entry with body `{ "body", "day"? }`; default day is the current diary day. Returns `{ "entry": {...} }` or `{ "entry": null }` when a blank body clears it. |
| GET | `/journal/:day` | Returns `{ "entry": { day, body, createdAt, updatedAt } }` or `{ "entry": null }` when no entry exists. |
| PUT | `/journal/:day` | Upserts the entry for the path day with `{ "body" }` (max 20,000 characters, preserved verbatim). Blank/whitespace-only body deletes the entry and returns `{ "entry": null }`. |
| DELETE | `/journal/:day` | Deletes the entry and returns `{ "message": "Journal entry deleted." }`; `404 not_found` when absent. |

Journal rules:

- **Day rules.** Past days may be backfilled and edited; entries for future
  diary days are rejected with `422 journal_day_in_future` (enforced in the
  service and mapped from the `journal_entries_validate_day` trigger). The
  default day uses the user's current diary day.
- **Body rules.** `body` is required on save and must be a string up to 20,000
  characters; storage keeps the text verbatim. Empty or whitespace-only bodies
  delete the entry instead of storing a blank (`422 validation_error` with
  `details.fieldErrors.body` for invalid input).
- **Timestamps.** `createdAt` is preserved on update and `updatedAt` refreshes;
  unknown fields are ignored.
- **Privacy.** Entries are visible only to their owner and journal bodies are
  never logged; Today includes only the signed-in user's today entry.

## Goals, milestones and tasks API

All routes require a valid session cookie. Every query is scoped to the
signed-in user; foreign ids return `404 not_found`. The hidden per-year default
goal (`isDefault: true`, used by habits created without `goalId`) is excluded
from every goal endpoint: it never appears in lists and cannot be fetched,
updated or deleted through `/v1/goals`.

### Goals (`/v1/goals`)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/goals` | Lists visible goals as `{ items, nextCursor }`. Query `year` (2026–2100), `archived` (`true`/`false`, default `false`), `limit` (1–100, default 20) and opaque `cursor`. Ordered by archived state (active first), year descending, creation order. Each card has `counts: { milestones, habits, tasks, checkIns, schedules }`. |
| POST | `/goals` | Creates a goal with required `title` (trimmed 1–200), optional `description` (≤ 2,000; blank/null stores `null`) and optional `year` (2026–2100, defaults to the diary year). Returns `201 { "goal": {...} }` with zeroed counts. |
| GET | `/goals/:id` | Goal detail: `{ goal }` including `milestones` (position order), `habits` (current schedule + monthly plan), `tasks` (default task order), `counts` and derived `progress` (`milestones.total/completed`, `habits.total/active`, `tasks.total/completed`). |
| PATCH | `/goals/:id` | Updates `title`, `description`, `year` and/or `archived` (at least one required). Archiving sets `archivedAt` once; unarchiving clears it. Returns the updated detail. |
| DELETE | `/goals/:id` | Permanently deletes the goal and cascades to its milestones, tasks, habits, schedules, check-ins and monthly plans. Returns `{ "message": "Goal deleted." }`. |

### Milestones (`/v1/goals/:goalId/milestones`, `/v1/milestones`)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/goals/:goalId/milestones` | Returns `{ "milestones": [...] }` ordered by `position` then `id`. |
| POST | `/goals/:goalId/milestones` | Creates a milestone (`title` required 1–200; optional `description` ≤ 2,000, `dueDate` `YYYY-MM-DD`, non-negative `position`). Omitted `position` appends after the current maximum. Returns `201 { "milestone": {...} }`. |
| PUT | `/goals/:goalId/milestones/order` | Atomically reorders milestones. Body `{ "milestoneIds": [...] }` must contain every milestone of the goal exactly once with no foreign ids or duplicates (`422 fieldErrors.milestoneIds` otherwise). Writes positions `0..n-1` in one transaction and returns `{ "milestones": [...] }`. |
| GET | `/v1/milestones/:id` | Returns `{ "milestone": {...} }`. |
| PATCH | `/v1/milestones/:id` | Updates `title`, `description`, `dueDate`, `position` and/or `completed` (at least one required). `dueDate: null` clears it; `completed: true` sets `completedAt` if empty and preserves an existing timestamp, `false` clears it. |
| DELETE | `/v1/milestones/:id` | Deletes the milestone and returns `{ "message": "Milestone deleted." }`. Habits and tasks attached to it survive in the same goal with `milestoneId` set to `null` via the database trigger. |

Milestone responses serialize as `{ id, goalId, title, description, dueDate,
position, completedAt, createdAt, updatedAt }`.

### Tasks (`/v1/goals/:goalId/tasks`, `/v1/tasks`)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/goals/:goalId/tasks` | Paginated `{ items, nextCursor }`. Optional filters: `milestoneId`, `status` (`open`/`completed`), `due` (`overdue`, `due_today` (alias `today`), `upcoming`, `none`), `limit` (1–100, default 20), opaque `cursor`. Default order: open before completed (`completedAt` asc nulls first), `dueDate` asc with nulls last, creation order, id. Due states are relative to the user's current diary day. |
| POST | `/goals/:goalId/tasks` | Creates a task with required `title` (trimmed 1–200) and optional `dueDate` (`YYYY-MM-DD`) and `milestoneId`. The milestone must belong to the same goal; otherwise `422 fieldErrors.milestoneId`. Returns `201 { "task": {...} }`. |
| GET | `/v1/tasks/:id` | Returns `{ "task": {...} }`. |
| PATCH | `/v1/tasks/:id` | Updates `title`, `dueDate`, `milestoneId` and/or `completed` (at least one required). `dueDate: null` clears the date; `milestoneId: null` unlinks the milestone, while a non-null milestone must belong to the task's current goal (`422 fieldErrors.milestoneId`); `completed` follows the same preserve/clear semantics as milestones. Re-parenting to another goal is not supported. |
| DELETE | `/v1/tasks/:id` | Deletes the task and returns `{ "message": "Task deleted." }`. |

Task responses serialize as `{ id, goalId, milestoneId, title, dueDate,
completedAt, createdAt, updatedAt }`.

### Pagination

Goal and task lists (and `GET /v1/goals`) use opaque base64url offset cursors:
pass the previous response's `nextCursor` as `cursor`; `nextCursor` is `null` on
the last page. `limit` defaults to 20 and must be 1–100; invalid `limit` or
`cursor` returning `422 validation_error` with `fieldErrors.limit` /
`fieldErrors.cursor`. Lists are stable for a fixed ordering and dataset.

## Insights API (`/v1/insights`)

`GET /v1/insights?range=30d|90d|12m` (default `30d`) requires a session cookie
and returns derived analytics for the signed-in user as of their current diary
day:

- `asOf`, `timezone`, `range: { key, from, to, bucket }` (`30d` → daily
  buckets, `90d` → ISO weekly buckets, `12m` → monthly buckets).
- `summary`: `activeHabits`, `trackedHabits`, `journalEntries` and
  `expected`/`done`/`skipped`/`missed`/`pending` counts with `completionRate`
  (`done / (done + missed + skipped)`, `0` when the denominator is zero).
- `trend`: per-bucket counts; `heatmap`: per-day counts for the range.
- `habits`: per-habit totals, current schedule, pause flag and streak;
  `streaks`: active habits sorted by current streak; `goals`: per-goal
  milestone/task/habit progress and planned/actual counts.
- `week`: current ISO week (`start`, `end`, `journalEntries` and counts).
- Only active schedule opportunities are counted (paused, archived and
  pre-start days are excluded). An unsupported `range` returns `422
  validation_error`.

## Notifications API (`/v1/notifications`)

Daily and weekly reminder preferences deliver **email** through the configured
mail transport (Sendliberty or SMTP) at the user's chosen local time. Optional
Web Push (VAPID) is delivered in addition when `PUSH_ENABLED=true` with
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`. Routes require a
session cookie and are scoped to the signed-in user. No SMS provider is used.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/notifications` | Returns `{ "pushEnabled", "publicKey", "preferences", "subscriptions" }`. `publicKey` is `null` when disabled; `preferences` is `{ dailyReminderEnabled, dailyReminderTime, weeklyReviewEnabled, weeklyReviewDay, weeklyReviewTime }`; each subscription exposes only `{ id, createdAt, lastUsedAt, userAgent }`. |
| PATCH | `/notifications/preferences` | Partially updates `dailyReminderEnabled`, `dailyReminderTime` (`HH:MM`), `weeklyReviewEnabled`, `weeklyReviewDay` (ISO weekday 1–7) and/or `weeklyReviewTime` (`HH:MM`); returns `{ "preferences": {…} }`. At least one field is required. Times are local wall-clock values in the user's profile timezone; defaults are off, 09:00 daily and Sunday 10:00 weekly. Preferences can be saved even while push is disabled; enabled reminders are delivered by email. |
| POST | `/notifications/subscriptions` | Registers a browser `PushSubscription` for the current session: body `{ "endpoint", "keys": { "p256dh", "auth" } }`; returns `201 { "subscription": { id, createdAt, lastUsedAt, userAgent } }`. The same browser endpoint is reassigned to the new account on sign-in; signing out or revoking the session deletes its subscriptions. Returns `503 push_disabled` while push is disabled. |
| DELETE | `/notifications/subscriptions/:id` | Deletes one owned subscription and returns `{ "message": "Push subscription removed." }`; `404` for unknown/foreign ids, `422` for non-UUID ids. |

Reminder dispatch runs in `server.js` every `PUSH_DISPATCH_INTERVAL_SECONDS`.
Email dispatch runs independently of `PUSH_ENABLED`; Web Push runs only when
push is enabled. `NotificationService.dispatchDue()` calls
`email_due_reminders(now, window)` to find due email reminders for every user
with an enabled preference (no browser push subscription required), and
`push_due_reminders(now, window)` for Web Push reminders. Both resolve local
times in the user's profile timezone, skip daily reminders when no habits are
pending today, deduplicate one delivery per user/kind/period in
`email_reminder_deliveries` and per endpoint/kind/period in `push_deliveries`,
and release the claim on failure so a later scan can retry. Weekly reviews are
always sent on the configured day. Emails are localized from the user's
`locale` and include HTML and plain-text bodies. Web Push removes subscriptions
whose push service returns `404`/`410`. Delivery rows older than 90 days are
purged after each scan. Push endpoints and keys and recipient email addresses
are stored only for delivery and are never returned by the API or included in
account exports; email delivery logs redact addresses.

## AI planning API (`/v1/ai`)

The AI assistant is optional and **off by default** (`AI_ENABLED=false`). It
returns structured planning suggestions as **proposals only**: nothing is
written to goals, milestones, tasks, habits or any other table until the client
submits accepted items through the normal domain endpoints. Non-AI features
never depend on the provider.

Enable it with `AI_ENABLED=true` and `AI_API_KEY=…`. The defaults target
Groq's free tier (`https://api.groq.com/openai/v1`, model
`openai/gpt-oss-20b`); create a key at https://console.groq.com/keys. Any
OpenAI-compatible chat-completions endpoint works, including a local Ollama
server (`AI_PROVIDER=ollama`, `AI_BASE_URL=http://localhost:11434/v1`, no key).
The adapter sends `response_format: { type: "json_schema", strict: true }` with
low temperature and the per-kind schema.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/ai/suggestions` | Requires a session cookie. Body `{ "kind", "goalId", "milestoneId"? }`; returns `{ "kind", "suggestions" }` proposals. Nothing is persisted. |

Supported kinds and proposal shapes:

| `kind` | Context sent (minimal) | `suggestions` groups | Extra body fields |
| --- | --- | --- | --- |
| `plan_goal` | goal title, description, year, user locale | `milestones: [{ title, description }]`, `habits: [{ title, unit, targetAmount, timesPerWeek }]` | — |
| `break_down_milestone` | goal title, description, year + milestone title, description, dueDate, locale | `tasks: [{ title }]`, `habits: [...]` | `milestoneId` (required, must belong to `goalId`) |
| `suggest_habits` | goal title, description, year, user locale | `habits: [...]` | — |

Habit proposals: `unit` and `targetAmount` are both `null` for a yes/no habit,
or both set (unit ≤ 40 chars, positive amount with at most 2 decimals,
≤ 9,999,999,999.99); `timesPerWeek` is 1–7. Up to 6 milestones/habits and 8
tasks per response; titles are trimmed and capped at 200 chars, descriptions at
2,000 chars; unknown fields and invalid items are dropped. To accept a
proposal, call the normal endpoints: `POST /v1/goals/:goalId/milestones`,
`POST /v1/goals/:goalId/tasks`, `POST /v1/habits` (habits also require a
`months` plan).

Rules and failure handling:

- **Proposals only (FR-AI-01).** The service never writes domain records; a
  `404 not_found` hides another account's goal or milestone.
- **Logging and cost accounting (FR-AI-02).** Every provider call inserts one
  `ai_requests` row (`user_id`, `kind`, `model`, tokens, `cost_usd`,
  `created_at`); failed calls log null usage/cost. Rows never contain prompt
  text, journal content or direct identifiers. `cost_usd` is computed to 6
  decimals from `AI_PRICE_INPUT_PER_MILLION` / `AI_PRICE_OUTPUT_PER_MILLION`
  (both `0` on the free tier).
- **Per-user limits (FR-AI-03).** Counted from `ai_requests`: default 5 per
  rolling minute and 20 per rolling 24 hours, configurable with
  `AI_USER_LIMIT_PER_MINUTE` / `AI_USER_LIMIT_PER_DAY`. Over-limit →
  `429 ai_rate_limited` with `Retry-After` and `details.window`
  (`"minute"`/`"day"`).
- **HTTP edge guardrails.** Before auth, `/v1/ai/*` is capped per IP (default
  20/min and 100/day) and globally (60/min and 300/day); after auth and body
  validation, per-account caps (12/min and 30/day) stop authenticated bursts.
  All are configurable via the `AI_HTTP_*` variables and share the
  `429 ai_rate_limited` shape. AI request bodies are capped at 16 KB, and the
  provider prompt is truncated to `AI_MAX_INPUT_CHARS`.
- **One in-flight request per user (BR-A7).** A concurrent request returns
  `409 ai_request_in_progress`.
- **Global cost guard (FR-AI-04).** Daily and monthly spend (UTC windows) is
  summed across tenants before each call via the `ai_spend_since` SECURITY
  DEFINER function. At 50 % / 80 % / 100 % a warning with counts/amounts only
  is logged once per period; at the hard cap calls return
  `503 ai_unavailable` without calling the provider.
- **Privacy (FR-AI-05).** Only the fields in the table above are sent. Email,
  name, user ids, journal bodies and check-in details are never transmitted
  (there is no journal opt-in; nothing private leaves the server). User text is
  wrapped in a `<user_context>` block marked as untrusted data; the system
  prompt fixes the task and schema. Prefer a zero-retention/no-training setting
  at the provider (e.g. enable Zero Data Retention in Groq's Data Controls).
- **Failure handling (FR-AI-06, §7.2).** `AI_TIMEOUT_MS` (default 30 s) bounds
  the whole call including at most one retry on 429/5xx/network with jittered
  backoff. Provider errors → `503 ai_provider_unavailable`; unparseable or
  schema-invalid output → `502 ai_invalid_output`; both after logging the call.
- **Untrusted output (FR-AI-07).** Output is validated, length-capped and
  treated as text; model output cannot pick internal ids or trigger writes.
- **Kill switch.** `AI_ENABLED=false` makes every AI route answer
  `503 ai_disabled` before any domain read or provider call.

Error codes: `ai_disabled`, `ai_unavailable`, `ai_provider_unavailable`
(503); `ai_invalid_output` (502); `ai_rate_limited` (429 + `Retry-After`);
`ai_request_in_progress` (409); `not_found` (404); `validation_error` (422);
`unauthenticated` (401); `csrf_failed` (403).

## Maintenance

Expired sessions and password resets (and used reset tokens) plus AI request
metadata older than `AI_REQUEST_RETENTION_DAYS` (default 180) are purged
automatically every `CLEANUP_INTERVAL_SECONDS` by a timer in `src/server.js`
(started once immediately, unref'd so it does not hold the process open), or on
demand with `npm run db:cleanup` for external schedulers. Both use the
restricted runtime connection (`DATABASE_URL_POOLED`) and privileged
`SECURITY DEFINER` functions, so no owner/migration connection is needed.

- **AI request retention.** `AiRequestRepository.purgeOlderThan(cutoff)`
  deletes `ai_requests` rows by `created_at < cutoff` in bounded batches of
  `AI_REQUEST_PURGE_BATCH_SIZE` (default 1,000, max 10,000): it selects batch
  ids, deletes them, and repeats until no rows remain, using the
  `ai_requests_created_at_idx` index from migration
  `4_ai_requests_created_at_index`. It is idempotent and safe to retry; rows at
  or after the cutoff (including exactly the cutoff) are kept. The service
  returns/logs counts only (`sessions`, `passwordResets`, `aiRequests`), never
  row contents or prompts. Failures are logged as structured errors (and the
  cleanup script exits nonzero) without stopping the server timer.
- **Global AI spend guard.** `AiRequestRepository.sumCostSince(since)` calls
  the `ai_spend_since(timestamptz)` SECURITY DEFINER function from migration
  `6_ai_spend_function`, which returns one aggregate across tenants for the
  pre-call daily/monthly budget check (no rows or identifiers are exposed).
- **Reminder dispatch (email + optional Web Push).** An unref'd timer in
  `server.js` runs `NotificationService.dispatchDue()` immediately and then
  every `PUSH_DISPATCH_INTERVAL_SECONDS`; failures are logged as structured
  errors without stopping the timer. Email reminders reuse the configured
  mail transport and locale, deduplicate per user/kind/period, and retry
  transient failures. Web Push additionally runs only when `PUSH_ENABLED=true`.
  Delivery rows older than 90 days are pruned after each scan, and reminder
  deliveries cascade-delete with the account; push subscriptions also
  cascade-delete with their session.
- The server also logs and shuts down cleanly on `SIGINT`/`SIGTERM` (with a 10 s
  forced-exit fallback), clears both timers, and handles unhandled
  rejections/exceptions.

## Database rules

- **Migrations only — never `prisma db push`.** CHECK constraints, native enum
  types, triggers, deferred constraint triggers, RLS policies, `SECURITY DEFINER`
  functions and `app_day()` live in `prisma/migrations/*/migration.sql` and
  would be dropped by `db push`.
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
| Session token is 64 lowercase hex chars, `expires_at > created_at`; public session `id` is a unique UUID, `last_used_at` defaults to now, optional `user_agent` ≤ 512 chars | `sessions` CHECK constraints + migration `7_session_metadata` |
| Reminder preferences: minutes 0–1439, weekly day 1–7, one row per user; push subscriptions tied to an owned session with unique 64-hex `endpoint_hash`; push delivery dedupe key `(endpoint_hash, kind, period_key)`; email delivery dedupe key `(user_id, kind, period_key)` with kind `daily_reminder`/`weekly_review` | migrations `8_push_notifications` and `9z_reminder_emails` CHECKs, FKs and unique indexes |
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
| Global retention scan of AI request metadata by `created_at` | `ai_requests_created_at_idx` (migration `4_ai_requests_created_at_index`) |
| Tenant isolation for every user-owned table (`USING` and `WITH CHECK`) | RLS policies in migrations `5_row_level_security`, `8_push_notifications` and `9z_reminder_emails` |
| Cross-tenant AI spend total for the budget guard (aggregate only) | `ai_spend_since(timestamptz)` SECURITY DEFINER function (migration `6_ai_spend_function`) |
| Session last-used touch, push subscription upsert, due-reminder discovery and delivery purge without tenant context (narrow SECURITY DEFINER helpers) | migration `7_session_metadata` (`auth_touch_session`), migration `8_push_notifications` (`push_upsert_subscription`, `push_due_reminders`, `push_purge_deliveries`) and migration `9z_reminder_emails` (`email_due_reminders`, `email_purge_reminder_deliveries`) |

### Row-level security (migration `5_row_level_security`)

Strict PostgreSQL RLS is a second isolation layer behind application ownership
checks. All 16 tenant tables have RLS enabled with both `USING` and `WITH CHECK`
policies keyed by `app_current_user_id()` =
`nullif(current_setting('app.current_user_id', true), '')::uuid`:

| Tables | Policy predicate |
| --- | --- |
| `users` | `id = app_current_user_id()` |
| `sessions`, `password_resets`, `goals`, `journal_entries`, `ai_requests`, `notification_preferences`, `push_subscriptions`, `push_deliveries`, `email_reminder_deliveries` | `user_id = app_current_user_id()` (`id = app_current_user_id()` for `notification_preferences`) |
| `milestones`, `habits`, `tasks` | `app_is_goal_owner(goal_id)` (goal belongs to the current user) |
| `habit_schedules`, `habit_months`, `check_ins` | `app_is_habit_owner(habit_id)` (habit -> goal belongs to the current user) |

- **Two roles.** The migration owner (`DATABASE_URL`) owns the tables and
  `SECURITY DEFINER` functions and bypasses RLS as expected. The runtime role
  (`DATABASE_URL_POOLED`, e.g. `habit_diary_app`) must be non-owner,
  `NOSUPERUSER` and `NOBYPASSRLS`. `scripts/setup-rls-role.sql` grants only DML
  on the 16 application tables, sequence usage, schema usage and `EXECUTE` on
  the helper/privileged functions (`auth_touch_session`, `push_upsert_subscription`,
  `push_due_reminders`, `push_purge_deliveries`, `email_due_reminders`,
  `email_purge_reminder_deliveries` included); `_prisma_migrations`
  is intentionally not granted. Re-run it after migrations that add tables or
  when provisioning a differently named role.
- **Transaction-scoped tenant context.** `createApp()` wraps repositories with
  `createTenantDb` and wraps user-facing services with `wrapTenantService`.
  Each user-scoped call runs inside an interactive Prisma transaction that first
  executes `SELECT set_config('app.current_user_id', $1, true)` (transaction-local
  `SET LOCAL` semantics, safe with connection pooling). `AsyncLocalStorage`
  routes every repository query to that transaction, so existing repository
  methods work unchanged; nested service/repository transactions reuse the
  active transaction, switching users inside one is rejected, and no-context
  queries see zero rows and cannot write.
- **Pre-auth and maintenance paths.** Login/register email lookup, session token
  lookup/touch, password-reset token lookup, logout session deletion, expired-auth
  purge, bounded AI-metadata purge, push subscription upsert, due email/push
  reminder discovery and old-delivery purge run through narrow `SECURITY DEFINER`
  functions with a locked `search_path`, revoked from `PUBLIC` and granted only
  to the runtime role. Account creation sets context to the new user id;
  sessions/password resets and the atomic reset consumption transaction run in
  that user's context.

Rules that remain application responsibilities: authorization/ownership
checks on every query (foreign resources return `404`), archiving hides records
from active lists and blocks new check-ins, new schedule versions cannot start
in the past, AI caps/retention, and validation of user input lengths.

## Tests

- `npm test` starts real HTTP servers on ephemeral loopback ports (via
  `app.listen(0)` and `fetch`) plus service-level unit tests, backed by
  in-memory repositories, fake services, a fake push sender, fake mailer and
  stub database. Covers immediate activation on registration (no email sent,
  no verification routes),
  password-strength rules (`422 fieldErrors`), duplicate email (`409
  email_taken`, case-insensitive, including the unique-constraint race),
  login/logout, single-use atomic password reset with session revocation,
  account deletion, profile/preferences read and `PATCH /v1/me` (including
  timezone validation against `pg_timezone_names`, read-only email, name
  clearing and per-account isolation), habits (active listing after login,
  atomic creation with default/explicit goal, first schedule and 1–12 monthly
  descriptions, 03:00 diary-month rollover, monthly completion/editing,
  archive/unarchive, deletion, CSRF and cross-account isolation), daily
  tracking (append-only schedule versions, today-only correction, immutable
  unit, idempotent check-ins/backfill, measurable vs yes/no rules, skip budget
  and month reset, archived/paused behavior, Today rollover and
  future-version resolution), journal (upsert/clear/delete, default diary day,
  03:00 rollover, backfill, future-day rejection, month browse, body validation
  and cross-account isolation), Today extensions (due/overdue open tasks,
  today's journal entry, habit/milestone highlights and archived-goal
  exclusions), habit progress/streaks/calendar (daily and weekly targets, ISO
  weeks, pauses, skips, backfills, archive boundaries, pending today, month and
  lifetime totals, schedule versions per day, ownership and validation),
  retention cleanup (expired auth rows, bounded `ai_requests` batches, cutoff
  boundary, configurable retention window and idempotent reruns),
  AI planning assistant (proposal-only groups with length/item caps and unknown
  fields stripped, per-user minute/day windows with `Retry-After`, one in-flight
  guard, global budget alerts/hard cap, null-usage logging on failures and cost
  math, 404 ownership, `502 ai_invalid_output`, kill switch, prompt contents
  excluding emails/names/journal text, plus provider adapter request shape,
  single retry, timeout and error mapping against a fake fetch),
  sessions/devices (listing, safe ids, current flag, revoke + cookie clear,
  ownership and validation, five-minute last-used touch throttle),
  account export (CSV escaping, JSON snapshot, ZIP entry set, unsupported
  format, attachment headers), insights (30d/90d/12m summaries, buckets,
  heatmap, streaks, goal progress, auth/validation),
  Web Push notifications (preference validation/persistence, session-bound
  subscriptions, `503 push_disabled`, dispatch dedupe, gone-subscription
  removal, transient retry, pending-habit skip, API behaviour),
  goals/milestones/tasks (year default and
  validation, archive lifecycle and archived filter, counts/progress, hidden
  default goal exclusion, milestone positions/atomic reorder/completion toggles,
  milestone deletion unlink, cross-goal task milestone 422, due-state filters
  against the diary day, default ordering, opaque cursor pagination and cascade
  deletes), `appDay()` 03:00/DST boundary tests, `express-validator`
  sanitization, malformed JSON / oversized body / wrong content type mapping,
  CSRF and CORS behaviour, production `__Host-` cookie + HSTS, comprehensive
  rate limiting across every endpoint (global, docs, `/v1`, auth, account
  reads/writes, export, notifications, AI per-user/per-IP/global minute/day
  caps, email-trigger per-recipient/per-IP/global caps on register/login/forgot,
  `429` envelope + `Retry-After`, 16 KB AI body cap). No `.env`,
  database or SMTP is needed. Sendliberty email tests cover payload shape,
  both HTML/text bodies, non-2xx errors, timeouts and the responsive welcome,
  sign-in and password-reset templates. It also asserts that every mounted route appears
  in `/docs.json` with a summary, description, operation id, tag and responses,
  that `/docs` serves Swagger UI with its bundle reachable, and that
  `DOCS_ENABLED=false` disables both docs routes.
- `npm run test:schema` (or `bash scripts/test-schema.sh`) creates a throwaway
  database and a temporary restricted `NOBYPASSRLS` role on the local PostgreSQL
  socket, runs `prisma migrate deploy`, applies `scripts/setup-rls-role.sql`,
  asserts `prisma migrate diff` reports no drift, then executes 124 database
  checks: the original schema invariants (including migrations
  `1_email_auth`, `2_drop_email_verification`,
  `3_habit_months_and_milestone_description`,
  `4_ai_requests_created_at_index`, `6_ai_spend_function`,
  `7_session_metadata`, `8_push_notifications`, `9_auth_find_session_created_at`
  and `9z_reminder_emails`) plus restricted-role RLS
  checks (no-context reads return zero rows across all 16 tenant tables,
  cross-tenant select/update/delete/insert/reparent denied, own CRUD succeeds,
  account deletion cascades, pre-auth functions work without context, global
  auth/AI retention purges still work in batches, the cross-tenant AI spend
  total is callable, and `_prisma_migrations` is inaccessible). Requires
  `psql`, `createdb`, `dropdb`.
  Set `TEST_DATABASE_URL` to use an existing disposable database and
  `TEST_APP_ROLE` to an existing non-owner `NOBYPASSRLS` role. This suite is
  separate from `npm test` because it needs PostgreSQL.
- **Continuous integration:** `.github/workflows/ci.yml` runs on pushes and
  pull requests to `main`. It starts a PostgreSQL 16 service, installs
  dependencies, creates a restricted non-owner `NOBYPASSRLS` runtime role, runs
  `npm test`, then runs `npm run test:schema` against the service database
  (migrations, drift check, invariants and RLS checks).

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
- **Daily tracking and planning implementations:** schedule versions are
  append-only keyed by `effectiveFrom` (only today's version is correctable in
  place; future versions are added and become current on their effective day);
  check-in writes are idempotent `(habit, day)` upserts with stable business
  codes (`habit_archived`, `goal_archived`, `skip_budget_exhausted`,
  `checkin_before_start`, `checkin_in_future`, `amount_required`,
  `invalid_amount`, `amount_not_allowed`, `schedule_exists`,
  `schedule_effective_in_past`, `schedule_not_editable`, `unit_immutable`).
  Journal entries use `journal_day_in_future` for future-dated saves.
  Goals created implicitly by habits use the hidden per-year default goal and
  are intentionally absent from goal endpoints. Goal and task lists are cursor
  paginated (`{ items, nextCursor }`), while milestone lists are bounded plain
  arrays.
- **Derived progress and calendar (FR-HAB-09, FR-CHK-07):** no progress or
  archive-history tables were added. Progress and streak states are computed on
  read from check-ins, schedule versions and archive boundaries, with a pending
  today that becomes missed only after the diary-day rollover. The calendar
  exposes `before_start` and `archived` in addition to the required `done`,
  `skipped`, `missed`, `paused` and `future` states.
- **AI request retention (FR-DATA-01):** metadata is purged in bounded batches
  only after the configurable `AI_REQUEST_RETENTION_DAYS` window (default 180,
  minimum 35), with batch size `AI_REQUEST_PURGE_BATCH_SIZE`; migration
  `4_ai_requests_created_at_index` adds the global `created_at` index used by
  the purge. Only counts are logged; failure handling relies on structured
  error logs and the cleanup script's nonzero exit.
- **AI planning assistant (FR-AI-01..07, §7.2):** proposals are returned as
  grouped arrays per kind (`milestones`/`tasks`/`habits`) and accepted items are
  created through the existing domain endpoints; no AI-specific tables were
  added beyond `ai_requests`. Every kind requires `goalId` (the goal must belong
  to the caller, non-default), `break_down_milestone` also requires
  `milestoneId` in the same goal, and journal/check-in opt-in is not exposed so
  private text is never sent. Budget windows are UTC day/month; the
  cross-tenant spend total uses the `ai_spend_since` `SECURITY DEFINER`
  function (migration `6_ai_spend_function`). The one-in-flight guard is
  in-process, matching the single-instance deployment target.
- **Session metadata and account export (migration `7_session_metadata`):**
  sessions gain a safe public UUID `id`, a throttled `last_used_at` and an
  optional `user_agent`; the session token hash stays the primary key and is
  never exposed. `GET /v1/me/export` provides a self-service JSON or CSV ZIP
  snapshot of user-owned content (excluding secrets, sessions, push endpoints/
  keys and AI metadata) rather than a separate export table.
- **Email reminders (migration `9z_reminder_emails`):** enabled daily and
  weekly preferences are emailed at the user's local time through Sendliberty
  or SMTP, independent of `PUSH_ENABLED`. The migration name sorts after
  `9_auth_find_session_created_at` under Prisma's lexicographic ordering
  (plain `10_…` would sort between `1_email_auth` and `2_…`). `email_reminder_deliveries` uniquely
  keys `(user_id, kind, period_key)` so each user receives at most one email
  per period; a failed send releases the claim for retry. Daily emails are
  skipped when no habits are pending today; weekly reviews are always sent.
  Templates are localized (`en`/`fr`) with HTML and plain-text alternatives.
- **Web Push reminders (migration `8_push_notifications`):** reminders also use
  the browser Push API with operator-supplied VAPID keys when
  `PUSH_ENABLED=true`; preferences are stored even while disabled. Subscription
  rows are tied to sessions and cascade-delete on logout/revocation; delivery
  dedupe lives in `push_deliveries` keyed by endpoint hash so re-subscribing
  does not duplicate a reminder in the same period. Dispatch runs in-process
  on a timer, matching the single-instance deployment target, and keeps at
  most 90 days of delivery rows.
- **Insights (`/v1/insights`):** analytics are computed on read (no aggregate
  tables) from goals, habits, schedule versions, check-ins and journal entries
  for the signed-in user's local diary day; ranges are fixed at 30 days
  (daily), 90 days (ISO weekly) and 12 months (monthly).
- **Strict RLS (`5_row_level_security`):** table owners bypass RLS, so runtime
  uses a separate non-owner `NOBYPASSRLS` role while the migration owner keeps
  schema/function ownership. Because pre-auth lookups and cross-tenant cleanup
  cannot have a user context, those narrow paths use `SECURITY DEFINER`
  functions rather than broad grants; password hashes remain available only to
  the login email lookup function for bcrypt verification.
