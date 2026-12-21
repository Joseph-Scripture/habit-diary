-- Habit diary: PostgreSQL schema (initial release)
-- Hand-written migration. Prisma cannot express CHECK constraints, native
-- enum types, triggers, deferred constraint triggers or helper functions, so
-- those rules live here alongside the tables and are the source of truth.
-- Never use `prisma db push` on this project: apply migrations only.

-- ---------------------------------------------------------------------------
-- Enum types
-- ---------------------------------------------------------------------------

CREATE TYPE locale AS ENUM ('en', 'fr');
CREATE TYPE check_in_status AS ENUM ('done', 'skipped');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_sub  text NOT NULL,                 -- "sub" claim from the verified Google ID token
  email       text NOT NULL,                 -- can change; never use it to identify a user
  name        text,
  timezone    text NOT NULL DEFAULT 'Africa/Douala', -- IANA name, validated by trigger below
  locale      locale NOT NULL DEFAULT 'en'::locale,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_google_sub_key UNIQUE (google_sub),
  CONSTRAINT users_email_not_blank CHECK (length(btrim(email)) > 0)
);

-- The app's own login sessions (not Google's tokens)
CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,              -- SHA-256 hex of the random value in the cookie
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  CONSTRAINT sessions_token_hash_format CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT sessions_expires_after_creation CHECK (expires_at > created_at)
);

CREATE TABLE goals (
  id          serial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  year        int NOT NULL,
  title       text NOT NULL,
  description text,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goals_year_range CHECK (year BETWEEN 2026 AND 2100),
  CONSTRAINT goals_title_not_blank CHECK (length(btrim(title)) > 0)
);

CREATE TABLE milestones (
  id           serial PRIMARY KEY,
  goal_id      int NOT NULL REFERENCES goals ON DELETE CASCADE,
  title        text NOT NULL,
  due_date     date,
  position     int NOT NULL DEFAULT 0,
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT milestones_title_not_blank CHECK (length(btrim(title)) > 0),
  -- Composite target so habits/tasks can prove the milestone belongs to the same goal
  CONSTRAINT milestones_id_goal_id_key UNIQUE (id, goal_id)
);

-- No start_date and no unit column: both live in the versioned habit_schedules.
-- A habit starts on MIN(habit_schedules.effective_from).
CREATE TABLE habits (
  id           serial PRIMARY KEY,
  goal_id      int NOT NULL REFERENCES goals ON DELETE CASCADE,
  milestone_id int,
  title        text NOT NULL,
  archived_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habits_title_not_blank CHECK (length(btrim(title)) > 0),
  CONSTRAINT habits_milestone_id_goal_id_fkey
    FOREIGN KEY (milestone_id, goal_id) REFERENCES milestones (id, goal_id)
    ON DELETE NO ACTION ON UPDATE NO ACTION
);

-- A new row for each change, so editing or pausing never rewrites history.
-- unit + target_amount are both NULL (yes/no habit) or both set (measurable).
-- The unit is immutable for the lifetime of a habit (enforced by trigger).
CREATE TABLE habit_schedules (
  habit_id        int NOT NULL REFERENCES habits ON DELETE CASCADE,
  effective_from  date NOT NULL,
  times_per_week  int NOT NULL DEFAULT 7,     -- 7 = daily
  unit            text,                        -- 'pages', 'minutes'; NULL for yes/no habits
  target_amount   numeric(12,2),               -- NULL for yes/no habits
  skips_per_month int NOT NULL DEFAULT 2,
  paused          boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (habit_id, effective_from),
  CONSTRAINT habit_schedules_times_per_week_range CHECK (times_per_week BETWEEN 1 AND 7),
  CONSTRAINT habit_schedules_skips_per_month_range CHECK (skips_per_month BETWEEN 0 AND 31),
  CONSTRAINT habit_schedules_target_requires_unit CHECK (
    (unit IS NULL AND target_amount IS NULL)
    OR (unit IS NOT NULL AND target_amount IS NOT NULL)
  ),
  CONSTRAINT habit_schedules_unit_not_blank CHECK (unit IS NULL OR length(btrim(unit)) > 0),
  CONSTRAINT habit_schedules_target_positive CHECK (target_amount IS NULL OR target_amount > 0)
);

-- One tick per habit per diary day. Day bounds, amount rules and the monthly
-- skip budget are enforced by the validate_check_in() trigger below.
CREATE TABLE check_ins (
  habit_id    int NOT NULL REFERENCES habits ON DELETE CASCADE,
  day         date NOT NULL,
  status      check_in_status NOT NULL,
  amount      numeric(12,2),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (habit_id, day),                 -- one tick per habit per day
  CONSTRAINT check_ins_amount_non_negative CHECK (amount IS NULL OR amount >= 0)
);

CREATE TABLE tasks (
  id           serial PRIMARY KEY,
  goal_id      int NOT NULL REFERENCES goals ON DELETE CASCADE,
  milestone_id int,
  title        text NOT NULL,
  due_date     date,
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tasks_title_not_blank CHECK (length(btrim(title)) > 0),
  CONSTRAINT tasks_milestone_id_goal_id_fkey
    FOREIGN KEY (milestone_id, goal_id) REFERENCES milestones (id, goal_id)
    ON DELETE NO ACTION ON UPDATE NO ACTION
);

CREATE TABLE journal_entries (
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  day         date NOT NULL,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day),
  CONSTRAINT journal_entries_body_not_blank CHECK (length(btrim(body)) > 0)
);

-- One row per AI provider call, for capping and cost accounting per user.
CREATE TABLE ai_requests (
  id            serial PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'suggestion',
  model         text,
  input_tokens  int,
  output_tokens int,
  cost_usd      numeric(12,6),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_requests_kind_not_blank CHECK (length(btrim(kind)) > 0),
  CONSTRAINT ai_requests_input_tokens_non_negative CHECK (input_tokens IS NULL OR input_tokens >= 0),
  CONSTRAINT ai_requests_output_tokens_non_negative CHECK (output_tokens IS NULL OR output_tokens >= 0),
  CONSTRAINT ai_requests_cost_non_negative CHECK (cost_usd IS NULL OR cost_usd >= 0)
);

-- ---------------------------------------------------------------------------
-- Indexes (explicitly named to match Prisma's naming conventions)
-- ---------------------------------------------------------------------------

CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE INDEX goals_user_id_year_idx ON goals (user_id, year);

CREATE INDEX milestones_goal_id_idx ON milestones (goal_id);

CREATE INDEX habits_goal_id_idx ON habits (goal_id);
CREATE INDEX habits_milestone_id_goal_id_idx ON habits (milestone_id, goal_id);

CREATE INDEX tasks_goal_id_idx ON tasks (goal_id);
CREATE INDEX tasks_milestone_id_goal_id_idx ON tasks (milestone_id, goal_id);

CREATE INDEX ai_requests_user_id_created_at_idx ON ai_requests (user_id, created_at);
CREATE INDEX ai_requests_user_id_kind_created_at_idx ON ai_requests (user_id, kind, created_at);

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- The user's current "diary day"; the day ends at 3am local time.
CREATE FUNCTION app_day(tz text) RETURNS date
LANGUAGE sql STABLE AS
$$ SELECT ((now() AT TIME ZONE tz) - interval '3 hours')::date $$;

-- Keep updated_at honest even for updates made with raw SQL.
CREATE FUNCTION touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- Reject timezone values that app_day() / Postgres would not recognise.
CREATE FUNCTION enforce_valid_timezone() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'invalid IANA timezone: %', NEW.timezone
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Deleting a milestone must not delete or orphan its habits/tasks: unlink them
-- first (sets milestone_id = NULL) so the NO ACTION composite FK passes.
CREATE FUNCTION unlink_milestone_children() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE habits SET milestone_id = NULL WHERE milestone_id = OLD.id;
  UPDATE tasks SET milestone_id = NULL WHERE milestone_id = OLD.id;
  RETURN OLD;
END;
$$;

-- Deferred check: at commit, a newly inserted habit must have a schedule.
CREATE FUNCTION enforce_habit_has_schedule() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM habit_schedules WHERE habit_id = NEW.id) THEN
    RAISE EXCEPTION 'habit % must have at least one schedule row', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

-- Deferred check: deleting schedules must not leave a habit without any
-- (deleting the habit itself is fine because the parent row is gone by then).
CREATE FUNCTION enforce_habit_schedule_remaining() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM habits WHERE id = OLD.habit_id)
     AND NOT EXISTS (SELECT 1 FROM habit_schedules WHERE habit_id = OLD.habit_id) THEN
    RAISE EXCEPTION 'habit % must keep at least one schedule row', OLD.habit_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

-- Schedule versions are append-only. The unit is fixed when the habit is
-- first created and cannot change in later versions.
CREATE FUNCTION validate_habit_schedule() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_first_unit text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.habit_id IS DISTINCT FROM OLD.habit_id THEN
      RAISE EXCEPTION 'habit_schedules rows cannot be moved to another habit'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.unit IS DISTINCT FROM OLD.unit THEN
      RAISE EXCEPTION 'unit is immutable for the lifetime of a habit'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT hs.unit INTO v_first_unit
  FROM habit_schedules hs
  WHERE hs.habit_id = NEW.habit_id
  ORDER BY hs.effective_from
  LIMIT 1;

  IF FOUND AND NEW.unit IS DISTINCT FROM v_first_unit THEN
    RAISE EXCEPTION 'unit is immutable for the lifetime of a habit (expected %)',
      coalesce(v_first_unit, 'NULL')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Enforces check-in invariants that span several tables:
--   * day is not before the habit start (MIN effective_from)
--   * day is not after the current diary day in the user's timezone
--   * measurable habits (target_amount NOT NULL) require a positive amount
--     when done; skipped check-ins and yes/no habits carry no amount
-- Locks the habit row so concurrent check-in writers for one habit serialize;
-- the monthly skip budget is checked by the deferred enforce_skip_budget()
-- trigger, which can see all rows written earlier in the same transaction.
CREATE FUNCTION validate_check_in() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_timezone text;
  v_start    date;
  v_schedule habit_schedules%ROWTYPE;
BEGIN
  SELECT u.timezone INTO v_timezone
  FROM habits h
  JOIN goals g ON g.id = h.goal_id
  JOIN users u ON u.id = g.user_id
  WHERE h.id = NEW.habit_id
  FOR UPDATE OF h;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'habit % does not exist', NEW.habit_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT MIN(effective_from) INTO v_start
  FROM habit_schedules
  WHERE habit_id = NEW.habit_id;

  IF v_start IS NULL THEN
    RAISE EXCEPTION 'habit % has no schedule', NEW.habit_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.day < v_start THEN
    RAISE EXCEPTION 'check-in day % is before the habit start date %', NEW.day, v_start
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.day > app_day(v_timezone) THEN
    RAISE EXCEPTION 'check-in day % is in the future (diary day for % is %)',
      NEW.day, v_timezone, app_day(v_timezone)
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_schedule
  FROM habit_schedules
  WHERE habit_id = NEW.habit_id AND effective_from <= NEW.day
  ORDER BY effective_from DESC
  LIMIT 1;

  IF v_schedule.target_amount IS NULL THEN
    IF NEW.amount IS NOT NULL THEN
      RAISE EXCEPTION 'amount must be NULL for a yes/no habit'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status = 'done' THEN
    IF NEW.amount IS NULL OR NEW.amount <= 0 THEN
      RAISE EXCEPTION 'a done check-in for a measurable habit requires a positive amount'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.amount IS NOT NULL THEN
    RAISE EXCEPTION 'a skipped check-in must not record an amount'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- Deferred skip-budget check: at commit, each skipped day is counted against
-- the skips_per_month of the schedule that applies on that day. Deferring to
-- commit means multi-row statements and concurrent writers (serialized by the
-- habit row lock above) cannot slip past the budget together.
CREATE FUNCTION enforce_skip_budget() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_limit int;
  v_used  int;
BEGIN
  IF NEW.status <> 'skipped' THEN
    RETURN NULL;
  END IF;

  SELECT s.skips_per_month INTO v_limit
  FROM habit_schedules s
  WHERE s.habit_id = NEW.habit_id AND s.effective_from <= NEW.day
  ORDER BY s.effective_from DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'habit % has no schedule covering day %', NEW.habit_id, NEW.day
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO v_used
  FROM check_ins c
  WHERE c.habit_id = NEW.habit_id
    AND c.status = 'skipped'
    AND c.day >= date_trunc('month', NEW.day)::date
    AND c.day < (date_trunc('month', NEW.day) + interval '1 month')::date;

  IF v_used > v_limit THEN
    RAISE EXCEPTION 'skip budget exhausted: % of % skips used in %',
      v_used, v_limit, to_char(NEW.day, 'YYYY-MM')
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

-- Journal entries cannot be future-dated relative to the user's diary day.
CREATE FUNCTION validate_journal_day() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_timezone text;
BEGIN
  SELECT u.timezone INTO v_timezone
  FROM users u
  WHERE u.id = NEW.user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user % does not exist', NEW.user_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.day > app_day(v_timezone) THEN
    RAISE EXCEPTION 'journal day % is in the future (diary day for % is %)',
      NEW.day, v_timezone, app_day(v_timezone)
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

CREATE TRIGGER users_touch_updated_at
BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TRIGGER users_validate_timezone
BEFORE INSERT OR UPDATE OF timezone ON users
FOR EACH ROW EXECUTE FUNCTION enforce_valid_timezone();

CREATE TRIGGER goals_touch_updated_at
BEFORE UPDATE ON goals
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TRIGGER milestones_touch_updated_at
BEFORE UPDATE ON milestones
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TRIGGER milestones_unlink_children
BEFORE DELETE ON milestones
FOR EACH ROW EXECUTE FUNCTION unlink_milestone_children();

CREATE TRIGGER habits_touch_updated_at
BEFORE UPDATE ON habits
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE CONSTRAINT TRIGGER habits_require_schedule
AFTER INSERT ON habits
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_habit_has_schedule();

CREATE TRIGGER habit_schedules_validate
BEFORE INSERT OR UPDATE ON habit_schedules
FOR EACH ROW EXECUTE FUNCTION validate_habit_schedule();

CREATE CONSTRAINT TRIGGER habit_schedules_keep_one
AFTER DELETE ON habit_schedules
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_habit_schedule_remaining();

CREATE TRIGGER check_ins_validate
BEFORE INSERT OR UPDATE ON check_ins
FOR EACH ROW EXECUTE FUNCTION validate_check_in();

CREATE CONSTRAINT TRIGGER check_ins_enforce_skip_budget
AFTER INSERT OR UPDATE OF status, day, habit_id ON check_ins
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_skip_budget();

CREATE TRIGGER check_ins_touch_updated_at
BEFORE UPDATE ON check_ins
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TRIGGER tasks_touch_updated_at
BEFORE UPDATE ON tasks
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TRIGGER journal_entries_validate_day
BEFORE INSERT OR UPDATE OF user_id, day ON journal_entries
FOR EACH ROW EXECUTE FUNCTION validate_journal_day();

CREATE TRIGGER journal_entries_touch_updated_at
BEFORE UPDATE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
