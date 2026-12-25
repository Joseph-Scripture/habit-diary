-- Row-level security for all user-owned data.
--
-- Runtime connections MUST use a non-owner role (for example habit_diary_app)
-- with NOBYPASSRLS. Table owners and superusers bypass RLS, so the migration
-- owner remains the privileged role for migrations and owns the SECURITY
-- DEFINER functions below. User-scoped application work sets
-- app.current_user_id inside a transaction (SET LOCAL / set_config(..., true)).
--
-- Pre-auth lookups (login email, session token, password reset token) and
-- maintenance purges cannot know the user id before reading; they go through
-- narrow SECURITY DEFINER functions that are not executable by PUBLIC.

-- ---------------------------------------------------------------------------
-- Tenant context helpers
-- ---------------------------------------------------------------------------

CREATE FUNCTION app_current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.current_user_id', true), '')::uuid $$;

-- Ownership helpers for child tables. SECURITY DEFINER avoids recursive RLS
-- checks through the parent tables.
CREATE FUNCTION app_is_goal_owner(p_goal_id integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM goals g
    WHERE g.id = p_goal_id AND g.user_id = app_current_user_id()
  )
$$;

CREATE FUNCTION app_is_habit_owner(p_habit_id integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1
    FROM habits h
    JOIN goals g ON g.id = h.goal_id
    WHERE h.id = p_habit_id AND g.user_id = app_current_user_id()
  )
$$;

-- ---------------------------------------------------------------------------
-- Pre-auth and maintenance functions (SECURITY DEFINER, not PUBLIC)
-- ---------------------------------------------------------------------------

CREATE FUNCTION auth_find_user_by_email(p_email text)
RETURNS TABLE (
  id uuid,
  email text,
  name text,
  password_hash text,
  timezone text,
  locale locale,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT u.id, u.email, u.name, u.password_hash, u.timezone, u.locale,
         u.created_at, u.updated_at
  FROM users u
  WHERE u.email = p_email
  LIMIT 1
$$;

CREATE FUNCTION auth_find_session(p_token_hash text)
RETURNS TABLE (
  token_hash text,
  user_id uuid,
  expires_at timestamptz,
  email text,
  name text,
  timezone text,
  locale locale,
  user_created_at timestamptz,
  user_updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT s.token_hash, s.user_id, s.expires_at,
         u.email, u.name, u.timezone, u.locale,
         u.created_at, u.updated_at
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
  LIMIT 1
$$;

CREATE FUNCTION auth_find_password_reset(p_token_hash text)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  token_hash text,
  expires_at timestamptz,
  used_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT r.id, r.user_id, r.token_hash, r.expires_at, r.used_at, r.created_at
  FROM password_resets r
  WHERE r.token_hash = p_token_hash
  LIMIT 1
$$;

CREATE FUNCTION auth_delete_session(p_token_hash text) RETURNS integer
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  WITH deleted AS (
    DELETE FROM sessions WHERE token_hash = p_token_hash RETURNING 1
  )
  SELECT count(*)::integer FROM deleted
$$;

CREATE FUNCTION auth_purge_expired(p_now timestamptz)
RETURNS TABLE (sessions_deleted integer, password_resets_deleted integer)
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  WITH deleted_sessions AS (
    DELETE FROM sessions WHERE expires_at < p_now RETURNING 1
  ), deleted_resets AS (
    DELETE FROM password_resets
    WHERE expires_at < p_now OR used_at IS NOT NULL
    RETURNING 1
  )
  SELECT
    (SELECT count(*)::integer FROM deleted_sessions),
    (SELECT count(*)::integer FROM deleted_resets)
$$;

CREATE FUNCTION retention_purge_ai_requests(
  p_cutoff timestamptz,
  p_batch_size integer
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
DECLARE
  v_deleted integer;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 THEN
    RAISE EXCEPTION 'batch size must be positive'
      USING ERRCODE = 'check_violation';
  END IF;

  WITH doomed AS (
    SELECT a.id
    FROM ai_requests a
    WHERE a.created_at < p_cutoff
    ORDER BY a.id ASC
    LIMIT p_batch_size
  ), removed AS (
    DELETE FROM ai_requests a
    USING doomed d
    WHERE a.id = d.id
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_deleted FROM removed;

  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION app_current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_is_goal_owner(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_is_habit_owner(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_user_by_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_password_reset(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_delete_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_purge_expired(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION retention_purge_ai_requests(timestamptz, integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Enable RLS and define tenant policies
-- ---------------------------------------------------------------------------

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE habits ENABLE ROW LEVEL SECURITY;
ALTER TABLE habit_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE habit_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE check_ins ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY users_tenant_isolation ON users
  USING (id = app_current_user_id())
  WITH CHECK (id = app_current_user_id());

CREATE POLICY sessions_tenant_isolation ON sessions
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY password_resets_tenant_isolation ON password_resets
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY goals_tenant_isolation ON goals
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY milestones_tenant_isolation ON milestones
  USING (app_is_goal_owner(goal_id))
  WITH CHECK (app_is_goal_owner(goal_id));

CREATE POLICY habits_tenant_isolation ON habits
  USING (app_is_goal_owner(goal_id))
  WITH CHECK (app_is_goal_owner(goal_id));

CREATE POLICY habit_schedules_tenant_isolation ON habit_schedules
  USING (app_is_habit_owner(habit_id))
  WITH CHECK (app_is_habit_owner(habit_id));

CREATE POLICY habit_months_tenant_isolation ON habit_months
  USING (app_is_habit_owner(habit_id))
  WITH CHECK (app_is_habit_owner(habit_id));

CREATE POLICY check_ins_tenant_isolation ON check_ins
  USING (app_is_habit_owner(habit_id))
  WITH CHECK (app_is_habit_owner(habit_id));

CREATE POLICY tasks_tenant_isolation ON tasks
  USING (app_is_goal_owner(goal_id))
  WITH CHECK (app_is_goal_owner(goal_id));

CREATE POLICY journal_entries_tenant_isolation ON journal_entries
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY ai_requests_tenant_isolation ON ai_requests
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

-- ---------------------------------------------------------------------------
-- Runtime role grants (if the deployment pre-created habit_diary_app)
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO habit_diary_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      users, sessions, password_resets, goals, milestones, habits,
      habit_schedules, habit_months, check_ins, tasks, journal_entries,
      ai_requests TO habit_diary_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_current_user_id() TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_is_goal_owner(integer) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_is_habit_owner(integer) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_find_user_by_email(text) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_find_session(text) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_find_password_reset(text) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_delete_session(text) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_purge_expired(timestamptz) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION retention_purge_ai_requests(timestamptz, integer) TO habit_diary_app';
  END IF;
END;
$$;
