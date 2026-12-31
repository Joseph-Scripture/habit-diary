-- Account roles and aggregated API traffic metrics for the admin dashboard.
--
-- Every account uses the same users table and auth endpoints. Public signup
-- always gets role = 'user'; promotion to admin is an out-of-band operator
-- action using the owner/migration database connection. Session lookups return
-- the current role so a promotion or demotion takes effect on the next request.
--
-- request_metrics stores only masked networks (IPv4 /24, IPv6 /64) in 10-second
-- UTC buckets. It has RLS enabled without policies and no table grants for the
-- runtime role: writes and reads go through SECURITY DEFINER functions.

CREATE TYPE user_role AS ENUM ('user', 'admin');

ALTER TABLE users
  ADD COLUMN role user_role NOT NULL DEFAULT 'user';

CREATE TABLE request_metrics (
  bucket_start timestamptz NOT NULL,
  network      text NOT NULL,
  requests     integer NOT NULL,
  CONSTRAINT request_metrics_pkey PRIMARY KEY (bucket_start, network),
  CONSTRAINT request_metrics_requests_positive CHECK (requests > 0),
  CONSTRAINT request_metrics_network_valid
    CHECK (network = btrim(network) AND char_length(network) BETWEEN 1 AND 64)
);

CREATE INDEX request_metrics_bucket_start_idx ON request_metrics(bucket_start);

ALTER TABLE request_metrics ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Auth lookups now include the account role.
-- ---------------------------------------------------------------------------

DROP FUNCTION auth_find_user_by_email(text);

CREATE FUNCTION auth_find_user_by_email(p_email text)
RETURNS TABLE (
  id uuid,
  email text,
  name text,
  password_hash text,
  timezone text,
  locale locale,
  role user_role,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT u.id, u.email, u.name, u.password_hash, u.timezone, u.locale, u.role,
         u.created_at, u.updated_at
  FROM users u
  WHERE u.email = p_email
  LIMIT 1
$$;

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
  role user_role,
  user_created_at timestamptz,
  user_updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT s.token_hash, s.id, s.user_id, s.created_at, s.expires_at, s.last_used_at, s.user_agent,
         u.email, u.name, u.timezone, u.locale, u.role,
         u.created_at, u.updated_at
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
  LIMIT 1
$$;

-- ---------------------------------------------------------------------------
-- Traffic metric writes, reads and retention
-- ---------------------------------------------------------------------------

-- Add a flushed batch of aggregated counters. Called by the runtime role.
CREATE FUNCTION request_metrics_record(p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
DECLARE
  v_count integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'rows must be a JSON array' USING ERRCODE = '22023';
  END IF;

  -- Aggregate duplicate keys defensively so a batch can never hit the same
  -- conflict target twice (which PostgreSQL rejects in a single INSERT).
  INSERT INTO request_metrics (bucket_start, network, requests)
  SELECT (r.value ->> 'bucketStart')::timestamptz,
         btrim(r.value ->> 'network'),
         sum((r.value ->> 'requests')::integer)::integer
  FROM jsonb_array_elements(p_rows) AS r(value)
  GROUP BY 1, 2
  HAVING sum((r.value ->> 'requests')::integer) > 0
  ON CONFLICT (bucket_start, network) DO UPDATE
    SET requests = request_metrics.requests + EXCLUDED.requests;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Admin overview: total registered accounts, requests in the rolling last
-- 60 seconds (six aligned 10-second buckets), the top networks in that window,
-- and a 60-point per-minute chart. Fails closed unless the supplied session
-- token hash belongs to a non-expired admin session. The role is checked in
-- the database on every call, so demotion takes effect immediately.
CREATE FUNCTION admin_overview(
  p_token_hash text,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
DECLARE
  v_current_bucket timestamptz;
  v_minute_now timestamptz;
  v_overview jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = p_token_hash
      AND s.expires_at > p_now
      AND u.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'admin access required' USING ERRCODE = '42501';
  END IF;

  v_current_bucket := to_timestamp(floor(extract(epoch FROM p_now) / 10) * 10);
  v_minute_now := date_trunc('minute', p_now, 'UTC');

  SELECT jsonb_build_object(
    'generatedAt', to_char(p_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'usersTotal', (
      SELECT count(*)::integer FROM users
    ),
    'requestsLastMinute', (
      SELECT COALESCE(sum(requests), 0)::integer
      FROM request_metrics
      WHERE bucket_start >= v_current_bucket - interval '50 seconds'
    ),
    'activeNetworks', (
      SELECT count(DISTINCT network)::integer
      FROM request_metrics
      WHERE bucket_start >= v_current_bucket - interval '50 seconds'
    ),
    'requestsPerMinute', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'minute', to_char(b.minute AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00"Z"'),
          'requests', COALESCE(s.total, 0)
        ) ORDER BY b.minute
      )
      FROM generate_series(
        v_minute_now - interval '59 minutes',
        v_minute_now,
        interval '1 minute'
      ) AS b(minute)
      LEFT JOIN (
        SELECT date_trunc('minute', bucket_start, 'UTC') AS minute,
               sum(requests)::integer AS total
        FROM request_metrics
        WHERE bucket_start >= v_minute_now - interval '59 minutes'
        GROUP BY 1
      ) s ON s.minute = b.minute
    ), '[]'::jsonb),
    'networks', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('network', n.network, 'requests', n.total)
        ORDER BY n.total DESC, n.network
      )
      FROM (
        SELECT network, sum(requests)::integer AS total
        FROM request_metrics
        WHERE bucket_start >= v_current_bucket - interval '50 seconds'
        GROUP BY network
        ORDER BY total DESC, network
        LIMIT 100
      ) n
    ), '[]'::jsonb)
  ) INTO v_overview;

  RETURN v_overview;
END;
$$;

CREATE FUNCTION request_metrics_purge(p_before timestamptz)
RETURNS integer
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  WITH deleted AS (
    DELETE FROM request_metrics WHERE bucket_start < p_before RETURNING 1
  )
  SELECT count(*)::integer FROM deleted
$$;

REVOKE ALL ON FUNCTION auth_find_user_by_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION request_metrics_record(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_overview(text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION request_metrics_purge(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'REVOKE ALL ON TABLE request_metrics FROM habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_find_user_by_email(text) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth_find_session(text) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION request_metrics_record(jsonb) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION admin_overview(text, timestamptz) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION request_metrics_purge(timestamptz) TO habit_diary_app';
  END IF;
END;
$$;
