-- Push notification preferences, browser subscriptions and delivery dedupe.
-- The frontend uses Web Push (VAPID); no email/SMS provider is involved.

CREATE TABLE notification_preferences (
  user_id                uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  daily_reminder_enabled boolean NOT NULL DEFAULT false,
  daily_reminder_minutes smallint NOT NULL DEFAULT 540,  -- 09:00 local time
  weekly_review_enabled  boolean NOT NULL DEFAULT false,
  weekly_review_day      smallint NOT NULL DEFAULT 7,    -- ISO weekday, 1=Mon..7=Sun
  weekly_review_minutes  smallint NOT NULL DEFAULT 600,  -- 10:00 local time
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_preferences_daily_minutes_range
    CHECK (daily_reminder_minutes BETWEEN 0 AND 1439),
  CONSTRAINT notification_preferences_weekly_day_range
    CHECK (weekly_review_day BETWEEN 1 AND 7),
  CONSTRAINT notification_preferences_weekly_minutes_range
    CHECK (weekly_review_minutes BETWEEN 0 AND 1439)
);

CREATE TRIGGER notification_preferences_touch_updated_at
  BEFORE UPDATE ON notification_preferences
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- One browser PushSubscription per endpoint. A subscription is tied to the
-- session that created it, so signing out or revoking/expiring the session
-- automatically deletes it (ON DELETE CASCADE).
CREATE TABLE push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id    uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  endpoint      text NOT NULL,
  endpoint_hash text NOT NULL,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  user_agent    varchar(512),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  CONSTRAINT push_subscriptions_endpoint_hash_key UNIQUE (endpoint_hash),
  CONSTRAINT push_subscriptions_endpoint_hash_format
    CHECK (endpoint_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT push_subscriptions_endpoint_not_blank
    CHECK (length(btrim(endpoint)) > 0),
  CONSTRAINT push_subscriptions_p256dh_not_blank
    CHECK (length(btrim(p256dh)) > 0),
  CONSTRAINT push_subscriptions_auth_not_blank
    CHECK (length(btrim(auth)) > 0)
);

CREATE INDEX push_subscriptions_user_id_idx ON push_subscriptions(user_id);
CREATE INDEX push_subscriptions_session_id_idx ON push_subscriptions(session_id);

-- Delivery log is keyed by endpoint hash rather than subscription id so a
-- browser that re-subscribes in the same period does not receive duplicates.
CREATE TABLE push_deliveries (
  id            serial PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint_hash text NOT NULL,
  kind          text NOT NULL,
  period_key    text NOT NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_deliveries_endpoint_hash_format
    CHECK (endpoint_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT push_deliveries_kind_valid
    CHECK (kind IN ('daily_reminder', 'weekly_review')),
  CONSTRAINT push_deliveries_period_not_blank
    CHECK (length(btrim(period_key)) > 0),
  CONSTRAINT push_deliveries_endpoint_hash_kind_period_key_key
    UNIQUE (endpoint_hash, kind, period_key)
);

CREATE INDEX push_deliveries_user_id_idx ON push_deliveries(user_id);
CREATE INDEX push_deliveries_sent_at_idx ON push_deliveries(sent_at);

-- Upsert a browser subscription from an authenticated session. A browser may
-- log into a different account; the unique endpoint row is reassigned to the
-- current user/session. The function refuses a session that does not belong
-- to the supplied user.
CREATE FUNCTION push_upsert_subscription(
  p_user_id uuid,
  p_session_id uuid,
  p_endpoint text,
  p_endpoint_hash text,
  p_p256dh text,
  p_auth text,
  p_user_agent varchar
) RETURNS TABLE (id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM sessions s
    WHERE s.id = p_session_id AND s.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'session does not belong to user' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO push_subscriptions (
    user_id, session_id, endpoint, endpoint_hash, p256dh, auth, user_agent
  ) VALUES (
    p_user_id, p_session_id, p_endpoint, p_endpoint_hash, p_p256dh, p_auth, p_user_agent
  )
  ON CONFLICT (endpoint_hash) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    session_id = EXCLUDED.session_id,
    endpoint = EXCLUDED.endpoint,
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    user_agent = EXCLUDED.user_agent,
    created_at = now();

  RETURN QUERY
    SELECT ps.id FROM push_subscriptions ps WHERE ps.endpoint_hash = p_endpoint_hash;
END;
$$;

-- Dispatcher discovery function: find enabled reminders whose local-time
-- window contains p_now. Runs as SECURITY DEFINER because the scheduler has no
-- tenant context; returns only user ids, locale/timezone and the reminder
-- period (no subscription keys or private content). Runtime role execute only.
CREATE FUNCTION push_due_reminders(
  p_now timestamptz,
  p_window_seconds integer DEFAULT 90
) RETURNS TABLE (
  user_id uuid,
  locale locale,
  timezone text,
  kind text,
  period_key text,
  scheduled_for timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  WITH prefs AS (
    SELECT p.user_id, u.locale, u.timezone,
           (p_now AT TIME ZONE u.timezone) AS local_now,
           p.daily_reminder_enabled, p.daily_reminder_minutes,
           p.weekly_review_enabled, p.weekly_review_day, p.weekly_review_minutes
    FROM notification_preferences p
    JOIN users u ON u.id = p.user_id
    WHERE (p.daily_reminder_enabled OR p.weekly_review_enabled)
      AND EXISTS (
        SELECT 1
        FROM push_subscriptions ps
        JOIN sessions s ON s.id = ps.session_id
        WHERE ps.user_id = p.user_id AND s.expires_at > p_now
      )
  ),
  candidate_days AS (
    SELECT p.*, d.day_offset,
           date_trunc('day', p.local_now) + (d.day_offset || ' days')::interval AS candidate_day
    FROM prefs p
    CROSS JOIN (VALUES (-1), (0)) AS d(day_offset)
  ),
  candidates AS (
    SELECT c.user_id, c.locale, c.timezone, 'daily_reminder'::text AS kind,
           c.candidate_day + (c.daily_reminder_minutes || ' minutes')::interval AS scheduled_local
    FROM candidate_days c
    WHERE c.daily_reminder_enabled
    UNION ALL
    SELECT c.user_id, c.locale, c.timezone, 'weekly_review'::text AS kind,
           c.candidate_day + (c.weekly_review_minutes || ' minutes')::interval AS scheduled_local
    FROM candidate_days c
    WHERE c.weekly_review_enabled
      AND extract(isodow FROM c.candidate_day)::integer = c.weekly_review_day
  )
  SELECT c.user_id::uuid,
         c.locale,
         c.timezone::text,
         c.kind,
         CASE c.kind
           WHEN 'daily_reminder' THEN to_char(c.scheduled_local::date, 'YYYY-MM-DD')
           ELSE to_char(c.scheduled_local::date, 'IYYY-"W"IW')
         END AS period_key,
         (c.scheduled_local AT TIME ZONE c.timezone) AS scheduled_for
  FROM candidates c
  JOIN prefs p ON p.user_id = c.user_id
  WHERE p.local_now >= c.scheduled_local
    AND p.local_now < c.scheduled_local + (p_window_seconds || ' seconds')::interval;
$$;

CREATE FUNCTION push_purge_deliveries(p_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  WITH deleted AS (
    DELETE FROM push_deliveries WHERE sent_at < p_before RETURNING 1
  )
  SELECT count(*)::integer FROM deleted
$$;

REVOKE ALL ON FUNCTION push_upsert_subscription(uuid, uuid, text, text, text, text, varchar) FROM PUBLIC;
REVOKE ALL ON FUNCTION push_due_reminders(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION push_purge_deliveries(timestamptz) FROM PUBLIC;

-- RLS policies for new tenant tables.
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_deliveries ENABLE ROW LEVEL SECURITY;

CREATE POLICY notification_preferences_tenant_isolation ON notification_preferences
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY push_subscriptions_tenant_isolation ON push_subscriptions
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY push_deliveries_tenant_isolation ON push_deliveries
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      notification_preferences, push_subscriptions, push_deliveries TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION push_upsert_subscription(uuid, uuid, text, text, text, text, varchar) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION push_due_reminders(timestamptz, integer) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION push_purge_deliveries(timestamptz) TO habit_diary_app';
  END IF;
END;
$$;
