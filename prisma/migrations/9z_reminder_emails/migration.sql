-- Email reminder delivery dedupe and due-reminder discovery.
-- Reminder preferences (notification_preferences) are shared by email and
-- browser Web Push. Email dispatch does not require an active browser session
-- or push subscription; each user receives at most one email per kind/period.

CREATE TABLE email_reminder_deliveries (
  id         serial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  period_key text NOT NULL,
  sent_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_reminder_deliveries_kind_valid
    CHECK (kind IN ('daily_reminder', 'weekly_review')),
  CONSTRAINT email_reminder_deliveries_period_not_blank
    CHECK (length(btrim(period_key)) > 0),
  CONSTRAINT email_reminder_deliveries_user_id_kind_period_key_key
    UNIQUE (user_id, kind, period_key)
);

CREATE INDEX email_reminder_deliveries_user_id_idx ON email_reminder_deliveries(user_id);
CREATE INDEX email_reminder_deliveries_sent_at_idx ON email_reminder_deliveries(sent_at);

-- Dispatcher discovery function: find enabled reminders whose local-time
-- window contains p_now for email delivery. Runs as SECURITY DEFINER because
-- the scheduler has no tenant context. Returns only what is needed to send
-- and deduplicate the reminder (no push keys or domain content).
CREATE FUNCTION email_due_reminders(
  p_now timestamptz,
  p_window_seconds integer DEFAULT 90
) RETURNS TABLE (
  user_id uuid,
  email text,
  name text,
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
    SELECT p.user_id, u.email, u.name, u.locale, u.timezone,
           (p_now AT TIME ZONE u.timezone) AS local_now,
           p.daily_reminder_enabled, p.daily_reminder_minutes,
           p.weekly_review_enabled, p.weekly_review_day, p.weekly_review_minutes
    FROM notification_preferences p
    JOIN users u ON u.id = p.user_id
    WHERE p.daily_reminder_enabled OR p.weekly_review_enabled
  ),
  candidate_days AS (
    SELECT p.*, d.day_offset,
           date_trunc('day', p.local_now) + (d.day_offset || ' days')::interval AS candidate_day
    FROM prefs p
    CROSS JOIN (VALUES (-1), (0)) AS d(day_offset)
  ),
  candidates AS (
    SELECT c.user_id, c.email, c.name, c.locale, c.timezone,
           'daily_reminder'::text AS kind,
           c.candidate_day + (c.daily_reminder_minutes || ' minutes')::interval AS scheduled_local
    FROM candidate_days c
    WHERE c.daily_reminder_enabled
    UNION ALL
    SELECT c.user_id, c.email, c.name, c.locale, c.timezone,
           'weekly_review'::text AS kind,
           c.candidate_day + (c.weekly_review_minutes || ' minutes')::interval AS scheduled_local
    FROM candidate_days c
    WHERE c.weekly_review_enabled
      AND extract(isodow FROM c.candidate_day)::integer = c.weekly_review_day
  )
  SELECT c.user_id::uuid,
         c.email,
         c.name,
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

CREATE FUNCTION email_purge_reminder_deliveries(p_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  WITH deleted AS (
    DELETE FROM email_reminder_deliveries WHERE sent_at < p_before RETURNING 1
  )
  SELECT count(*)::integer FROM deleted
$$;

REVOKE ALL ON FUNCTION email_due_reminders(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION email_purge_reminder_deliveries(timestamptz) FROM PUBLIC;

ALTER TABLE email_reminder_deliveries ENABLE ROW LEVEL SECURITY;

CREATE POLICY email_reminder_deliveries_tenant_isolation ON email_reminder_deliveries
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      email_reminder_deliveries TO habit_diary_app';
    EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE email_reminder_deliveries_id_seq TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION email_due_reminders(timestamptz, integer) TO habit_diary_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION email_purge_reminder_deliveries(timestamptz) TO habit_diary_app';
  END IF;
END;
$$;
