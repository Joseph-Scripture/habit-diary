-- Remove network dimensions from API traffic metrics and add the registered
-- user list to the admin overview. Existing masked network aggregates are
-- discarded; request_metrics now stores only a count per 10-second UTC bucket.

DROP FUNCTION request_metrics_record(jsonb);
DROP FUNCTION admin_overview(text, timestamptz);
DROP FUNCTION request_metrics_purge(timestamptz);
DROP TABLE request_metrics;

CREATE TABLE request_metrics (
  bucket_start timestamptz NOT NULL,
  requests     integer NOT NULL,
  CONSTRAINT request_metrics_pkey PRIMARY KEY (bucket_start),
  CONSTRAINT request_metrics_requests_positive CHECK (requests > 0)
);

ALTER TABLE request_metrics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE request_metrics FROM PUBLIC;

-- Add a flushed batch of per-bucket counters. Called by the runtime role.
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

  -- Aggregate duplicate buckets defensively so a batch can never hit the same
  -- conflict target twice (which PostgreSQL rejects in a single INSERT).
  INSERT INTO request_metrics (bucket_start, requests)
  SELECT (r.value ->> 'bucketStart')::timestamptz,
         sum((r.value ->> 'requests')::integer)::integer
  FROM jsonb_array_elements(p_rows) AS r(value)
  GROUP BY 1
  HAVING sum((r.value ->> 'requests')::integer) > 0
  ON CONFLICT (bucket_start) DO UPDATE
    SET requests = request_metrics.requests + EXCLUDED.requests;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Admin overview: total registered accounts, requests in the rolling last
-- 60 seconds (six aligned 10-second buckets), a 60-point per-minute chart, and
-- up to the 100 newest registered accounts. Fails closed unless the supplied
-- session token hash belongs to a non-expired admin session. The role is
-- checked in the database on every call, so demotion takes effect immediately.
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
    'users', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', u.id,
          'name', u.name,
          'email', u.email,
          'role', u.role,
          'createdAt', to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) ORDER BY u.created_at DESC, u.id DESC
      )
      FROM (
        SELECT id, name, email, role, created_at
        FROM users
        ORDER BY created_at DESC, id DESC
        LIMIT 100
      ) u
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

REVOKE ALL ON FUNCTION request_metrics_record(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_overview(text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION request_metrics_purge(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'REVOKE ALL ON TABLE request_metrics FROM habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION request_metrics_record(jsonb) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION admin_overview(text, timestamptz) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION request_metrics_purge(timestamptz) TO habit_diary_app';
  END IF;
END;
$$;
