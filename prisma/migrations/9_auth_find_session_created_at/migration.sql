-- Sessions are listed and authenticated using the public auth_find_session
-- lookup. Migration 7 recreated the function with the new session columns but
-- omitted sessions.created_at, which the repository projects as createdAt.
-- Recreate the function with the full column list (return type changed, so it
-- must be dropped first).

DROP FUNCTION auth_find_session(text);

CREATE FUNCTION auth_find_session(p_token_hash text)
RETURNS TABLE (
  token_hash text,
  id uuid,
  user_id uuid,
  created_at timestamptz,
  expires_at timestamptz,
  last_used_at timestamptz,
  user_agent varchar,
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
  SELECT s.token_hash, s.id, s.user_id, s.created_at, s.expires_at, s.last_used_at, s.user_agent,
         u.email, u.name, u.timezone, u.locale,
         u.created_at, u.updated_at
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_find_session(text) TO habit_diary_app';
  END IF;
END;
$$;
