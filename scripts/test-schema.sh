#!/usr/bin/env bash
# Applies the migrations to a throwaway PostgreSQL database, verifies that the
# migrated database matches prisma/schema.prisma, exercises the database
# invariants and runs the RLS checks as a temporary restricted runtime role.
#
# Requirements: psql / createdb / dropdb on PATH, and a PostgreSQL role that
# can create databases and roles. Locally this uses the default Unix socket;
# override with TEST_DATABASE_URL to point at an existing disposable database
# (and TEST_APP_ROLE to an existing non-owner NOBYPASSRLS role).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -n "${TEST_DATABASE_URL:-}" ]]; then
  DB_URL="$TEST_DATABASE_URL"
  if [[ -z "${TEST_APP_ROLE:-}" ]]; then
    echo "TEST_APP_ROLE is required when TEST_DATABASE_URL is set (non-owner NOBYPASSRLS role)." >&2
    exit 1
  fi
  APP_ROLE="$TEST_APP_ROLE"
  cleanup() { :; }
else
  DB_NAME="habit_diary_test_$$"
  ADMIN_HOST="${PGHOST:-/var/run/postgresql}"
  APP_ROLE="habit_diary_rls_test_$$_$RANDOM"
  createdb -h "$ADMIN_HOST" "$DB_NAME"
  DB_URL="postgresql://$(whoami)@localhost/$DB_NAME?host=$ADMIN_HOST"
  cleanup() {
    dropdb -h "$ADMIN_HOST" --if-exists "$DB_NAME" >/dev/null 2>&1 || true
    psql -h "$ADMIN_HOST" -d postgres -v ON_ERROR_STOP=1 -q \
      -c "DROP ROLE IF EXISTS \"$APP_ROLE\"" >/dev/null 2>&1 || true
  }
fi
trap cleanup EXIT

export DATABASE_URL="$DB_URL"

U1="11111111-1111-1111-1111-111111111111"
U2="22222222-2222-2222-2222-222222222222"
U3="33333333-3333-3333-3333-333333333333"
U4="44444444-4444-4444-4444-444444444444"
PASS=0

run_ok() { # label, sql
  local label="$1" sql="$2" err
  if ! err="$(psql "$DB_URL" -v ON_ERROR_STOP=1 -qAt -c "$sql" 2>&1)"; then
    echo "FAIL (expected success): $label"; echo "$err"; exit 1
  fi
  PASS=$((PASS + 1)); echo "ok   - $label"
}

run_val() { # label, sql, expected
  local label="$1" sql="$2" expected="$3" got
  got="$(psql "$DB_URL" -v ON_ERROR_STOP=1 -qAt -c "$sql" 2>&1)" || {
    echo "FAIL (query error): $label"; echo "$got"; exit 1;
  }
  if [[ "$got" != "$expected" ]]; then
    echo "FAIL: $label — expected [$expected], got [$got]"; exit 1
  fi
  PASS=$((PASS + 1)); echo "ok   - $label"
}

run_err() { # label, sql, [expected error substring]
  local label="$1" sql="$2" needle="${3:-}" err
  if err="$(psql "$DB_URL" -v ON_ERROR_STOP=1 -qAt -c "$sql" 2>&1)"; then
    echo "FAIL (expected rejection): $label"; exit 1
  fi
  if [[ -n "$needle" && "$err" != *"$needle"* ]]; then
    echo "FAIL: $label — rejected, but the error did not contain [$needle]:"; echo "$err" | head -5; exit 1
  fi
  PASS=$((PASS + 1)); echo "ok   - rejected: $label"
}

run_as_app_val() { # label, sql, expected
  run_val "$1" "SET ROLE \"$APP_ROLE\"; $2" "$3"
}

run_as_app_err() { # label, sql, expected error substring
  run_err "$1" "SET ROLE \"$APP_ROLE\"; $2" "$3"
}

echo "==> Creating a restricted runtime role and applying migrations to scratch database"
if [[ -z "${TEST_DATABASE_URL:-}" ]]; then
  psql -h "$ADMIN_HOST" -d postgres -v ON_ERROR_STOP=1 -q \
    -c "CREATE ROLE \"$APP_ROLE\" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE"
fi
npx prisma migrate deploy

echo "==> Granting runtime-role privileges (setup-rls-role.sql)"
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -v app_role="$APP_ROLE" -f scripts/setup-rls-role.sql

echo "==> Checking Prisma schema vs migrated database (drift)"
npx prisma migrate diff --from-config-datasource --to-schema=prisma/schema.prisma --exit-code

echo "==> Database invariants"

# --- users & sessions -------------------------------------------------------
run_err "invalid timezone on insert" \
  "INSERT INTO users (email, timezone) VALUES ('x@example.com', 'Mars/Olympus')" \
  "invalid IANA timezone"
run_err "blank email" \
  "INSERT INTO users (email) VALUES ('   ')" \
  "users_email_not_blank"

run_ok "seed users (defaults applied)" \
  "INSERT INTO users (id, email) VALUES ('$U1', 'a@example.com');
   INSERT INTO users (id, email, timezone, locale) VALUES ('$U2', 'b@example.com', 'Europe/Paris', 'fr');"

run_val "defaults: Africa/Douala + en + user role" \
  "SELECT timezone || '/' || locale::text || '/' || role::text FROM users WHERE id = '$U1'" \
  "Africa/Douala/en/user"
run_err "unsupported role rejected by enum type" \
  "UPDATE users SET role = 'superuser' WHERE id = '$U1'" \
  "invalid input value for enum user_role"

run_err "invalid timezone on update" \
  "UPDATE users SET timezone = 'Not/AZone' WHERE id = '$U1'" \
  "invalid IANA timezone"
run_err "unsupported locale rejected by enum type" \
  "UPDATE users SET locale = 'de' WHERE id = '$U1'" \
  "invalid input value for enum locale"
run_err "duplicate email" \
  "INSERT INTO users (email) VALUES ('a@example.com')" \
  "users_email_key"
run_ok "user can have a password hash" \
  "UPDATE users SET password_hash = '\$2a\$12\$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' WHERE id = '$U1'"

# --- password resets --------------------------------------------------------
run_ok "valid password reset token (unused)" \
  "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ('$U2', repeat('f', 64), now() + interval '1 hour')"
run_err "duplicate password reset token hash" \
  "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ('$U1', repeat('f', 64), now() + interval '1 hour')" \
  "password_resets_token_hash_key"
run_err "password reset token expiring before creation" \
  "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ('$U1', repeat('1', 64), now() - interval '1 hour')" \
  "password_resets_expires_after_creation"
run_ok "password reset token can be marked used once" \
  "UPDATE password_resets SET used_at = now() WHERE token_hash = repeat('f', 64)"

run_ok "valid session (sha256 hex token)" \
  "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (repeat('a', 64), '$U1', now() + interval '30 days')"
run_err "malformed token hash (63 chars)" \
  "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (repeat('a', 63), '$U1', now() + interval '30 days')" \
  "sessions_token_hash_format"
run_err "malformed token hash (uppercase)" \
  "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (upper(repeat('b', 64)), '$U1', now() + interval '30 days')" \
  "sessions_token_hash_format"
run_err "session expiring before creation" \
  "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (repeat('c', 64), '$U1', now(), now() - interval '1 day')" \
  "sessions_expires_after_creation"

run_val "all expected indexes exist" \
  "SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
     'sessions_user_id_idx', 'sessions_expires_at_idx', 'goals_user_id_year_idx',
     'milestones_goal_id_idx', 'habits_goal_id_idx', 'habits_milestone_id_goal_id_idx',
     'tasks_goal_id_idx', 'tasks_milestone_id_goal_id_idx',
     'ai_requests_user_id_created_at_idx', 'ai_requests_user_id_kind_created_at_idx',
     'password_resets_user_id_idx', 'password_resets_expires_at_idx',
     'habit_months_habit_id_idx')" \
  "13"

# --- goals & milestones -----------------------------------------------------
run_ok "seed goals and milestones" \
  "INSERT INTO goals (id, user_id, year, title) VALUES (1, '$U1', 2026, 'Read more'), (2, '$U2', 2027, 'Get fit');
   INSERT INTO milestones (id, goal_id, title) VALUES (1, 1, 'Read 12 books'), (2, 2, 'Run 10k');"
run_err "blank goal title" \
  "INSERT INTO goals (user_id, year, title) VALUES ('$U1', 2026, '   ')" \
  "goals_title_not_blank"
run_err "goal year below range" \
  "INSERT INTO goals (user_id, year, title) VALUES ('$U1', 2025, 'Too early')" \
  "goals_year_range"
run_err "goal year above range" \
  "INSERT INTO goals (user_id, year, title) VALUES ('$U1', 2101, 'Too late')" \
  "goals_year_range"
run_err "blank milestone title" \
  "INSERT INTO milestones (goal_id, title) VALUES (1, '')" \
  "milestones_title_not_blank"
run_ok "milestone can store a description" \
  "UPDATE milestones SET description = 'One book a month' WHERE id = 2"
run_val "milestone description persisted" \
  "SELECT description FROM milestones WHERE id = 2" "One book a month"
run_val "goals default to non-default" \
  "SELECT bool_and(NOT is_default) FROM goals WHERE id IN (1, 2)" "t"

# --- habits & schedules -----------------------------------------------------
run_ok "habit + initial schedule created atomically (measurable)" \
  "BEGIN;
   INSERT INTO habits (id, goal_id, milestone_id, title) VALUES (10, 1, 1, 'Read daily');
   INSERT INTO habit_schedules (habit_id, effective_from, unit, target_amount)
     VALUES (10, '2026-01-01', 'pages', 20);
   COMMIT;"
run_ok "yes/no habit + initial schedule created atomically" \
  "BEGIN;
   INSERT INTO habits (id, goal_id, title) VALUES (11, 1, 'Meditate');
   INSERT INTO habit_schedules (habit_id, effective_from) VALUES (11, '2026-01-01');
   COMMIT;"

run_err "habit without a schedule is rejected at commit" \
  "INSERT INTO habits (goal_id, title) VALUES (1, 'No schedule')" \
  "must have at least one schedule row"
run_err "deleting the only schedule of a habit is rejected" \
  "DELETE FROM habit_schedules WHERE habit_id = 11" \
  "must keep at least one schedule row"
run_err "habit linked to a milestone of another goal" \
  "INSERT INTO habits (goal_id, milestone_id, title) VALUES (2, 1, 'Cross-goal habit')" \
  "habits_milestone_id_goal_id_fkey"
run_err "task linked to a milestone of another goal" \
  "INSERT INTO tasks (goal_id, milestone_id, title) VALUES (2, 1, 'Cross-goal task')" \
  "tasks_milestone_id_goal_id_fkey"
run_err "blank habit title" \
  "INSERT INTO habits (goal_id, title) VALUES (1, ' ')" \
  "habits_title_not_blank"

# --- per-habit monthly plans ------------------------------------------------
run_ok "habit monthly plan entries with descriptions" \
  "INSERT INTO habit_months (habit_id, month, description) VALUES
     (10, '2026-12-01', 'Build the routine'),
     (10, '2027-01-01', 'Run 5k three times a week')"
run_err "duplicate month for a habit is rejected" \
  "INSERT INTO habit_months (habit_id, month, description) VALUES (10, '2026-12-01', 'Duplicate')" \
  "habit_months_habit_id_month_key"
run_err "monthly entry month must be the first of a month" \
  "INSERT INTO habit_months (habit_id, month, description) VALUES (11, '2026-12-02', 'Bad month')" \
  "habit_months_month_first_day"
run_err "blank monthly description" \
  "INSERT INTO habit_months (habit_id, month, description) VALUES (11, '2026-12-01', '   ')" \
  "habit_months_description_not_blank"
run_err "monthly description over 2000 chars" \
  "INSERT INTO habit_months (habit_id, month, description) VALUES (11, '2026-12-01', repeat('x', 2001))" \
  "habit_months_description_length"
run_ok "monthly entry can be completed" \
  "UPDATE habit_months SET completed_at = now() WHERE habit_id = 10 AND month = '2026-12-01'"
run_val "completed_at can be cleared again" \
  "UPDATE habit_months SET completed_at = NULL WHERE habit_id = 10 AND month = '2026-12-01' RETURNING completed_at IS NULL" "t"

run_ok "new schedule version (same unit, new target/rate)" \
  "INSERT INTO habit_schedules (habit_id, effective_from, times_per_week, unit, target_amount, skips_per_month)
   VALUES (10, '2026-02-01', 5, 'pages', 30, 2)"
run_err "second schedule version cannot change the unit" \
  "INSERT INTO habit_schedules (habit_id, effective_from, unit, target_amount) VALUES (10, '2026-03-01', 'minutes', 30)" \
  "unit is immutable"
run_err "updating unit on an existing schedule row is rejected" \
  "UPDATE habit_schedules SET unit = 'minutes' WHERE habit_id = 10 AND effective_from = '2026-01-01'" \
  "unit is immutable"
run_err "unit without target_amount is rejected" \
  "WITH h AS (INSERT INTO habits (goal_id, title) VALUES (1, 'Temp') RETURNING id)
   INSERT INTO habit_schedules (habit_id, effective_from, unit)
   SELECT id, '2026-01-01', 'pages' FROM h" \
  "habit_schedules_target_requires_unit"
run_err "target_amount without unit is rejected" \
  "WITH h AS (INSERT INTO habits (goal_id, title) VALUES (1, 'Temp') RETURNING id)
   INSERT INTO habit_schedules (habit_id, effective_from, target_amount)
   SELECT id, '2026-01-01', 15 FROM h" \
  "habit_schedules_target_requires_unit"
run_err "non-positive target_amount" \
  "INSERT INTO habit_schedules (habit_id, effective_from, unit, target_amount) VALUES (10, '2026-03-01', 'pages', 0)" \
  "habit_schedules_target_positive"
run_err "times_per_week out of range" \
  "INSERT INTO habit_schedules (habit_id, effective_from, unit, target_amount, times_per_week) VALUES (10, '2026-03-01', 'pages', 10, 8)" \
  "habit_schedules_times_per_week_range"
run_err "skips_per_month out of range" \
  "INSERT INTO habit_schedules (habit_id, effective_from, unit, target_amount, skips_per_month) VALUES (10, '2026-03-01', 'pages', 10, 32)" \
  "habit_schedules_skips_per_month_range"

# --- check-ins --------------------------------------------------------------
run_err "check-in before habit start" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (10, '2025-12-31', 'done', 20)" \
  "before the habit start date"
run_err "future check-in (after diary day in user timezone)" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (10, app_day('Africa/Douala') + 1, 'done', 20)" \
  "in the future"
run_err "measurable done without amount" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (10, '2026-01-05', 'done')" \
  "requires a positive amount"
run_err "measurable done with zero amount" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (10, '2026-01-05', 'done', 0)" \
  "requires a positive amount"
run_err "measurable skipped with amount" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (10, '2026-01-05', 'skipped', 5)" \
  "skipped check-in must not record an amount"
run_err "yes/no habit with amount" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (11, '2026-01-05', 'done', 1)" \
  "amount must be NULL for a yes/no habit"

run_ok "measurable done check-in" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (10, '2026-01-05', 'done', 25)"
run_ok "measurable done check-in in February (new schedule version applies)" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (10, '2026-02-05', 'done', 30)"
run_ok "yes/no done check-in without amount" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (11, '2026-01-05', 'done')"

run_val "upsert updates the single row for a day" \
  "INSERT INTO check_ins (habit_id, day, status, amount) VALUES (10, '2026-01-05', 'done', 40)
   ON CONFLICT (habit_id, day) DO UPDATE SET status = EXCLUDED.status, amount = EXCLUDED.amount
   RETURNING amount::text || '/' || (SELECT count(*) FROM check_ins WHERE habit_id = 10 AND day = '2026-01-05')" \
  "40.00/1"

run_ok "skip 1 of 2 in January" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (10, '2026-01-06', 'skipped')"
run_ok "skip 2 of 2 in January" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (10, '2026-01-07', 'skipped')"
run_err "skip 3 of 2 in January is rejected (skip budget)" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (10, '2026-01-08', 'skipped')" \
  "skip budget exhausted"

run_ok "turning a skip into a done check-in frees budget" \
  "UPDATE check_ins SET status = 'done', amount = 12 WHERE habit_id = 10 AND day = '2026-01-06'"
run_ok "skip allowed again after freeing budget" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (10, '2026-01-08', 'skipped')"
run_err "skip budget applies again immediately" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (10, '2026-01-09', 'skipped')" \
  "skip budget exhausted"
run_ok "skip budget resets in the next calendar month" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (10, '2026-02-06', 'skipped');"
run_err "done check-in cannot become skipped while it still carries an amount" \
  "UPDATE check_ins SET status = 'skipped' WHERE habit_id = 10 AND day = '2026-02-05'" \
  "skipped check-in must not record an amount"
run_ok "done check-in can become skipped when amount is cleared" \
  "UPDATE check_ins SET status = 'skipped', amount = NULL WHERE habit_id = 10 AND day = '2026-02-05'"
run_err "yes/no skip budget also enforced (habit 11: 2 skips in January)" \
  "INSERT INTO check_ins (habit_id, day, status) VALUES (11, '2026-01-06', 'skipped'), (11, '2026-01-07', 'skipped'), (11, '2026-01-08', 'skipped')" \
  "skip budget exhausted"

# --- updated_at triggers ----------------------------------------------------
run_ok "wait for clock to advance" "SELECT pg_sleep(0.05)"
run_ok "update goal" "UPDATE goals SET title = 'Read every day' WHERE id = 2"
run_val "updated_at trigger maintains goals.updated_at for raw SQL" \
  "SELECT updated_at > created_at FROM goals WHERE id = 2" "t"
run_ok "wait for clock to advance" "SELECT pg_sleep(0.05)"
run_ok "update check-in" \
  "UPDATE check_ins SET amount = 26 WHERE habit_id = 10 AND day = '2026-01-05'"
run_val "updated_at trigger maintains check_ins.updated_at (created_at stays put)" \
  "SELECT updated_at > created_at FROM check_ins WHERE habit_id = 10 AND day = '2026-01-05'" "t"

# --- journal ----------------------------------------------------------------
run_ok "journal entry for today's diary day" \
  "INSERT INTO journal_entries (user_id, day, body) VALUES ('$U1', app_day('Africa/Douala'), 'Good day')"
run_err "future journal entry" \
  "INSERT INTO journal_entries (user_id, day, body) VALUES ('$U1', app_day('Africa/Douala') + 1, 'Tomorrow')" \
  "in the future"
run_err "blank journal body" \
  "INSERT INTO journal_entries (user_id, day, body) VALUES ('$U1', '2026-01-02', '   ')" \
  "journal_entries_body_not_blank"
run_val "journal upsert keeps one row per user per day" \
  "INSERT INTO journal_entries (user_id, day, body) VALUES ('$U1', app_day('Africa/Douala'), 'Updated')
   ON CONFLICT (user_id, day) DO UPDATE SET body = EXCLUDED.body
   RETURNING body || '/' || (SELECT count(*) FROM journal_entries WHERE user_id = '$U1')" \
  "Updated/1"
run_ok "different user can journal on the same day" \
  "INSERT INTO journal_entries (user_id, day, body) VALUES ('$U2', app_day('Europe/Paris'), 'Bonne journee')"

# --- ai_requests ------------------------------------------------------------
run_ok "ai request row with accounting fields" \
  "INSERT INTO ai_requests (user_id, kind, model, input_tokens, output_tokens, cost_usd)
   VALUES ('$U2', 'plan_goal', 'example-model', 1200, 350, 0.004200)"
run_err "negative token count" \
  "INSERT INTO ai_requests (user_id, input_tokens) VALUES ('$U2', -1)" \
  "ai_requests_input_tokens_non_negative"
run_err "blank ai request kind" \
  "INSERT INTO ai_requests (user_id, kind) VALUES ('$U2', ' ')" \
  "ai_requests_kind_not_blank"

# --- milestone delete unlinks children --------------------------------------
run_ok "attach a task and another habit to milestone 1" \
  "INSERT INTO tasks (id, goal_id, milestone_id, title) VALUES (20, 1, 1, 'Finish chapter 1');
   BEGIN;
   INSERT INTO habits (id, goal_id, milestone_id, title) VALUES (13, 1, 1, 'Read before bed');
   INSERT INTO habit_schedules (habit_id, effective_from, unit, target_amount) VALUES (13, '2026-01-01', 'pages', 5);
   COMMIT;"
run_ok "deleting milestone 1 succeeds while children exist" "DELETE FROM milestones WHERE id = 1"
run_val "children survive and are unlinked (milestone_id IS NULL)" \
  "SELECT (SELECT milestone_id IS NULL FROM habits WHERE id = 13)
      AND (SELECT milestone_id IS NULL FROM tasks WHERE id = 20)
      AND EXISTS (SELECT 1 FROM tasks WHERE id = 20)
      AND EXISTS (SELECT 1 FROM habits WHERE id = 13)" "t"

# --- goal / user deletion cascades ------------------------------------------
run_ok "delete goal 1" "DELETE FROM goals WHERE id = 1"
run_val "deleting a goal cascades to habits, schedules, check-ins, monthly plans, tasks, milestones" \
  "SELECT (SELECT count(*) FROM habits WHERE goal_id = 1)
        + (SELECT count(*) FROM habit_schedules WHERE habit_id IN (10, 11, 13))
        + (SELECT count(*) FROM habit_months WHERE habit_id IN (10, 11, 13))
        + (SELECT count(*) FROM check_ins WHERE habit_id IN (10, 11, 13))
        + (SELECT count(*) FROM tasks WHERE goal_id = 1)
        + (SELECT count(*) FROM milestones WHERE goal_id = 1)" "0"
run_ok "delete user 2 (account deletion)" "DELETE FROM users WHERE id = '$U2'"
run_val "account deletion cascades to goals, milestones, journal, AI requests, sessions and tokens" \
  "SELECT (SELECT count(*) FROM goals WHERE user_id = '$U2')
        + (SELECT count(*) FROM milestones WHERE goal_id = 2)
        + (SELECT count(*) FROM journal_entries WHERE user_id = '$U2')
        + (SELECT count(*) FROM ai_requests WHERE user_id = '$U2')
        + (SELECT count(*) FROM sessions WHERE user_id = '$U2')
        + (SELECT count(*) FROM password_resets WHERE user_id = '$U2')" "0"

# --- row-level security (restricted runtime role) ---------------------------
# All tenant operations below run as the non-owner NOBYPASSRLS runtime role,
# with app.current_user_id set transaction-locally (or absent pre-auth).

run_val "RLS enabled on every tenant table and request_metrics" \
  "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND rowsecurity" "17"
run_val "runtime role is restricted and owns no tables" \
  "SELECT (NOT r.rolsuper AND NOT r.rolbypassrls)::text || '|' ||
          (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = '$APP_ROLE')
   FROM pg_roles r WHERE r.rolname = '$APP_ROLE'" "true|0"
run_val "RLS helper and privileged functions are not executable by PUBLIC" \
  "SELECT NOT has_function_privilege('pg_monitor', 'auth_find_user_by_email(text)', 'EXECUTE')
      AND NOT has_function_privilege('pg_monitor', 'auth_purge_expired(timestamptz)', 'EXECUTE')
      AND NOT has_function_privilege('pg_monitor', 'app_current_user_id()', 'EXECUTE')
      AND NOT has_function_privilege('pg_monitor', 'request_metrics_record(jsonb)', 'EXECUTE')
      AND NOT has_function_privilege('pg_monitor', 'admin_overview(text, timestamptz)', 'EXECUTE')
      AND NOT has_function_privilege('pg_monitor', 'request_metrics_purge(timestamptz)', 'EXECUTE')
      AND has_function_privilege('$APP_ROLE', 'auth_find_user_by_email(text)', 'EXECUTE')
      AND has_function_privilege('$APP_ROLE', 'app_is_goal_owner(integer)', 'EXECUTE')
      AND has_function_privilege('$APP_ROLE', 'request_metrics_record(jsonb)', 'EXECUTE')
      AND has_function_privilege('$APP_ROLE', 'admin_overview(text, timestamptz)', 'EXECUTE')
      AND has_function_privilege('$APP_ROLE', 'request_metrics_purge(timestamptz)', 'EXECUTE')" "t"
run_as_app_err "runtime role has no direct table access to request_metrics" \
  "SELECT count(*) FROM request_metrics" \
  "permission denied"

run_ok "seed two tenants for RLS checks" \
  "BEGIN;
   INSERT INTO users (id, email, name, password_hash, timezone, locale) VALUES
     ('$U3', 'rls-a@example.com', 'RLS A', 'hash-a', 'Africa/Douala', 'en'),
     ('$U4', 'rls-b@example.com', 'RLS B', 'hash-b', 'Europe/Paris', 'fr');
   INSERT INTO sessions (token_hash, user_id, expires_at) VALUES
     (repeat('3',64), '$U3', now() + interval '1 day'),
     (repeat('4',64), '$U4', now() + interval '1 day'),
     (repeat('9',64), '$U4', now() + interval '1 day');
   INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES
     ('$U3', repeat('c',64), now() + interval '1 hour'),
     ('$U4', repeat('d',64), now() + interval '1 hour');
   INSERT INTO goals (id, user_id, year, title) VALUES
     (100, '$U3', 2026, 'Goal A'), (101, '$U4', 2026, 'Goal B');
   INSERT INTO milestones (id, goal_id, title) VALUES
     (200, 100, 'Milestone A'), (201, 101, 'Milestone B');
   INSERT INTO habits (id, goal_id, title) VALUES
     (300, 100, 'Habit A'), (301, 101, 'Habit B');
   INSERT INTO habit_schedules (habit_id, effective_from) VALUES
     (300, app_day('Africa/Douala') - 30), (301, app_day('Europe/Paris') - 30);
   INSERT INTO habit_months (habit_id, month, description) VALUES
     (300, date_trunc('month', app_day('Africa/Douala'))::date, 'Plan A'),
     (301, date_trunc('month', app_day('Europe/Paris'))::date, 'Plan B');
   INSERT INTO check_ins (habit_id, day, status) VALUES
     (300, app_day('Africa/Douala') - 1, 'done'),
     (301, app_day('Europe/Paris') - 1, 'done');
   INSERT INTO tasks (id, goal_id, title) VALUES
     (400, 100, 'Task A'), (401, 101, 'Task B');
   INSERT INTO journal_entries (user_id, day, body) VALUES
     ('$U3', app_day('Africa/Douala') - 1, 'Journal A'),
     ('$U4', app_day('Europe/Paris') - 1, 'Journal B');
   INSERT INTO ai_requests (id, user_id, created_at) VALUES
     (500, '$U3', now() - interval '1 day'), (501, '$U4', now() - interval '1 day');
   INSERT INTO notification_preferences (user_id) VALUES ('$U3'), ('$U4');
   INSERT INTO push_subscriptions (user_id, session_id, endpoint, endpoint_hash, p256dh, auth)
   SELECT '$U3', id, 'https://push.example/a', repeat('a', 64), 'p256dh-a', 'auth-a'
   FROM sessions WHERE token_hash = repeat('3', 64);
   INSERT INTO push_subscriptions (user_id, session_id, endpoint, endpoint_hash, p256dh, auth)
   SELECT '$U4', id, 'https://push.example/b', repeat('b', 64), 'p256dh-b', 'auth-b'
   FROM sessions WHERE token_hash = repeat('4', 64);
   INSERT INTO push_deliveries (user_id, endpoint_hash, kind, period_key) VALUES
     ('$U3', repeat('a', 64), 'daily_reminder', '2026-12-28'),
     ('$U4', repeat('b', 64), 'weekly_review', '2026-W52');
   INSERT INTO email_reminder_deliveries (user_id, kind, period_key) VALUES
     ('$U3', 'daily_reminder', '2026-12-28'),
     ('$U4', 'weekly_review', '2026-W52');
   COMMIT;"

run_as_app_val "no tenant context returns zero rows across every tenant table" \
  "SELECT sum(n) FROM (
     SELECT count(*) AS n FROM users
     UNION ALL SELECT count(*) FROM sessions
     UNION ALL SELECT count(*) FROM password_resets
     UNION ALL SELECT count(*) FROM goals
     UNION ALL SELECT count(*) FROM milestones
     UNION ALL SELECT count(*) FROM habits
     UNION ALL SELECT count(*) FROM habit_schedules
     UNION ALL SELECT count(*) FROM habit_months
     UNION ALL SELECT count(*) FROM check_ins
     UNION ALL SELECT count(*) FROM tasks
     UNION ALL SELECT count(*) FROM journal_entries
     UNION ALL SELECT count(*) FROM ai_requests
     UNION ALL SELECT count(*) FROM notification_preferences
     UNION ALL SELECT count(*) FROM push_subscriptions
     UNION ALL SELECT count(*) FROM push_deliveries
     UNION ALL SELECT count(*) FROM email_reminder_deliveries
   ) counts" "0"
run_as_app_val "empty/no context cannot update or delete rows" \
  "BEGIN;
   SET LOCAL app.current_user_id = '';
   WITH u AS (UPDATE goals SET title = 'x' RETURNING 1),
        d AS (DELETE FROM goals RETURNING 1)
   SELECT (SELECT count(*) FROM u) + (SELECT count(*) FROM d);
   COMMIT;" "0"
run_as_app_err "no-context insert is rejected by RLS" \
  "INSERT INTO goals (user_id, year, title) VALUES ('$U3', 2026, 'No context')" \
  "row-level security policy"

run_as_app_val "tenant context sees only its own rows in all tables" \
  "BEGIN;
   SET LOCAL app.current_user_id = '$U3';
   SELECT (SELECT count(*) FROM users) || '|' ||
          (SELECT count(*) FROM sessions) || '|' ||
          (SELECT count(*) FROM password_resets) || '|' ||
          (SELECT count(*) FROM goals) || '|' ||
          (SELECT count(*) FROM milestones) || '|' ||
          (SELECT count(*) FROM habits) || '|' ||
          (SELECT count(*) FROM habit_schedules) || '|' ||
          (SELECT count(*) FROM habit_months) || '|' ||
          (SELECT count(*) FROM check_ins) || '|' ||
          (SELECT count(*) FROM tasks) || '|' ||
          (SELECT count(*) FROM journal_entries) || '|' ||
          (SELECT count(*) FROM ai_requests);
   COMMIT;" "1|1|1|1|1|1|1|1|1|1|1|1"
run_as_app_val "email reminder deliveries are tenant isolated" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   SELECT count(*) FROM email_reminder_deliveries; COMMIT;" "1"
run_val "email reminder discovery finds due local times without any push subscription" \
  "BEGIN;
   INSERT INTO users (id, email, timezone, locale) VALUES
     ('55555555-5555-4555-8555-555555555555', 'email-rls@example.com', 'Africa/Douala', 'fr');
   INSERT INTO notification_preferences (user_id, daily_reminder_enabled, daily_reminder_minutes,
     weekly_review_enabled, weekly_review_day, weekly_review_minutes)
   VALUES ('55555555-5555-4555-8555-555555555555', true, 540, true, 1, 540);
   SELECT count(*) || '|' || string_agg(email || ':' || kind || ':' || period_key, ',' ORDER BY kind)
   FROM email_due_reminders('2026-12-28T08:00:30Z'::timestamptz, 90);
   ROLLBACK;" "2|email-rls@example.com:daily_reminder:2026-12-28,email-rls@example.com:weekly_review:2026-W53"
run_val "email reminder discovery respects the delivery window" \
  "BEGIN;
   INSERT INTO users (id, email, timezone, locale) VALUES
     ('55555555-5555-4555-8555-555555555555', 'email-rls@example.com', 'Africa/Douala', 'fr');
   INSERT INTO notification_preferences (user_id, daily_reminder_enabled, daily_reminder_minutes)
   VALUES ('55555555-5555-4555-8555-555555555555', true, 540);
   SELECT count(*) FROM email_due_reminders('2026-12-28T08:02:00Z'::timestamptz, 90);
   ROLLBACK;" "0"
run_val "email reminder purge removes only rows older than the cutoff" \
  "BEGIN;
   INSERT INTO email_reminder_deliveries (user_id, kind, period_key, sent_at) VALUES
     ('$U3', 'daily_reminder', 'old-delivery', now() - interval '100 days');
   SELECT email_purge_reminder_deliveries(now() - interval '90 days'); 
   ROLLBACK;" "1"
run_as_app_val "tenant cannot read another tenant's row by id" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   SELECT count(*) FROM users WHERE id = '$U4'; COMMIT;" "0"
run_as_app_val "cross-tenant update affects zero rows" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   WITH u AS (UPDATE goals SET title = 'Hacked' WHERE id = 101 RETURNING 1)
   SELECT count(*) FROM u; COMMIT;" "0"
run_as_app_val "cross-tenant delete affects zero rows" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   WITH d AS (DELETE FROM goals WHERE id = 101 RETURNING 1)
   SELECT count(*) FROM d; COMMIT;" "0"
run_as_app_val "cross-tenant child update affects zero rows" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   WITH u AS (UPDATE check_ins SET status = 'skipped' WHERE habit_id = 301 RETURNING 1)
   SELECT count(*) FROM u; COMMIT;" "0"
run_as_app_err "cross-tenant direct insert is rejected by RLS" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   INSERT INTO goals (user_id, year, title) VALUES ('$U4', 2026, 'Forbidden'); COMMIT;" \
  "row-level security policy"
run_as_app_err "cross-tenant child insert is rejected by RLS" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   INSERT INTO milestones (goal_id, title) VALUES (101, 'Forbidden'); COMMIT;" \
  "row-level security policy"
run_as_app_err "cannot reassign own row to another tenant" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   UPDATE goals SET user_id = '$U4' WHERE id = 100; COMMIT;" \
  "row-level security policy"
run_as_app_err "cannot reparent own child row to another tenant" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   UPDATE tasks SET goal_id = 101 WHERE id = 400; COMMIT;" \
  "row-level security policy"

run_as_app_val "own rows allow insert, select, update and delete under context" \
  "BEGIN;
   SET LOCAL app.current_user_id = '$U3';
   INSERT INTO goals (id, user_id, year, title) VALUES (102, '$U3', 2026, 'Own goal');
   UPDATE goals SET title = 'Own updated' WHERE id = 102;
   SELECT title FROM goals WHERE id = 102;
   INSERT INTO tasks (id, goal_id, title) VALUES (402, 100, 'Own task');
   UPDATE tasks SET title = 'Own task updated' WHERE id = 402;
   SELECT title FROM tasks WHERE id = 402;
   DELETE FROM tasks WHERE id = 402;
   DELETE FROM goals WHERE id = 102;
   SELECT (SELECT count(*) FROM tasks WHERE id = 402)
        + (SELECT count(*) FROM goals WHERE id = 102);
   COMMIT;" $'Own updated\nOwn task updated\n0'

run_as_app_val "pre-auth email lookup works without tenant context" \
  "SELECT id::text || '|' || email || '|' || coalesce(name, '') || '|' || coalesce(password_hash, '') || '|' || role::text
   FROM auth_find_user_by_email('rls-a@example.com')" \
  "$U3|rls-a@example.com|RLS A|hash-a|user"
run_as_app_val "session token lookup works without tenant context" \
  "SELECT user_id::text || '|' || email || '|' || timezone || '|' || role::text || '|' || (created_at IS NOT NULL)::text
   FROM auth_find_session(repeat('3',64))" \
  "$U3|rls-a@example.com|Africa/Douala|user|true"
run_as_app_val "password reset token lookup works without tenant context" \
  "SELECT user_id::text || '|' || (used_at IS NULL)::text
   FROM auth_find_password_reset(repeat('c',64))" \
  "$U3|true"
run_as_app_val "logout session delete works without tenant context" \
  "SELECT auth_delete_session(repeat('9',64))" "1"
run_as_app_val "deleted session token is gone" \
  "SELECT auth_delete_session(repeat('9',64))" "0"

run_ok "seed expired/used auth rows and old AI metadata across tenants" \
  "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
     (repeat('5',64), '$U3', now() - interval '2 days', now() - interval '1 day'),
     (repeat('6',64), '$U4', now() - interval '2 days', now() - interval '1 day');
   INSERT INTO password_resets (user_id, token_hash, created_at, expires_at) VALUES
     ('$U3', repeat('e',64), now() - interval '2 days', now() - interval '1 day'),
     ('$U4', repeat('2',64), now() - interval '2 days', now() - interval '1 day');
   INSERT INTO password_resets (user_id, token_hash, created_at, expires_at, used_at) VALUES
     ('$U3', repeat('1',64), now() - interval '2 days', now() + interval '1 hour', now() - interval '1 hour');
   INSERT INTO ai_requests (id, user_id, created_at) VALUES
     (502, '$U3', now() - interval '40 days'),
     (503, '$U4', now() - interval '40 days');"

run_as_app_val "auth purge cleans expired sessions and expired/used resets across tenants" \
  "SELECT sessions_deleted || '|' || password_resets_deleted FROM auth_purge_expired(now())" \
  "2|3"
run_val "auth purge keeps active sessions and resets for both tenants" \
  "SELECT (SELECT count(*) FROM sessions
           WHERE token_hash IN (repeat('3',64), repeat('4',64))) || '|' ||
          (SELECT count(*) FROM password_resets
           WHERE token_hash IN (repeat('c',64), repeat('d',64), repeat('e',64), repeat('2',64), repeat('1',64)))" \
  "2|2"

# --- request metrics + admin overview ---------------------------------------
run_ok "seed an admin account and session" \
  "INSERT INTO users (id, email, name, role) VALUES
     ('55555555-5555-4555-8555-555555555556', 'admin@example.com', 'Admin', 'admin');
   INSERT INTO sessions (token_hash, user_id, expires_at) VALUES
     (repeat('7',64), '55555555-5555-4555-8555-555555555556', now() + interval '1 day'),
     (repeat('8',64), '$U3', now() + interval '1 day');"
run_val "request_metrics stores only bucket timestamp and request count" \
  "SELECT string_agg(column_name, ',' ORDER BY ordinal_position)
   FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'request_metrics'" \
  "bucket_start,requests"
run_as_app_val "metrics batch upsert merges duplicate buckets and accumulates" \
  "SELECT request_metrics_record('[
     {\"bucketStart\":\"2026-12-28T08:00:30Z\",\"requests\":3},
     {\"bucketStart\":\"2026-12-28T08:00:30Z\",\"requests\":2},
     {\"bucketStart\":\"2026-12-28T07:59:50Z\",\"requests\":4},
     {\"bucketStart\":\"2026-12-28T07:58:00Z\",\"requests\":1}
   ]'::jsonb);
   SELECT request_metrics_record('[{\"bucketStart\":\"2026-12-28T08:00:30Z\",\"requests\":1}]'::jsonb);" \
  $'3\n1'
run_as_app_err "metrics batch rejects non-array input" \
  "SELECT request_metrics_record('{}'::jsonb)" \
  "must be a JSON array"
run_as_app_val "admin overview returns rolling totals, users and 60-minute series" \
  "SELECT (o ->> 'usersTotal') || '|' || (o ->> 'requestsLastMinute') || '|' ||
          (o ? 'networks')::text || '|' || (o ? 'activeNetworks')::text || '|' ||
          jsonb_array_length(o -> 'users') || '|' ||
          (o -> 'users' -> 0 ->> 'name') || ':' ||
          (o -> 'users' -> 0 ->> 'email') || ':' ||
          (o -> 'users' -> 0 ->> 'role') || '|' ||
          (SELECT string_agg(u ->> 'name', ',' ORDER BY u ->> 'name')
           FROM jsonb_array_elements(o -> 'users') AS u) || '|' ||
          jsonb_array_length(o -> 'requestsPerMinute') || '|' ||
          (o -> 'requestsPerMinute' -> 57 ->> 'requests') || '|' ||
          (o -> 'requestsPerMinute' -> 59 ->> 'requests') || '|' ||
          (o -> 'requestsPerMinute' -> 59 ->> 'minute') || '|' ||
          length(o ->> 'generatedAt') || '|' ||
          length(o -> 'users' -> 0 ->> 'createdAt')
   FROM admin_overview(repeat('7',64), '2026-12-28T08:00:35Z'::timestamptz) AS o" \
  "4|10|false|false|4|Admin:admin@example.com:admin|Admin,RLS A,RLS B|60|1|6|2026-12-28T08:00:00Z|24|24"
run_as_app_err "admin overview rejects a non-admin session" \
  "SELECT admin_overview(repeat('8',64), '2026-12-28T08:00:35Z'::timestamptz)" \
  "admin access required"
run_as_app_err "admin overview rejects an unknown session token" \
  "SELECT admin_overview(repeat('0',64), '2026-12-28T08:00:35Z'::timestamptz)" \
  "admin access required"
run_as_app_err "admin overview rejects an expired admin session" \
  "SELECT admin_overview(repeat('7',64), now() + interval '30 days')" \
  "admin access required"
run_as_app_val "metrics purge removes only buckets older than the cutoff" \
  "SELECT request_metrics_purge('2026-12-28T07:59:00Z'::timestamptz);
   SELECT (o -> 'requestsPerMinute' -> 57 ->> 'requests') || '|' ||
          (o ->> 'requestsLastMinute') || '|' ||
          jsonb_array_length(o -> 'users')
   FROM admin_overview(repeat('7',64), '2026-12-28T08:00:35Z'::timestamptz) AS o;" \
  $'1\n0|10|4'

run_as_app_val "AI retention purge runs globally in bounded batches" \
  "SELECT retention_purge_ai_requests(now() - interval '30 days', 1);
   SELECT retention_purge_ai_requests(now() - interval '30 days', 1);
   SELECT retention_purge_ai_requests(now() - interval '30 days', 1);" \
  $'1\n1\n0'
run_val "AI retention purge removes old rows and keeps recent rows across tenants" \
  "SELECT (SELECT count(*) FROM ai_requests WHERE id IN (500, 501)) || '|' ||
          (SELECT count(*) FROM ai_requests WHERE id IN (502, 503))" \
  "2|0"
run_as_app_val "global AI spend guard sums costs across tenants" \
  "BEGIN; SET LOCAL app.current_user_id = '$U3';
   INSERT INTO ai_requests (user_id, kind, model, input_tokens, output_tokens, cost_usd)
   VALUES ('$U3', 'plan_goal', 'test-model', 100, 50, 0.001250);
   COMMIT;
   BEGIN; SET LOCAL app.current_user_id = '$U4';
   INSERT INTO ai_requests (user_id, kind, model, input_tokens, output_tokens, cost_usd)
   VALUES ('$U4', 'plan_goal', 'test-model', 200, 80, 0.002500);
   COMMIT;
   SELECT ai_spend_since(now() - interval '1 day');" "0.003750"
run_as_app_err "runtime role cannot read Prisma migration metadata" \
  "SELECT count(*) FROM _prisma_migrations" \
  "permission denied"
run_as_app_val "account deletion runs under RLS and cascades all tenant rows" \
  "BEGIN; SET LOCAL app.current_user_id = '$U4';
   WITH d AS (DELETE FROM users WHERE id = '$U4' RETURNING 1)
   SELECT count(*) FROM d; COMMIT;" "1"
run_val "account deletion cascade removed every row of the deleted tenant" \
  "SELECT (SELECT count(*) FROM users WHERE id = '$U4')
        + (SELECT count(*) FROM sessions WHERE user_id = '$U4')
        + (SELECT count(*) FROM password_resets WHERE user_id = '$U4')
        + (SELECT count(*) FROM goals WHERE user_id = '$U4')
        + (SELECT count(*) FROM milestones WHERE goal_id = 101)
        + (SELECT count(*) FROM habits WHERE goal_id = 101)
        + (SELECT count(*) FROM habit_schedules WHERE habit_id = 301)
        + (SELECT count(*) FROM habit_months WHERE habit_id = 301)
        + (SELECT count(*) FROM check_ins WHERE habit_id = 301)
        + (SELECT count(*) FROM tasks WHERE goal_id = 101)
        + (SELECT count(*) FROM journal_entries WHERE user_id = '$U4')
        + (SELECT count(*) FROM ai_requests WHERE user_id = '$U4')
        + (SELECT count(*) FROM email_reminder_deliveries WHERE user_id = '$U4')" "0"
run_val "deleting one tenant left the other tenant's rows intact" \
  "SELECT (SELECT count(*) FROM users WHERE id = '$U3')
        + (SELECT count(*) FROM goals WHERE id = 100)
        + (SELECT count(*) FROM habits WHERE id = 300)
        + (SELECT count(*) FROM journal_entries WHERE user_id = '$U3')
        + (SELECT count(*) FROM ai_requests WHERE id = 500)" "5"

echo
echo "All $PASS schema checks passed."
