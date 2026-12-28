-- Session enrichment for device/session management.
-- Sessions keep token_hash as primary key; id is a safe public identifier and
-- never exposes the token hash. last_used_at is updated opportunistically by
-- auth_touch_session() (at most once every five minutes per session).

ALTER TABLE sessions
  ADD COLUMN id uuid,
  ADD COLUMN last_used_at timestamptz,
  ADD COLUMN user_agent varchar(512);

UPDATE sessions
SET id = gen_random_uuid(),
    last_used_at = created_at
WHERE id IS NULL;

ALTER TABLE sessions
  ALTER COLUMN id SET NOT NULL,
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN last_used_at SET NOT NULL,
  ALTER COLUMN last_used_at SET DEFAULT now();

ALTER TABLE sessions
  ADD CONSTRAINT sessions_id_key UNIQUE (id);

-- Return type changes, so the function must be dropped and recreated.
DROP FUNCTION auth_find_session(text);

CREATE FUNCTION auth_find_session(p_token_hash text)
RETURNS TABLE (
  token_hash text,
  id uuid,
  user_id uuid,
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
  SELECT s.token_hash, s.id, s.user_id, s.expires_at, s.last_used_at, s.user_agent,
         u.email, u.name, u.timezone, u.locale,
         u.created_at, u.updated_at
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
  LIMIT 1
$$;

-- Update last_used_at at most once per five minutes to avoid a write on every
-- authenticated request. SECURITY DEFINER because authentication runs before a
-- tenant context exists.
CREATE FUNCTION auth_touch_session(p_token_hash text, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE sessions
  SET last_used_at = p_now
  WHERE token_hash = p_token_hash
    AND expires_at > p_now
    AND last_used_at < p_now - interval '5 minutes';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_touch_session(text, timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_find_session(text) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_touch_session(text, timestamptz) TO habit_diary_app';
  END IF;
END;
$$;
